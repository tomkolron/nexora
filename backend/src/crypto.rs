use aes_gcm::{
    aead::{Aead, AeadCore, KeyInit, OsRng},
    Aes256Gcm, Key, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};

fn get_cipher() -> Option<Aes256Gcm> {
    let raw = std::env::var("NEXORA_ENCRYPTION_KEY").ok()?;
    let bytes = B64.decode(raw.trim()).ok()?;
    let key_bytes: [u8; 32] = bytes.try_into().ok()?;
    Some(Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes)))
}

/// Encrypt a plaintext config string. Returns `enc:<base64(nonce+ciphertext)>`.
/// If `NEXORA_ENCRYPTION_KEY` is not set, logs a warning and returns plaintext.
pub fn encrypt_config(plaintext: &str) -> String {
    if plaintext.starts_with("enc:") {
        return plaintext.to_string(); // already encrypted
    }
    match get_cipher() {
        None => {
            log::warn!("[crypto] NEXORA_ENCRYPTION_KEY not set — storing integration config in plaintext");
            plaintext.to_string()
        }
        Some(cipher) => {
            let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
            let ciphertext = cipher
                .encrypt(&nonce, plaintext.as_bytes())
                .expect("AES-GCM encrypt failed");
            let mut combined = nonce.to_vec();
            combined.extend_from_slice(&ciphertext);
            format!("enc:{}", B64.encode(combined))
        }
    }
}

/// Decrypt a config string produced by `encrypt_config`.
/// Plaintext (legacy) values are returned as-is so old rows keep working.
pub fn decrypt_config(stored: &str) -> Result<String, String> {
    if !stored.starts_with("enc:") {
        return Ok(stored.to_string());
    }
    let cipher = get_cipher()
        .ok_or_else(|| "NEXORA_ENCRYPTION_KEY not set but encrypted config found".to_string())?;
    let combined = B64.decode(&stored[4..]).map_err(|e| format!("invalid base64: {e}"))?;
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
