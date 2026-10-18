use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{Duration, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

#[derive(Serialize, Deserialize, Debug)]
pub struct SessionToken {
    pub user_id: Option<String>,
    pub exp: Option<i64>,
}

pub fn create_token(user_id: &str) -> String {
    let token = SessionToken {
        user_id: Some(user_id.to_string()),
        exp: Some((Utc::now() + Duration::days(7)).timestamp()),
    };

    let payload = serde_json::to_string(&token).unwrap();
    let payload_encoded = URL_SAFE_NO_PAD.encode(payload.as_bytes());

    let secret_key = std::env::var("SESSION_SECRET_KEY").expect("SESSION_SECRET_KEY must be set");
    let mut mac = HmacSha256::new_from_slice(secret_key.as_bytes()).unwrap();
    mac.update(payload_encoded.as_bytes());
    let signature = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());

    format!("{}.{}", payload_encoded, signature)
}

pub fn verify_token(token: &str) -> Result<SessionToken, &'static str> {
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 2 {
        return Err("Invalid token format");
    }

    let (payload_encoded, signature_encoded) = (parts[0], parts[1]);
    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload_encoded)
        .map_err(|_| "Invalid base64")?;
    let signature_bytes = URL_SAFE_NO_PAD
        .decode(signature_encoded)
        .map_err(|_| "Invalid base64")?;

    let secret_key = std::env::var("SESSION_SECRET_KEY").expect("SESSION_SECRET_KEY must be set");
    let mut mac = HmacSha256::new_from_slice(secret_key.as_bytes()).unwrap();
    mac.update(payload_encoded.as_bytes());
    mac.verify_slice(&signature_bytes)
        .map_err(|_| "Invalid signature")?;

    let session: SessionToken =
        serde_json::from_slice(&payload_bytes).map_err(|_| "Invalid payload")?;

    // Download tokens share the key and format but carry no user_id, so this
    // is what keeps one from being accepted as a session.
    if session.user_id.is_none() {
        return Err("Not a session token");
    }
    match session.exp {
        Some(exp) if exp >= Utc::now().timestamp() => {}
        Some(_) => return Err("Token expired"),
        None => return Err("Missing expiry"),
    }

    Ok(session)
}

/// Create a short-lived HMAC token for firmware downloads.
/// Contains the build_id so the download endpoint can verify the request is
/// legitimate without requiring full session auth (ESP32 devices use this).
pub fn create_download_token(build_id: &str) -> String {
    let payload = serde_json::json!({
        "build_id": build_id,
        "exp": (Utc::now() + Duration::hours(2)).timestamp(),
    });
    let payload_str = payload.to_string();
    let payload_encoded = URL_SAFE_NO_PAD.encode(payload_str.as_bytes());

    let secret_key = std::env::var("SESSION_SECRET_KEY").expect("SESSION_SECRET_KEY must be set");
    let mut mac = HmacSha256::new_from_slice(secret_key.as_bytes()).unwrap();
    mac.update(payload_encoded.as_bytes());
    let signature = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());

    format!("{}.{}", payload_encoded, signature)
}

/// Verify a firmware download token. Returns the build_id if valid.
pub fn verify_download_token(token: &str) -> Result<String, &'static str> {
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 2 {
        return Err("Invalid token format");
    }

    let (payload_encoded, signature_encoded) = (parts[0], parts[1]);
    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload_encoded)
        .map_err(|_| "Invalid base64")?;
    let signature_bytes = URL_SAFE_NO_PAD
        .decode(signature_encoded)
        .map_err(|_| "Invalid base64")?;

    let secret_key = std::env::var("SESSION_SECRET_KEY").expect("SESSION_SECRET_KEY must be set");
    let mut mac = HmacSha256::new_from_slice(secret_key.as_bytes()).unwrap();
    mac.update(payload_encoded.as_bytes());
    mac.verify_slice(&signature_bytes)
        .map_err(|_| "Invalid signature")?;

    let v: serde_json::Value =
        serde_json::from_slice(&payload_bytes).map_err(|_| "Invalid payload")?;
    match v.get("exp").and_then(|e| e.as_i64()) {
        Some(exp) if exp >= Utc::now().timestamp() => {}
        Some(_) => return Err("Token expired"),
        None => return Err("Missing expiry"),
    }
    v.get("build_id")
        .and_then(|b| b.as_str())
        .map(str::to_string)
        .ok_or("Missing build_id")
}
