use actix_web::{
    cookie::{time::Duration, Cookie, SameSite},
    web, HttpRequest, HttpResponse,
};
use diesel::sqlite::SqliteConnection;
use log::{error, info};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;

use super::db::{
    create_user, get_user_by_email_and_vendor, get_user_by_email_ci, get_user_by_id, link_google,
};
use super::models::{GOOGLE_VENDOR, NewUser, User};
use crate::auth_codes::PendingCodes;
use crate::db::{DbPool, db_conn};
use crate::tokens::{
    SESSION_TTL_DAYS, SessionToken, create_session_token, verify_google_link_token, verify_token,
};

// ── HTML / JS string escaping helpers ─────────────────────────────────────────

fn html_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

fn js_string_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\'' => out.push_str("\\'"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            _ => out.push(c),
        }
    }
    out
}

// ── Shared HTTP client ───────────────────────────────────────────────────────

/// Reuse a single reqwest::Client across all OAuth calls to avoid re-creating
/// TLS state on every request.
fn http_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(reqwest::Client::new)
}

// ── Auth helper ───────────────────────────────────────────────────────────────

pub fn require_auth(req: &HttpRequest, conn: &mut SqliteConnection) -> Result<User, HttpResponse> {
    authenticate(req, conn).map(|(user, _)| user)
}

/// Like `require_auth`, but also returns the verified token, for handlers that
/// care how recently the user signed in.
pub fn authenticate(
    req: &HttpRequest,
    conn: &mut SqliteConnection,
) -> Result<(User, SessionToken), HttpResponse> {
    // An explicit Bearer token (native apps) wins over the cookie (web), and
    // when one is sent the cookie is ignored entirely: a native client can't
    // clear an httpOnly cookie its webview may have picked up, so that cookie
    // must never stand in for (or outlive) the token the app signed out of.
    let bearer = req
        .headers()
        .get("Authorization")
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "));
    let token = match bearer {
        Some(b) => Some(b.to_string()),
        None => req.cookie("session_token").map(|c| c.value().to_string()),
    };
    if let Some(found) = token.and_then(|t| session_user(conn, &t)) {
        return Ok(found);
    }
    let frontend_url =
        std::env::var("FRONTEND_URL").unwrap_or_else(|_| "http://localhost:3000".to_string());
    Err(HttpResponse::Unauthorized().json(json!({
        "error": "unauthorized",
        "redirect_url": format!("{}/login", frontend_url)
    })))
}

fn session_user(conn: &mut SqliteConnection, token: &str) -> Option<(User, SessionToken)> {
    let session = verify_token(token).ok()?;
    let user = get_user_by_id(conn, session.user_id.as_deref()?).ok()??;
    // A password change or "sign out everywhere" bumps the version, revoking
    // every token issued before it.
    (session.session_version() == user.session_version).then_some((user, session))
}

/// The web session cookie. Native clients ignore it and send the token from
/// the response body as a Bearer header instead.
pub fn session_cookie(token: String) -> Cookie<'static> {
    Cookie::build("session_token", token)
        .http_only(true)
        .same_site(SameSite::None)
        .secure(true)
        .max_age(Duration::days(SESSION_TTL_DAYS))
        .path("/")
        .finish()
}

/// Overwrites the session cookie with an expired one.
pub fn clear_session_cookie() -> Cookie<'static> {
    Cookie::build("session_token", "")
        .http_only(true)
        .same_site(SameSite::None)
        .secure(true)
        .max_age(Duration::seconds(0))
        .path("/")
        .finish()
}

fn frontend_url() -> String {
    std::env::var("FRONTEND_URL").unwrap_or_else(|_| "http://localhost:3000".to_string())
}

// ── Google OAuth ──────────────────────────────────────────────────────────────

#[derive(Deserialize, Debug)]
pub struct GoogleTokenResponse {
    pub access_token: String,
}

#[derive(Deserialize, Debug)]
pub struct GoogleUserInfo {
    pub email: String,
    pub name: String,
    pub picture: Option<String>,
    /// Whether Google has verified the address. Required before an email is
    /// trusted to link to an existing account.
    #[serde(default)]
    pub verified_email: bool,
}

async fn exchange_code_for_tokens(code: &str) -> Result<GoogleTokenResponse, String> {
    let client_id = std::env::var("GOOGLE_CLIENT_ID").expect("GOOGLE_CLIENT_ID must be set");
    let client_secret =
        std::env::var("GOOGLE_CLIENT_SECRET").expect("GOOGLE_CLIENT_SECRET must be set");
    let redirect_uri = std::env::var("REDIRECT_URI").expect("REDIRECT_URI must be set");

    let resp = http_client()
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("code", code),
            ("client_id", &client_id),
            ("client_secret", &client_secret),
            ("redirect_uri", &redirect_uri),
            ("grant_type", "authorization_code"),
        ])
        .send()
        .await
        .map_err(|e| e.to_string())?;

    resp.json::<GoogleTokenResponse>()
        .await
        .map_err(|e| e.to_string())
}

async fn get_google_user_info(access_token: &str) -> Result<GoogleUserInfo, String> {
    let resp = http_client()
        .get("https://www.googleapis.com/oauth2/v2/userinfo")
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    resp.json::<GoogleUserInfo>()
        .await
        .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
pub struct AuthStartQuery {
    mobile: Option<String>,
    /// Tauri desktop/mobile app: redirects back via the com.nexora.app:// deep link scheme
    /// so the OS browser can hand the code back to the app without webview restrictions.
    tauri: Option<String>,
    /// Desktop app passes its local callback port; backend embeds it in the OAuth state.
    callback_port: Option<u16>,
    /// A token from `POST /users/me/google/link`: attach the Google account to
    /// the signed-in user instead of signing in. Carried through the OAuth state.
    link: Option<String>,
}

/// OAuth `state` = `<platform>` or `<platform>~<link token>`. Tokens are
/// base64url + '.', so they never contain '~'.
const STATE_LINK_SEPARATOR: char = '~';

pub async fn google_auth_start(query: web::Query<AuthStartQuery>) -> HttpResponse {
    let client_id = std::env::var("GOOGLE_CLIENT_ID").expect("GOOGLE_CLIENT_ID must be set");
    let redirect_uri = std::env::var("REDIRECT_URI").expect("REDIRECT_URI must be set");
    let state = if let Some(port) = query.callback_port {
        format!("desktop:{}", port)
    } else if query.tauri.as_deref() == Some("true") {
        "tauri".to_string()
    } else if query.mobile.as_deref() == Some("true") {
        "mobile".to_string()
    } else {
        "web".to_string()
    };
    let state = match query.link.as_deref() {
        Some(link) => {
            if verify_google_link_token(link).is_err() {
                return HttpResponse::BadRequest().body("Invalid or expired link request");
            }
            format!("{state}{STATE_LINK_SEPARATOR}{link}")
        }
        None => state,
    };

    let auth_url = format!(
        "https://accounts.google.com/o/oauth2/v2/auth?{}",
        serde_urlencoded::to_string([
            ("client_id", &client_id),
            ("redirect_uri", &redirect_uri),
            ("response_type", &"code".to_string()),
            ("scope", &"openid email profile".to_string()),
            ("access_type", &"online".to_string()),
            ("prompt", &"select_account".to_string()),
            ("state", &state.to_string()),
        ])
        .unwrap()
    );

    HttpResponse::Found()
        .append_header(("Location", auth_url))
        .finish()
}

pub async fn google_auth_callback(
    pool: web::Data<DbPool>,
    codes: web::Data<PendingCodes>,
    query: web::Query<HashMap<String, String>>,
) -> HttpResponse {
    let code = match query.get("code") {
        Some(c) => c,
        None => return HttpResponse::BadRequest().body("No code provided"),
    };

    let token_response = match exchange_code_for_tokens(code).await {
        Ok(t) => t,
        Err(e) => {
            error!("Failed to exchange Google code: {}", e);
            return HttpResponse::InternalServerError().body("OAuth exchange failed");
        }
    };

    let user_info = match get_google_user_info(&token_response.access_token).await {
        Ok(u) => u,
        Err(e) => {
            error!("Failed to get Google user info: {}", e);
            return HttpResponse::InternalServerError().body("Failed to get user info");
        }
    };

    let conn = &mut db_conn!(pool);
    let frontend_url = frontend_url();

    let raw_state = query.get("state").map(String::as_str).unwrap_or("web");
    let (state, link) = match raw_state.split_once(STATE_LINK_SEPARATOR) {
        Some((platform, link)) => (platform, Some(link)),
        None => (raw_state, None),
    };

    let user = if let Some(link) = link {
        // Linking Google to the account the user is signed in to. The link
        // token proves the session; Google proves the address.
        let Ok(user_id) = verify_google_link_token(link) else {
            return oauth_error(
                state,
                true,
                "link_expired",
                "That request to connect Google expired. Go back to your profile and try again.",
            );
        };
        let user = match get_user_by_id(conn, &user_id) {
            Ok(Some(u)) => u,
            Ok(None) => return HttpResponse::BadRequest().body("Account not found"),
            Err(e) => {
                error!("DB error during Google link: {}", e);
                return HttpResponse::InternalServerError().body("Database error");
            }
        };
        if !user_info.verified_email || !user.email.eq_ignore_ascii_case(&user_info.email) {
            return oauth_error(
                state,
                true,
                "google_email_mismatch",
                &format!(
                    "Your Google account must use the same email as your Nexora account ({}). Choose that Google account and try again.",
                    user.email
                ),
            );
        }
        if let Err(e) = link_google(conn, &user.id, user_info.picture.as_deref()) {
            error!("Failed to link Google: {}", e);
            return HttpResponse::InternalServerError().body("Database error");
        }
        info!("Google linked to account: {}", user.email);
        match get_user_by_id(conn, &user.id) {
            Ok(Some(u)) => u,
            _ => return HttpResponse::InternalServerError().body("Database error"),
        }
    } else {
        match google_sign_in_user(conn, user_info) {
            Ok(u) => u,
            Err(GoogleSignInError::PasswordAccountExists) => {
                // Never attach Google to a password account on sign-in: that
                // account's email was never verified, so whoever created it
                // may not own the address (pre-hijacking). The owner signs in
                // with the password and connects Google from their profile.
                return oauth_error(
                    state,
                    false,
                    "account_exists",
                    "An account with this email already uses password sign-in. Sign in with your email and password, then connect Google from your profile.",
                );
            }
            Err(GoogleSignInError::EmailUnverified) => {
                return oauth_error(
                    state,
                    false,
                    "google_email_unverified",
                    "Your Google account's email address isn't verified. Verify it with Google, or sign up with email and password instead.",
                );
            }
            Err(GoogleSignInError::Internal(msg)) => {
                return HttpResponse::InternalServerError().body(msg);
            }
        }
    };

    let is_mobile = state == "mobile";
    let is_tauri = state == "tauri";
    let desktop_port: Option<u16> = state.strip_prefix("desktop:").and_then(|p| p.parse().ok());

    let token = create_session_token(&user.id, user.session_version);

    if let Some(port) = desktop_port {
        // Desktop dev: redirect to the app's local HTTP callback server.
        let code = uuid::Uuid::new_v4().to_string();
        codes.insert(code.clone(), token).await;
        HttpResponse::Found()
            .append_header((
                "Location",
                format!("http://127.0.0.1:{}/callback?code={}", port, code),
            ))
            .finish()
    } else if is_tauri {
        // Tauri Android: Chrome blocks JS navigation (window.location.replace) to
        // custom URL schemes without a user gesture, and also ignores 302 redirects
        // to them. The reliable fix is the Android Intent URL scheme — Chrome DOES
        // follow 302 redirects to intent:// and opens the target app directly.
        // Chrome maps  intent://callback?code=X#Intent;scheme=com.nexora.app;...
        // to the intent data URI  com.nexora.app://callback?code=X  which Tauri's
        // deep-link plugin delivers to onOpenUrl / getCurrent.
        let code = uuid::Uuid::new_v4().to_string();
        codes.insert(code.clone(), token).await;

        // Primary redirect: intent:// URL that Chrome follows without a user gesture.
        let intent_url = format!(
            "intent://callback?code={code}#Intent;scheme=com.nexora.app;package=com.nexora.app;S.browser_fallback_url=https%3A%2F%2Fmqtt.trackbudget.app;end"
        );
        // Fallback deep-link for non-Chrome browsers (Firefox, etc.) or manual tap.
        let deep_link = format!("com.nexora.app://callback?code={code}");
        let body = format!(
            r#"<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Signing in to Nexora…</title>
  <meta http-equiv="refresh" content="0;url={intent_url_html}">
</head>
<body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#0e0f13;color:#9aa1ad">
  <script>window.location.replace("{intent_url_js}");</script>
  <div style="text-align:center">
    <p style="margin-bottom:1.5em">Signing you in to Nexora…</p>
    <a href="{deep_link_html}" style="color:#7549ff;font-weight:600">Tap here if the app didn't open</a>
  </div>
</body>
</html>"#,
            intent_url_html = html_escape(&intent_url),
            intent_url_js = js_string_escape(&intent_url),
            deep_link_html = html_escape(&deep_link),
        );
        HttpResponse::Ok()
            .content_type("text/html; charset=utf-8")
            .body(body)
    } else if is_mobile {
        // Legacy Capacitor in-app webview login: redirect back to the frontend's /auth/callback page.
        let code = uuid::Uuid::new_v4().to_string();
        codes.insert(code.clone(), token).await;
        HttpResponse::Found()
            .append_header((
                "Location",
                format!("{}/auth/callback?code={}", frontend_url, code),
            ))
            .finish()
    } else {
        let landing = if link.is_some() { "profile?linked=google" } else { "dashboard" };
        HttpResponse::Found()
            .cookie(session_cookie(token))
            .append_header(("Location", format!("{}/{}", frontend_url, landing)))
            .finish()
    }
}

enum GoogleSignInError {
    PasswordAccountExists,
    /// Google hasn't verified the address, so it proves nothing about who
    /// owns it: never create or enter an account on its strength.
    EmailUnverified,
    Internal(&'static str),
}

/// Finds or creates the account for a Google sign-in.
fn google_sign_in_user(
    conn: &mut SqliteConnection,
    user_info: GoogleUserInfo,
) -> Result<User, GoogleSignInError> {
    if !user_info.verified_email {
        return Err(GoogleSignInError::EmailUnverified);
    }
    let internal = |e: diesel::result::Error| {
        error!("DB error during Google auth: {}", e);
        GoogleSignInError::Internal("Database error")
    };
    if let Some(u) = get_user_by_email_and_vendor(conn, &user_info.email, GOOGLE_VENDOR)
        .map_err(internal)?
    {
        info!("Existing Google user logged in: {}", u.email);
        return Ok(u);
    }
    match get_user_by_email_ci(conn, &user_info.email).map_err(internal)? {
        // Same Google account, address stored with different casing.
        Some(u) if u.has_google() => Ok(u),
        Some(_) => Err(GoogleSignInError::PasswordAccountExists),
        None => {
            // First time — create account
            let new_user = NewUser::new(
                user_info.name,
                user_info.email,
                user_info.picture,
                Some(GOOGLE_VENDOR.to_string()),
            );
            let u = create_user(conn, new_user).map_err(|e| {
                error!("Failed to create user: {}", e);
                GoogleSignInError::Internal("Failed to create user")
            })?;
            info!("New Google user created: {}", u.email);
            Ok(u)
        }
    }
}

/// Ends a Google sign-in that can't proceed. The web app gets a redirect it
/// can turn into a message; the native apps' flows run in the system browser,
/// so the browser shows the message itself.
fn oauth_error(state: &str, linking: bool, code: &str, message: &str) -> HttpResponse {
    if state == "web" {
        let page = if linking { "profile" } else { "login" };
        return HttpResponse::Found()
            .append_header((
                "Location",
                format!("{}/{}?auth_error={}", frontend_url(), page, code),
            ))
            .finish();
    }
    let body = format!(
        r#"<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Nexora — Sign-in didn't finish</title>
</head>
<body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#0e0f13;color:#9aa1ad">
  <div style="text-align:center;max-width:380px;padding:40px 32px;border:1px solid #2c313c;border-radius:20px;background:#15171d">
    <h1 style="margin:0 0 12px;font-size:20px;color:#f87171">Sign-in didn't finish</h1>
    <p style="margin:0;line-height:1.5">{message}</p>
    <p style="margin:16px 0 0;font-size:14px">You can close this tab and go back to Nexora.</p>
  </div>
</body>
</html>"#,
        message = html_escape(message),
    );
    HttpResponse::Ok()
        .content_type("text/html; charset=utf-8")
        .body(body)
}

pub async fn signout() -> HttpResponse {
    HttpResponse::Found()
        .cookie(clear_session_cookie())
        .append_header(("Location", format!("{}/login", frontend_url())))
        .finish()
}

// ── Mobile auth code exchange ─────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct ExchangeQuery {
    pub code: String,
}

pub async fn exchange_code(
    codes: web::Data<PendingCodes>,
    query: web::Query<ExchangeQuery>,
) -> HttpResponse {
    match codes.consume(&query.code).await {
        Some(token) => HttpResponse::Ok()
            .cookie(session_cookie(token.clone()))
            .json(json!({"token": token})),
        None => HttpResponse::Unauthorized().json(json!({"error": "invalid or expired code"})),
    }
}

// ── Get current user ──────────────────────────────────────────────────────────

pub async fn get_user_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    match require_auth(&req, conn) {
        Ok(user) => {
            let broker = std::env::var("NEXORA_DEVICE_BROKER")
                .unwrap_or_else(|_| "iot.trackbudget.app".to_string());
            let port: u16 = std::env::var("NEXORA_DEVICE_MQTT_PORT")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(8883);
            let tls = std::env::var("NEXORA_DEVICE_MQTT_TLS")
                .unwrap_or_else(|_| "true".to_string())
                != "false";
            // Direct MQTTS URL for native clients — iot.trackbudget.app is DNS-only
            // (not Cloudflare-proxied) so port 8883 is directly reachable.
            // The web frontend ignores this field and uses NEXT_PUBLIC_MQTT_URL instead.
            let mqtt_url = std::env::var("NEXORA_MQTT_URL")
                .unwrap_or_else(|_| "mqtts://iot.trackbudget.app:8883".to_string());
            HttpResponse::Ok().json(json!({
                "id": user.id,
                "name": user.name,
                "email": user.email,
                "profile_picture": user.profile_picture,
                "mqtt_secret": user.mqtt_secret,
                "home_commands_position": user.home_commands_position,
                "created_at": user.created_at,
                "auth_methods": {
                    "google": user.has_google(),
                    "password": user.has_password(),
                },
                "mqtt_broker": broker,
                "mqtt_port": port,
                "mqtt_tls": tls,
                "mqtt_url": mqtt_url,
            }))
        }
        Err(r) => r,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{MIGRATIONS, build_pool_for};
    use diesel_migrations::MigrationHarness;

    struct TempDb(std::path::PathBuf, DbPool);

    impl Drop for TempDb {
        fn drop(&mut self) {
            for suffix in ["", "-wal", "-shm"] {
                let _ = std::fs::remove_file(format!("{}{suffix}", self.0.display()));
            }
        }
    }

    fn db() -> TempDb {
        let path = std::env::temp_dir().join(format!("nexora-unit-{}.db", uuid::Uuid::new_v4()));
        let pool = build_pool_for(path.to_str().unwrap());
        pool.get().unwrap().run_pending_migrations(MIGRATIONS).unwrap();
        TempDb(path, pool)
    }

    fn google(email: &str) -> GoogleUserInfo {
        GoogleUserInfo {
            email: email.into(),
            name: "G".into(),
            picture: None,
            verified_email: true,
        }
    }

    #[test]
    fn google_sign_in_creates_then_reuses_the_account() {
        let db = db();
        let conn = &mut db.1.get().unwrap();
        let Ok(first) = google_sign_in_user(conn, google("gina@example.com")) else {
            panic!("create failed");
        };
        assert!(first.has_google() && !first.has_password());
        let Ok(again) = google_sign_in_user(conn, google("Gina@Example.com")) else {
            panic!("lookup failed");
        };
        assert_eq!(again.id, first.id, "same account despite casing");
    }

    #[test]
    fn google_sign_in_never_takes_over_a_password_account() {
        let db = db();
        let conn = &mut db.1.get().unwrap();
        create_user(
            conn,
            NewUser::with_password("A".into(), "alice@example.com".into(), "$argon2id$x".into()),
        )
        .unwrap();
        assert!(matches!(
            google_sign_in_user(conn, google("Alice@example.com")),
            Err(GoogleSignInError::PasswordAccountExists)
        ));
        let u = get_user_by_email_ci(conn, "alice@example.com").unwrap().unwrap();
        assert!(!u.has_google(), "Google was not attached");
    }

    #[test]
    fn linking_marks_google_and_keeps_an_existing_avatar() {
        let db = db();
        let conn = &mut db.1.get().unwrap();
        let u = create_user(
            conn,
            NewUser::with_password("A".into(), "alice@example.com".into(), "$argon2id$x".into()),
        )
        .unwrap();
        link_google(conn, &u.id, Some("https://img/1")).unwrap();
        link_google(conn, &u.id, Some("https://img/2")).unwrap();
        let u = get_user_by_id(conn, &u.id).unwrap().unwrap();
        assert!(u.has_google() && u.has_password());
        assert_eq!(u.profile_picture.as_deref(), Some("https://img/1"));
        // Now Google sign-in finds it.
        assert!(google_sign_in_user(conn, google("alice@example.com")).is_ok());
    }

    #[test]
    fn unverified_google_emails_neither_create_nor_enter_accounts() {
        let db = db();
        let conn = &mut db.1.get().unwrap();
        let unverified = |email: &str| GoogleUserInfo {
            verified_email: false,
            ..google(email)
        };
        assert!(matches!(
            google_sign_in_user(conn, unverified("victim@company.com")),
            Err(GoogleSignInError::EmailUnverified)
        ));
        assert!(get_user_by_email_ci(conn, "victim@company.com").unwrap().is_none());

        assert!(google_sign_in_user(conn, google("gina@example.com")).is_ok());
        assert!(matches!(
            google_sign_in_user(conn, unverified("gina@example.com")),
            Err(GoogleSignInError::EmailUnverified)
        ));
    }
}
