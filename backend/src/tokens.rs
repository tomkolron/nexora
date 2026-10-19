use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{Duration, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

/// Session lifetime; also the session cookie's max-age.
pub const SESSION_TTL_DAYS: i64 = 7;

#[derive(Serialize, Deserialize, Debug)]
pub struct SessionToken {
    pub user_id: Option<String>,
    pub exp: Option<i64>,
    /// When the user signed in (unix seconds). Absent on tokens issued before
    /// this field existed, which therefore never count as a fresh sign-in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub iat: Option<i64>,
    /// The user's `session_version` at issue time. A token whose version no
    /// longer matches the user's is revoked; absent means 0, so tokens issued
    /// before this field existed stay valid until the first revocation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sv: Option<i32>,
}

impl SessionToken {
    pub fn session_version(&self) -> i32 {
        self.sv.unwrap_or(0)
    }

    /// Whether the user signed in (rather than reusing an old session) within
    /// `max_age_secs`. Sensitive changes with no other proof of identity, such
    /// as adding a first password to a Google account, require this.
    pub fn is_fresh(&self, max_age_secs: i64) -> bool {
        self.iat
            .is_some_and(|iat| Utc::now().timestamp() - iat <= max_age_secs)
    }
}

/// A session token for a user who has never had their sessions revoked.
pub fn create_token(user_id: &str) -> String {
    create_session_token(user_id, 0)
}

/// A session token bound to the user's current `session_version`.
pub fn create_session_token(user_id: &str, session_version: i32) -> String {
    let now = Utc::now();
    let token = SessionToken {
        user_id: Some(user_id.to_string()),
        exp: Some((now + Duration::days(SESSION_TTL_DAYS)).timestamp()),
        iat: Some(now.timestamp()),
        sv: Some(session_version),
    };
    sign_payload(&serde_json::to_string(&token).unwrap())
}

fn sign_payload(payload: &str) -> String {
    let payload_encoded = URL_SAFE_NO_PAD.encode(payload.as_bytes());

    let secret_key = std::env::var("SESSION_SECRET_KEY").expect("SESSION_SECRET_KEY must be set");
    let mut mac = HmacSha256::new_from_slice(secret_key.as_bytes()).unwrap();
    mac.update(payload_encoded.as_bytes());
    let signature = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());

    format!("{}.{}", payload_encoded, signature)
}

/// Verify `token`'s signature and return its decoded JSON payload. Callers
/// check the payload's purpose and expiry.
fn verify_signed(token: &str) -> Result<serde_json::Value, &'static str> {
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
    // verify_slice compares in constant time.
    mac.verify_slice(&signature_bytes)
        .map_err(|_| "Invalid signature")?;

    serde_json::from_slice(&payload_bytes).map_err(|_| "Invalid payload")
}

const GOOGLE_LINK_PURPOSE: &str = "google_link";
const GOOGLE_LINK_TTL_MINUTES: i64 = 10;

/// A short-lived token that lets the Google OAuth callback attach a Google
/// identity to an account the caller is already signed in to. It travels in
/// the OAuth `state`, so it carries no session: on its own it can only link a
/// Google account whose verified email already matches the account's.
pub fn create_google_link_token(user_id: &str) -> String {
    let payload = serde_json::json!({
        "purpose": GOOGLE_LINK_PURPOSE,
        "link_user_id": user_id,
        "exp": (Utc::now() + Duration::minutes(GOOGLE_LINK_TTL_MINUTES)).timestamp(),
    });
    sign_payload(&payload.to_string())
}

/// Verify a Google link token. Returns the user id it was issued for.
pub fn verify_google_link_token(token: &str) -> Result<String, &'static str> {
    let v = verify_signed(token)?;
    if v.get("purpose").and_then(|p| p.as_str()) != Some(GOOGLE_LINK_PURPOSE) {
        return Err("Not a link token");
    }
    match v.get("exp").and_then(|e| e.as_i64()) {
        Some(exp) if exp >= Utc::now().timestamp() => {}
        Some(_) => return Err("Token expired"),
        None => return Err("Missing expiry"),
    }
    v.get("link_user_id")
        .and_then(|u| u.as_str())
        .map(str::to_string)
        .ok_or("Missing user id")
}

pub fn verify_token(token: &str) -> Result<SessionToken, &'static str> {
    let session: SessionToken =
        serde_json::from_value(verify_signed(token)?).map_err(|_| "Invalid payload")?;

    // Download and Google link tokens share the key and format but carry no
    // user_id, so this is what keeps one from being accepted as a session.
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
    sign_payload(&payload.to_string())
}

/// Verify a firmware download token. Returns the build_id if valid.
pub fn verify_download_token(token: &str) -> Result<String, &'static str> {
    let v = verify_signed(token)?;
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
