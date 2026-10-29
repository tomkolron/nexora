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

const DEVICE_PURPOSE: &str = "device";
const DEVICE_TTL_DAYS: i64 = 90;

/// A long-lived "this device has signed in to <email> before" marker, issued
/// on every successful password sign-in. It grants no access by itself; it
/// only exempts the device from the per-email brute-force slowdown (see
/// login_throttle), so attackers spread over many IPs can't lock the owner
/// out of a device they already use. Bound to the email so it can't help
/// with anyone else's account.
///
/// It also carries the account's `session_version`, so a password change or
/// "sign out of all devices" withdraws it along with the sessions.
pub fn create_device_token(email: &str, session_version: i32) -> String {
    let payload = serde_json::json!({
        "purpose": DEVICE_PURPOSE,
        "email": email,
        "sv": session_version,
        "jti": uuid::Uuid::new_v4().to_string(),
        "exp": (Utc::now() + Duration::days(DEVICE_TTL_DAYS)).timestamp(),
    });
    sign_payload(&payload.to_string())
}

/// A verified device token.
pub struct DeviceToken {
    pub email: String,
    pub jti: String,
    pub session_version: i32,
}

/// Verify a device token's signature, purpose and expiry.
pub fn verify_device_token(token: &str) -> Result<DeviceToken, &'static str> {
    let v = verify_signed(token)?;
    if v.get("purpose").and_then(|p| p.as_str()) != Some(DEVICE_PURPOSE) {
        return Err("Not a device token");
    }
    match v.get("exp").and_then(|e| e.as_i64()) {
        Some(exp) if exp >= Utc::now().timestamp() => {}
        Some(_) => return Err("Token expired"),
        None => return Err("Missing expiry"),
    }
    let field = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string);
    Ok(DeviceToken {
        email: field("email").ok_or("Missing email")?,
        jti: field("jti").ok_or("Missing jti")?,
        session_version: v
            .get("sv")
            .and_then(|x| x.as_i64())
            .and_then(|x| i32::try_from(x).ok())
            .ok_or("Missing session version")?,
    })
}

const TRUSTED_PURPOSE: &str = "trusted_device";
/// How long "Remember this device" skips the emailed sign-in code. Counted
/// from the sign-in that ticked it; using the device doesn't extend it.
pub const TRUSTED_DEVICE_DAYS: i64 = 14;

const LOGIN_CHALLENGE_PURPOSE: &str = "login_challenge";
/// How long the second step of a sign-in can follow the first (the emailed
/// code's lifetime).
pub const LOGIN_CHALLENGE_SECS: i64 = 10 * 60;

/// A token bound to an account (email + `session_version`) for one purpose.
pub struct AccountBound {
    pub email: String,
    pub session_version: i32,
}

fn create_bound(purpose: &str, email: &str, session_version: i32, ttl: Duration) -> String {
    let payload = serde_json::json!({
        "purpose": purpose,
        "email": email,
        "sv": session_version,
        "jti": uuid::Uuid::new_v4().to_string(),
        "exp": (Utc::now() + ttl).timestamp(),
    });
    sign_payload(&payload.to_string())
}

fn verify_bound(token: &str, purpose: &str) -> Result<AccountBound, &'static str> {
    let v = verify_signed(token)?;
    if v.get("purpose").and_then(|p| p.as_str()) != Some(purpose) {
        return Err("Wrong token purpose");
    }
    match v.get("exp").and_then(|e| e.as_i64()) {
        Some(exp) if exp >= Utc::now().timestamp() => {}
        Some(_) => return Err("Token expired"),
        None => return Err("Missing expiry"),
    }
    Ok(AccountBound {
        email: v.get("email").and_then(|x| x.as_str()).ok_or("Missing email")?.to_string(),
        session_version: v
            .get("sv")
            .and_then(|x| x.as_i64())
            .and_then(|x| i32::try_from(x).ok())
            .ok_or("Missing session version")?,
    })
}

/// "Remember this device for 2 weeks": a password sign-in from a device that
/// holds one for the account skips the emailed code. Withdrawn, like
/// sessions, by a password change or "sign out of all devices".
pub fn create_trusted_token(email: &str, session_version: i32) -> String {
    create_bound(TRUSTED_PURPOSE, email, session_version, Duration::days(TRUSTED_DEVICE_DAYS))
}

pub fn verify_trusted_token(token: &str) -> Result<AccountBound, &'static str> {
    verify_bound(token, TRUSTED_PURPOSE)
}

/// Proof that the first step of a sign-in (the password) succeeded, handed
/// back with the emailed code so the password isn't sent twice.
pub fn create_login_challenge(email: &str, session_version: i32) -> String {
    create_bound(LOGIN_CHALLENGE_PURPOSE, email, session_version, Duration::seconds(LOGIN_CHALLENGE_SECS))
}

pub fn verify_login_challenge(token: &str) -> Result<AccountBound, &'static str> {
    verify_bound(token, LOGIN_CHALLENGE_PURPOSE)
}

pub fn verify_token(token: &str) -> Result<SessionToken, &'static str> {
    let session: SessionToken =
        serde_json::from_value(verify_signed(token)?).map_err(|_| "Invalid payload")?;

    // Download and device tokens share the key and format but carry no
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
