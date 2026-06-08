use hmac::{Hmac, Mac};
use sha2::Sha256;
use serde::{Serialize, Deserialize};
use chrono::{Utc, Duration};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};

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
    let payload_bytes = URL_SAFE_NO_PAD.decode(payload_encoded).map_err(|_| "Invalid base64")?;
    let signature_bytes = URL_SAFE_NO_PAD.decode(signature_encoded).map_err(|_| "Invalid base64")?;

    let secret_key = std::env::var("SESSION_SECRET_KEY").expect("SESSION_SECRET_KEY must be set");
    let mut mac = HmacSha256::new_from_slice(secret_key.as_bytes()).unwrap();
    mac.update(payload_encoded.as_bytes());
    mac.verify_slice(&signature_bytes).map_err(|_| "Invalid signature")?;

    let session: SessionToken = serde_json::from_slice(&payload_bytes).map_err(|_| "Invalid payload")?;

    if let Some(exp) = session.exp {
        if exp < Utc::now().timestamp() {
            return Err("Token expired");
        }
    }

    Ok(session)
}
