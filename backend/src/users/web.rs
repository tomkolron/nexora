use actix_web::{
    cookie::{time::Duration, Cookie, SameSite},
    web, HttpRequest, HttpResponse,
};
use diesel::sqlite::SqliteConnection;
use log::{error, info};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;

use super::db::{create_user, get_user_by_email_and_vendor, get_user_by_id};
use super::models::{NewUser, User};
use crate::auth_codes::PendingCodes;
use crate::db::DbPool;
use crate::tokens::{create_token, verify_token};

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
    // Cookie auth (web)
    if let Some(cookie) = req.cookie("session_token") {
        if let Ok(session) = verify_token(cookie.value()) {
            if let Some(user_id) = session.user_id {
                if let Ok(Some(user)) = get_user_by_id(conn, &user_id) {
                    return Ok(user);
                }
            }
        }
    }
    // Bearer token auth (mobile)
    if let Some(auth_header) = req.headers().get("Authorization") {
        if let Ok(auth_str) = auth_header.to_str() {
            if let Some(bearer) = auth_str.strip_prefix("Bearer ") {
                if let Ok(session) = verify_token(bearer) {
                    if let Some(user_id) = session.user_id {
                        if let Ok(Some(user)) = get_user_by_id(conn, &user_id) {
                            return Ok(user);
                        }
                    }
                }
            }
        }
    }
    let frontend_url =
        std::env::var("FRONTEND_URL").unwrap_or_else(|_| "http://localhost:3000".to_string());
    Err(HttpResponse::Unauthorized().json(json!({
        "error": "unauthorized",
        "redirect_url": format!("{}/login", frontend_url)
    })))
}

// ── Dev / demo login (no OAuth) ───────────────────────────────────────────────

/// Password-less login for local development and demo recordings: typing an
/// email is enough to get a session. Hard-gated behind NEXORA_DEV_LOGIN so it
/// can never be reachable on a deployed backend unless someone deliberately
/// turns it on.
pub fn dev_login_enabled() -> bool {
    matches!(
        std::env::var("NEXORA_DEV_LOGIN")
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "1" | "true" | "yes" | "on"
    )
}

/// Vendor recorded on accounts created this way, so a dev/demo account is never
/// confused with (or reused as) a real Google one.
const DEV_VENDOR: &str = "Dev";

#[derive(Deserialize)]
pub struct DevLoginBody {
    pub email: String,
    /// Optional display name; defaults to the local part of the email.
    pub name: Option<String>,
}

/// Lets the login UI decide whether to render the dev email form.
pub async fn dev_login_status() -> HttpResponse {
    HttpResponse::Ok().json(json!({ "enabled": dev_login_enabled() }))
}

pub async fn dev_login(pool: web::Data<DbPool>, body: web::Json<DevLoginBody>) -> HttpResponse {
    if !dev_login_enabled() {
        return HttpResponse::NotFound().json(json!({ "error": "dev login is disabled" }));
    }

    let email = body.email.trim().to_ascii_lowercase();
    if email.is_empty() || !email.contains('@') {
        return HttpResponse::BadRequest().json(json!({ "error": "a valid email is required" }));
    }

    let conn = &mut pool.get().expect("Failed to get DB connection");

    let user = match get_user_by_email_and_vendor(conn, &email, DEV_VENDOR) {
        Ok(Some(u)) => {
            info!("[dev-login] existing dev user logged in: {}", u.email);
            u
        }
        Ok(None) => {
            let name = body
                .name
                .as_deref()
                .map(str::trim)
                .filter(|n| !n.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| email.split('@').next().unwrap_or("Demo").to_string());
            let new_user = NewUser::new(name, email.clone(), None, Some(DEV_VENDOR.to_string()));
            match create_user(conn, new_user) {
                Ok(u) => {
                    info!("[dev-login] new dev user created: {}", u.email);
                    u
                }
                Err(e) => {
                    error!("[dev-login] failed to create user: {}", e);
                    return HttpResponse::InternalServerError()
                        .json(json!({ "error": "failed to create user" }));
                }
            }
        }
        Err(e) => {
            error!("[dev-login] DB error: {}", e);
            return HttpResponse::InternalServerError().json(json!({ "error": "database error" }));
        }
    };

    let token = create_token(&user.id);

    // Same-site Lax works across localhost ports (site ignores the port), and
    // avoids the Secure requirement that SameSite=None carries over plain HTTP.
    let secure = std::env::var("FRONTEND_URL")
        .map(|u| u.starts_with("https://"))
        .unwrap_or(false);
    let cookie = Cookie::build("session_token", token.clone())
        .http_only(true)
        .same_site(if secure { SameSite::None } else { SameSite::Lax })
        .secure(secure)
        .max_age(Duration::days(7))
        .path("/")
        .finish();

    // The token is returned in the body too — native clients (Tauri) store it
    // themselves and send it as a Bearer header instead of using cookies.
    HttpResponse::Ok().cookie(cookie).json(json!({
        "token": token,
        "user": { "id": user.id, "name": user.name, "email": user.email },
    }))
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
}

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

    let conn = &mut pool.get().expect("Failed to get DB connection");
    let frontend_url =
        std::env::var("FRONTEND_URL").unwrap_or_else(|_| "http://localhost:3000".to_string());

    let user = match get_user_by_email_and_vendor(conn, &user_info.email, "Google") {
        Ok(Some(u)) => {
            info!("Existing Google user logged in: {}", u.email);
            u
        }
        Ok(None) => {
            // First time — create account
            let new_user = NewUser::new(
                user_info.name,
                user_info.email,
                user_info.picture,
                Some("Google".to_string()),
            );
            match create_user(conn, new_user) {
                Ok(u) => {
                    info!("New Google user created: {}", u.email);
                    u
                }
                Err(e) => {
                    error!("Failed to create user: {}", e);
                    return HttpResponse::InternalServerError().body("Failed to create user");
                }
            }
        }
        Err(e) => {
            error!("DB error during Google auth: {}", e);
            return HttpResponse::InternalServerError().body("Database error");
        }
    };

    let state = query.get("state").map(String::as_str).unwrap_or("web");
    let is_mobile = state == "mobile";
    let is_tauri = state == "tauri";
    let desktop_port: Option<u16> = state.strip_prefix("desktop:").and_then(|p| p.parse().ok());

    let token = create_token(&user.id);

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
        let cookie = Cookie::build("session_token", token)
            .http_only(true)
            .same_site(SameSite::None)
            .secure(true)
            .max_age(Duration::days(7))
            .path("/")
            .finish();
        HttpResponse::Found()
            .cookie(cookie)
            .append_header(("Location", format!("{}/dashboard", frontend_url)))
            .finish()
    }
}

pub async fn signout() -> HttpResponse {
    let frontend_url =
        std::env::var("FRONTEND_URL").unwrap_or_else(|_| "http://localhost:3000".to_string());
    let cookie = Cookie::build("session_token", "")
        .http_only(true)
        .max_age(Duration::seconds(0))
        .path("/")
        .finish();

    HttpResponse::Found()
        .cookie(cookie)
        .append_header(("Location", format!("{}/login", frontend_url)))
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
        Some(token) => {
            let cookie = Cookie::build("session_token", token.clone())
                .http_only(true)
                .same_site(SameSite::None)
                .secure(true)
                .max_age(Duration::days(7))
                .path("/")
                .finish();
            HttpResponse::Ok()
                .cookie(cookie)
                .json(json!({"token": token}))
        }
        None => HttpResponse::Unauthorized().json(json!({"error": "invalid or expired code"})),
    }
}

// ── Get current user ──────────────────────────────────────────────────────────

pub async fn get_user_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut pool.get().expect("Failed to get DB connection");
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
                "mqtt_broker": broker,
                "mqtt_port": port,
                "mqtt_tls": tls,
                "mqtt_url": mqtt_url,
            }))
        }
        Err(r) => r,
    }
}
