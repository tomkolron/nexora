use aes_gcm::{
    Aes256Gcm, Key, Nonce,
    aead::{Aead, AeadCore, KeyInit, OsRng},
};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use std::sync::OnceLock;

static CIPHER: OnceLock<Option<Aes256Gcm>> = OnceLock::new();

fn get_cipher() -> Option<&'static Aes256Gcm> {
    CIPHER
        .get_or_init(|| {
            let raw = std::env::var("NEXORA_ENCRYPTION_KEY").ok()?;
            let bytes = B64.decode(raw.trim()).ok()?;
            let key_bytes: [u8; 32] = bytes.try_into().ok()?;
            Some(Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes)))
        })
        .as_ref()
}

fn encrypt_with_cipher(plaintext: &str, cipher: &Aes256Gcm) -> String {
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let ciphertext = cipher
        .encrypt(&nonce, plaintext.as_bytes())
        .expect("AES-GCM encrypt failed");
    let mut combined = nonce.to_vec();
    combined.extend_from_slice(&ciphertext);
    format!("enc:{}", B64.encode(combined))
}

fn decrypt_with_cipher(stored: &str, cipher: &Aes256Gcm) -> Result<String, String> {
    let combined = B64
        .decode(&stored[4..])
        .map_err(|e| format!("invalid base64: {e}"))?;
    if combined.len() < 12 {
        return Err("ciphertext too short".to_string());
    }
    let (nonce_bytes, ciphertext) = combined.split_at(12);
    let nonce = Nonce::from_slice(nonce_bytes);
    let plaintext = cipher
        .decrypt(nonce, ciphertext)
        .map_err(|e| format!("decryption failed: {e}"))?;
    String::from_utf8(plaintext).map_err(|e| format!("UTF-8 error: {e}"))
}

/// Encrypt a plaintext config string. Returns `enc:<base64(nonce+ciphertext)>`.
/// If `NEXORA_ENCRYPTION_KEY` is not set, logs a warning and returns plaintext.
pub fn encrypt_config(plaintext: &str) -> String {
    if plaintext.starts_with("enc:") {
        return plaintext.to_string(); // already encrypted — avoid double-wrapping
    }
    match get_cipher() {
        None => {
            log::warn!(
                "[crypto] NEXORA_ENCRYPTION_KEY not set — storing integration config in plaintext"
            );
            plaintext.to_string()
        }
        Some(cipher) => encrypt_with_cipher(plaintext, cipher),
    }
}

/// Decrypt a config string produced by `encrypt_config`.
/// Plaintext (legacy) values without the `enc:` prefix are returned as-is.
pub fn decrypt_config(stored: &str) -> Result<String, String> {
    if !stored.starts_with("enc:") {
        return Ok(stored.to_string());
    }
    match get_cipher() {
        None => Err("NEXORA_ENCRYPTION_KEY not set but encrypted config found".to_string()),
        Some(cipher) => decrypt_with_cipher(stored, cipher),
    }
}

/// Encrypt a secret that must never be stored in plaintext (unlike
/// `encrypt_config`, which falls back to plaintext without a key). Errors when
/// `NEXORA_ENCRYPTION_KEY` isn't set, so the caller can refuse to store it.
pub fn encrypt_secret(plaintext: &str) -> Result<String, String> {
    get_cipher()
        .map(|cipher| encrypt_with_cipher(plaintext, cipher))
        .ok_or_else(|| "NEXORA_ENCRYPTION_KEY not set".to_string())
}

/// Decrypt a value made by `encrypt_secret`. Anything without the `enc:`
/// prefix is rejected rather than passed through.
pub fn decrypt_secret(stored: &str) -> Result<String, String> {
    if !stored.starts_with("enc:") {
        return Err("not an encrypted value".to_string());
    }
    let cipher = get_cipher().ok_or_else(|| "NEXORA_ENCRYPTION_KEY not set".to_string())?;
    decrypt_with_cipher(stored, cipher)
}

/// Whether secrets can be stored (`NEXORA_ENCRYPTION_KEY` is set and valid).
pub fn secrets_available() -> bool {
    get_cipher().is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cipher(key: u8) -> Aes256Gcm {
        Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&[key; 32]))
    }

    #[test]
    fn roundtrip() {
        let c = cipher(42);
        let plain = r#"{"api_key":"secret123","host":"192.168.1.2"}"#;
        let enc = encrypt_with_cipher(plain, &c);
        assert!(enc.starts_with("enc:"));
        assert_ne!(enc, plain);
        assert_eq!(decrypt_with_cipher(&enc, &c).unwrap(), plain);
    }

    #[test]
    fn unique_nonce_per_call() {
        let c = cipher(7);
        let plain = r#"{"key":"val"}"#;
        assert_ne!(
            encrypt_with_cipher(plain, &c),
            encrypt_with_cipher(plain, &c),
            "each call must produce a unique ciphertext"
        );
    }

    #[test]
    fn wrong_key_fails() {
        let enc = encrypt_with_cipher(r#"{"s":"v"}"#, &cipher(1));
        assert!(decrypt_with_cipher(&enc, &cipher(2)).is_err());
    }

    #[test]
    fn legacy_plaintext_passthrough() {
        let plain = r#"{"key":"value"}"#;
        assert_eq!(decrypt_config(plain).unwrap(), plain);
    }

    #[test]
    fn already_encrypted_guard() {
        // encrypt_config must not double-wrap a value already bearing the prefix.
        let faux = "enc:somethingalreadyencoded";
        assert_eq!(encrypt_config(faux), faux);
    }

    #[test]
    fn secret_rejects_plaintext() {
        assert!(decrypt_secret("hunter2").is_err());
    }

    #[test]
    fn truncated_ciphertext_is_error() {
        let c = cipher(5);
        // "enc:" + fewer than 12 bytes of base64 payload
        let bad = format!("enc:{}", B64.encode([0u8; 8]));
        assert!(decrypt_with_cipher(&bad, &c).is_err());
    }
}
