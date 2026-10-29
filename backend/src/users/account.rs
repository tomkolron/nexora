//! Email + password sign-up / sign-in and the profile endpoints.
//!
//! Account-linking policy (see docs/ARCHITECTURE.md, "Account linking"):
//! - Every email belongs to at most one account (users.email is unique, and
//!   these handlers compare case-insensitively).
//! - Email sign-up never attaches to an existing account, Google or not.
//! - Google sign-in never attaches to an existing password account: its email
//!   was never verified, so it may be squatted. Instead the owner signs in
//!   with the password and connects Google from the profile page, which needs
//!   both the session and a Google account with the same verified email,
//!   bound together as described in google_link.rs.
//! - A Google user can add a password from the profile page within a few
//!   minutes of signing in, so a stolen old session can't plant one.
//!
//! When email is on (see crate::email), sign-up first proves the address with
//! an emailed code (`signup_start`, then `signup` with the code), and
//! forgotten passwords are reset the same way (password_reset.rs). With email
//! off, sign-up takes no code, as before.

use actix_web::{HttpRequest, HttpResponse, web};
use log::{error, info};
use serde::Deserialize;
use serde_json::json;

use super::db::link_google;
use super::email_codes::{self, CODE_TTL_SECS, Issued, Purpose};
use super::db::{
    bump_session_version, create_password_user, get_user_by_email_ci, set_password, update_name,
};
use super::google_link::GoogleLinks;
use super::models::{NewUser, User};
use super::password::{
    PASSWORD_MAX_CHARS, hash_password, normalize_email, normalize_name, validate_password,
    verify_password,
};
use super::web::{authenticate, clear_session_cookie, require_auth, session_cookie};
use crate::db::{DbPool, db_conn};
use crate::email::{Mailer, templates};
use crate::login_throttle::{FREE_GLOBAL_FAILURES, Limit, LoginThrottle, MAX_FAILURES, network_of};
use crate::rate_limit::request_client_ip;
use crate::tokens::{create_device_token, create_session_token, verify_device_token};

/// Cookie carrying the web app's device token (see tokens::create_device_token).
const DEVICE_COOKIE: &str = "nexora_device";
const DEVICE_COOKIE_DAYS: i64 = 90;

/// How recently a passwordless (Google) user must have signed in to add a
/// password. Longer than a sign-in round trip, shorter than a stolen session.
const FRESH_SIGN_IN_SECS: i64 = 15 * 60;

const INVALID_CREDENTIALS: &str = "Incorrect email or password.";
const LOCKED_OUT: &str = "Too many failed attempts. Try again in a few minutes.";
/// Signing up with an email that has an account. With email on, only someone
/// holding a code for the address gets this far. With email off, sign-up
/// can't hide that an address is registered; the per-IP rate limit on /auth
/// bounds how fast anyone can probe.
const SIGNUP_EMAIL_TAKEN: &str =
    "Couldn't create an account with that email. If you already have one, sign in instead.";

/// Wrong, expired, used-up or never-sent code: one message for all of them.
pub(super) const INVALID_CODE: &str = "That code is wrong or has expired. Check the latest email, or send a new code.";

pub(super) fn invalid_code() -> HttpResponse {
    HttpResponse::BadRequest().json(json!({ "error": "invalid_code", "message": INVALID_CODE }))
}

pub(super) fn too_many_codes(retry_after: std::time::Duration) -> HttpResponse {
    let secs = retry_after.as_secs().max(1);
    HttpResponse::TooManyRequests()
        .insert_header(("Retry-After", secs.to_string()))
        .json(json!({
            "error": "too_many_codes",
            "message": if secs <= 60 {
                format!("Wait {secs} seconds before asking for another code.")
            } else {
                format!("Too many codes asked for. Try again in {} minutes.", secs.div_ceil(60))
            },
            "retry_after": secs,
        }))
}

pub(super) fn bad_request(message: &str) -> HttpResponse {
    HttpResponse::BadRequest().json(json!({ "error": "invalid_input", "message": message }))
}

pub(super) fn internal_error() -> HttpResponse {
    HttpResponse::InternalServerError()
        .json(json!({ "error": "internal", "message": "Something went wrong. Try again." }))
}

pub(super) fn locked_out(retry_after: std::time::Duration) -> HttpResponse {
    HttpResponse::TooManyRequests()
        .insert_header(("Retry-After", retry_after.as_secs().max(1).to_string()))
        .json(json!({ "error": "locked_out", "message": LOCKED_OUT }))
}

/// A signed-in response: the session cookie for the web app and the token in
/// the body for native clients. Password sign-ins (`device_email`) also get
/// a device token, as a cookie and in the body.
pub(super) fn signed_in(
    mut resp: actix_web::HttpResponseBuilder,
    user: &User,
    session_version: i32,
    device_email: Option<&str>,
) -> HttpResponse {
    let token = create_session_token(&user.id, session_version);
    resp.cookie(session_cookie(token.clone()));
    let mut body = json!({
        "token": token,
        "user": { "id": user.id, "name": user.name, "email": user.email },
    });
    if let Some(email) = device_email {
        let device = create_device_token(email, session_version);
        resp.cookie(
            actix_web::cookie::Cookie::build(DEVICE_COOKIE, device.clone())
                .http_only(true)
                .same_site(actix_web::cookie::SameSite::None)
                .secure(true)
                .max_age(actix_web::cookie::time::Duration::days(DEVICE_COOKIE_DAYS))
                .path("/")
                .finish(),
        );
        body["device_token"] = json!(device);
    }
    resp.json(body)
}

/// Argon2 is deliberately slow; keep it off the async workers.
pub(super) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    match web::block(f).await {
        Ok(v) => Some(v),
        Err(e) => {
            error!("[auth] blocking task failed: {e}");
            None
        }
    }
}

/// The device token's id, if the request carries a valid one for this
/// account (body for native apps, cookie for the web). Tokens from before the
/// account's last password change / "sign out everywhere" don't count.
fn trusted_device(
    req: &HttpRequest,
    body_token: Option<&str>,
    user: Option<&User>,
) -> Option<String> {
    let user = user?;
    let email = user.email.to_lowercase();
    let cookie = req.cookie(DEVICE_COOKIE).map(|c| c.value().to_string());
    [body_token.map(str::to_string), cookie]
        .into_iter()
        .flatten()
        .filter_map(|t| verify_device_token(&t).ok())
        .find(|d| d.email == email && d.session_version == user.session_version)
        .map(|d| d.jti)
}

/// The limits a sign-in attempt counts against (see login_throttle). A
/// device that signed in to this account before only has its own hard
/// limit; anyone else gets the per-(email, network) hard limit and the
/// per-email backoff, which a network with no recent failures bypasses.
fn login_limits(
    req: &HttpRequest,
    body_token: Option<&str>,
    email: &str,
    user: Option<&User>,
) -> Vec<Limit> {
    if let Some(jti) = trusted_device(req, body_token, user) {
        return vec![Limit::hard(format!("device:{jti}"), MAX_FAILURES)];
    }
    let network = request_client_ip(req).map_or_else(|| "unknown".to_string(), network_of);
    let net_key = format!("net:{email}|{network}");
    vec![
        Limit::hard(net_key.clone(), MAX_FAILURES),
        Limit::backoff(format!("email:{email}"), FREE_GLOBAL_FAILURES).exempt_while_clean(net_key),
    ]
}

fn user_limits(user_id: &str) -> Vec<Limit> {
    vec![Limit::hard(format!("user:{user_id}"), MAX_FAILURES)]
}

// ── Sign up ──────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct EmailBody {
    pub email: String,
}

/// Step one of sign-up: emails a code to the address. Answers the same
/// whether or not the address has an account (which gets a "you already have
/// an account" email instead), so this can't be used to find accounts.
/// `verification: "none"` tells the client email is off and `signup` needs
/// no code.
pub async fn signup_start(
    pool: web::Data<DbPool>,
    mailer: web::Data<Mailer>,
    body: web::Json<EmailBody>,
) -> HttpResponse {
    let email = match normalize_email(&body.email) {
        Ok(e) => e,
        Err(msg) => return bad_request(msg),
    };
    if !mailer.is_enabled() {
        return HttpResponse::Ok().json(json!({ "verification": "none" }));
    }
    let conn = &mut db_conn!(pool);
    let exists = match get_user_by_email_ci(conn, &email) {
        Ok(u) => u.is_some(),
        Err(e) => {
            error!("[auth] signup start lookup failed: {e}");
            return internal_error();
        }
    };
    match email_codes::issue(conn, &email, Purpose::Signup) {
        Ok(Issued::Code(code)) => {
            mailer.dispatch(if exists {
                templates::signup_existing_account(&email)
            } else {
                templates::signup_code(&email, &code, CODE_TTL_SECS)
            });
            HttpResponse::Accepted().json(json!({ "verification": "email" }))
        }
        Ok(Issued::RetryAfter(wait)) => too_many_codes(wait),
        Err(e) => {
            error!("[auth] issuing signup code failed: {e}");
            internal_error()
        }
    }
}

#[derive(Deserialize)]
pub struct SignupBody {
    pub email: String,
    pub password: String,
    pub name: Option<String>,
    /// The emailed code from `signup_start`; required while email is on.
    pub code: Option<String>,
}

pub async fn signup(
    pool: web::Data<DbPool>,
    mailer: web::Data<Mailer>,
    body: web::Json<SignupBody>,
) -> HttpResponse {
    let body = body.into_inner();
    let email = match normalize_email(&body.email) {
        Ok(e) => e,
        Err(msg) => return bad_request(msg),
    };
    let name = match body
        .name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
    {
        Some(n) => match normalize_name(n) {
            Ok(n) => n,
            Err(msg) => return bad_request(msg),
        },
        // Default to the address's local part; editable from the profile.
        None => email.split('@').next().unwrap_or_default().to_string(),
    };
    if let Err(msg) = validate_password(&body.password, &email) {
        return bad_request(msg);
    }

    {
        let conn = &mut db_conn!(pool);
        // Checked after the fields above, so a typo in the password doesn't
        // use up the code. Before the "taken" check: only someone who can
        // read the inbox learns whether the address has an account.
        if mailer.is_enabled() {
            let code = body.code.as_deref().unwrap_or_default();
            match email_codes::redeem(conn, &email, Purpose::Signup, code) {
                Ok(true) => {}
                Ok(false) => return invalid_code(),
                Err(e) => {
                    error!("[auth] signup code check failed: {e}");
                    return internal_error();
                }
            }
        }
        // Cheap pre-check so a taken address doesn't cost an Argon2 hash. The
        // insert re-checks inside a transaction.
        match get_user_by_email_ci(conn, &email) {
            Ok(Some(_)) => return bad_request(SIGNUP_EMAIL_TAKEN),
            Ok(None) => {}
            Err(e) => {
                error!("[auth] signup lookup failed: {e}");
                return internal_error();
            }
        }
    }

    let password = body.password;
    let Some(Ok(hash)) = blocking(move || hash_password(&password)).await else {
        return internal_error();
    };

    let conn = &mut db_conn!(pool);
    match create_password_user(conn, NewUser::with_password(name, email, hash)) {
        Ok(Some(user)) => {
            info!("New email user created: {}", user.email);
            signed_in(
                HttpResponse::Created(),
                &user,
                user.session_version,
                Some(&user.email),
            )
        }
        Ok(None) => bad_request(SIGNUP_EMAIL_TAKEN),
        Err(e) => {
            error!("[auth] signup insert failed: {e}");
            internal_error()
        }
    }
}

// ── Sign in ──────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct LoginBody {
    pub email: String,
    pub password: String,
    /// The device token from an earlier sign-in (native apps; the web app
    /// sends it as a cookie).
    pub device_token: Option<String>,
}

pub async fn login(
    pool: web::Data<DbPool>,
    throttle: web::Data<LoginThrottle>,
    req: HttpRequest,
    body: web::Json<LoginBody>,
) -> HttpResponse {
    let body = body.into_inner();
    // A malformed address can't match an account; answer like any other miss.
    let Ok(email) = normalize_email(&body.email) else {
        return HttpResponse::Unauthorized()
            .json(json!({ "error": "invalid_credentials", "message": INVALID_CREDENTIALS }));
    };
    // Over-long input would only make Argon2 work harder; it can't be valid.
    if body.password.is_empty() || body.password.chars().count() > PASSWORD_MAX_CHARS {
        return HttpResponse::Unauthorized()
            .json(json!({ "error": "invalid_credentials", "message": INVALID_CREDENTIALS }));
    }
    let user = {
        let conn = &mut db_conn!(pool);
        match get_user_by_email_ci(conn, &email) {
            Ok(u) => u,
            Err(e) => {
                error!("[auth] login lookup failed: {e}");
                return internal_error();
            }
        }
    };

    // Reserved before the slow verify, so parallel guesses count too.
    let limits = login_limits(&req, body.device_token.as_deref(), &email, user.as_ref());
    let attempt = match throttle.begin(limits) {
        Ok(a) => a,
        Err(retry_after) => return locked_out(retry_after),
    };

    // Unknown emails and Google-only accounts still run a full Argon2 verify
    // (against a dummy hash), so all failures take the same time.
    let stored = user.as_ref().and_then(|u| u.password_hash.clone());
    let password = body.password;
    let Some(ok) = blocking(move || verify_password(&password, stored.as_deref())).await else {
        return internal_error();
    };

    match user {
        Some(user) if ok => {
            attempt.succeed();
            info!("Email user logged in: {}", user.email);
            signed_in(
                HttpResponse::Ok(),
                &user,
                user.session_version,
                Some(&email),
            )
        }
        _ => {
            attempt.fail();
            HttpResponse::Unauthorized()
                .json(json!({ "error": "invalid_credentials", "message": INVALID_CREDENTIALS }))
        }
    }
}

// ── Profile ──────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct UpdateProfileBody {
    pub name: String,
}

pub async fn update_profile(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    body: web::Json<UpdateProfileBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let name = match normalize_name(&body.name) {
        Ok(n) => n,
        Err(msg) => return bad_request(msg),
    };
    match update_name(conn, &user.id, &name) {
        Ok(_) => HttpResponse::Ok().json(json!({ "name": name })),
        Err(e) => {
            error!("[auth] update name failed: {e}");
            internal_error()
        }
    }
}

#[derive(Deserialize)]
pub struct ChangePasswordBody {
    /// Required when the account already has a password.
    pub current_password: Option<String>,
    pub new_password: String,
}

/// Sets a first password (Google accounts) or changes the existing one. Every
/// other session is signed out; the caller gets a fresh token.
pub async fn change_password(
    pool: web::Data<DbPool>,
    throttle: web::Data<LoginThrottle>,
    req: HttpRequest,
    body: web::Json<ChangePasswordBody>,
) -> HttpResponse {
    let body = body.into_inner();
    let (user, session) = {
        let conn = &mut db_conn!(pool);
        match authenticate(&req, conn) {
            Ok(v) => v,
            Err(r) => return r,
        }
    };
    if let Err(msg) = validate_password(&body.new_password, &user.email.to_lowercase()) {
        return bad_request(msg);
    }

    if let Some(stored) = user.password_hash.clone() {
        let attempt = match throttle.begin(user_limits(&user.id)) {
            Ok(a) => a,
            Err(retry_after) => return locked_out(retry_after),
        };
        let current = body.current_password.unwrap_or_default();
        if current.is_empty() || current.chars().count() > PASSWORD_MAX_CHARS {
            attempt.fail();
            return wrong_current_password();
        }
        let Some(ok) = blocking(move || verify_password(&current, Some(&stored))).await else {
            return internal_error();
        };
        if !ok {
            attempt.fail();
            return wrong_current_password();
        }
        attempt.succeed();
    } else if !session.is_fresh(FRESH_SIGN_IN_SECS) {
        return HttpResponse::Forbidden().json(json!({
            "error": "reauth_required",
            "message": "For your security, sign in again before adding a password.",
        }));
    }

    let new_password = body.new_password;
    let Some(Ok(hash)) = blocking(move || hash_password(&new_password)).await else {
        return internal_error();
    };
    let conn = &mut db_conn!(pool);
    match set_password(conn, &user.id, &hash) {
        Ok(version) => {
            info!(
                "Password {} for {}",
                if user.has_password() {
                    "changed"
                } else {
                    "set"
                },
                user.email
            );
            signed_in(HttpResponse::Ok(), &user, version, None)
        }
        Err(e) => {
            error!("[auth] set password failed: {e}");
            internal_error()
        }
    }
}

/// 403, not 401: the session is fine, and clients treat 401 as "signed out".
fn wrong_current_password() -> HttpResponse {
    HttpResponse::Forbidden().json(json!({
        "error": "invalid_current_password",
        "message": "Your current password is incorrect.",
    }))
}

/// Signs out every session, including this one.
pub async fn revoke_sessions(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    match bump_session_version(conn, &user.id) {
        Ok(_) => {
            info!("All sessions revoked for {}", user.email);
            HttpResponse::Ok()
                .cookie(clear_session_cookie())
                .json(json!({ "ok": true }))
        }
        Err(e) => {
            error!("[auth] revoke sessions failed: {e}");
            internal_error()
        }
    }
}

/// Starts connecting Google to the signed-in account: a single-use intent
/// the client passes as `/auth/google/login?link=<id>` (see google_link.rs).
pub async fn google_link_intent(
    pool: web::Data<DbPool>,
    links: web::Data<GoogleLinks>,
    req: HttpRequest,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    if user.has_google() {
        return HttpResponse::Conflict().json(json!({
            "error": "already_linked",
            "message": "Google is already connected.",
        }));
    }
    HttpResponse::Ok().json(json!({ "link": links.create_intent(&user.id) }))
}

#[derive(Deserialize)]
pub struct CompleteLinkBody {
    pub code: String,
}

/// Native apps finish connecting Google here, with the completion code the
/// OAuth callback sent back to the app. The code must have been issued for
/// the account this Bearer token belongs to.
pub async fn complete_google_link(
    pool: web::Data<DbPool>,
    links: web::Data<GoogleLinks>,
    req: HttpRequest,
    body: web::Json<CompleteLinkBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let Some(completion) = links.take_completion(&body.code) else {
        return HttpResponse::BadRequest().json(json!({
            "error": "link_expired",
            "message": "That request to connect Google expired. Try again.",
        }));
    };
    if completion.user_id != user.id {
        return HttpResponse::Forbidden().json(json!({
            "error": "link_session_mismatch",
            "message": "That Google sign-in was for a different Nexora account. Press Connect again from your profile.",
        }));
    }
    match link_google(conn, &user.id, completion.picture.as_deref()) {
        Ok(_) => {
            info!("Google linked to account: {}", user.email);
            HttpResponse::Ok().json(json!({ "ok": true }))
        }
        Err(e) => {
            error!("[auth] link google failed: {e}");
            internal_error()
        }
    }
}
