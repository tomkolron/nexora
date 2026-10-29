//! "Forgot password?": an emailed code lets the owner of the address choose a
//! new password. Resetting signs out every other session (the session
//! version is bumped) and signs this client in.

use actix_web::{HttpResponse, web};
use log::{error, info};
use serde::Deserialize;
use serde_json::json;

use super::account::{
    EmailBody, bad_request, blocking, internal_error, invalid_code, signed_in, too_many_codes,
};
use super::db::{get_user_by_email_ci, set_password};
use super::email_codes::{self, CODE_TTL_SECS, Issued, Purpose};
use super::password::{hash_password, normalize_email, validate_password};
use crate::db::{DbPool, db_conn};
use crate::email::{Mailer, templates};

fn email_off() -> HttpResponse {
    HttpResponse::ServiceUnavailable().json(json!({
        "error": "email_unavailable",
        "message": "Password reset by email isn't available on this server.",
    }))
}

/// Emails a reset code if the address has an account. Answers the same either
/// way, so it can't be used to find accounts.
pub async fn forgot_password(
    pool: web::Data<DbPool>,
    mailer: web::Data<Mailer>,
    body: web::Json<EmailBody>,
) -> HttpResponse {
    let email = match normalize_email(&body.email) {
        Ok(e) => e,
        Err(msg) => return bad_request(msg),
    };
    if !mailer.is_enabled() {
        return email_off();
    }
    let conn = &mut db_conn!(pool);
    let user = match get_user_by_email_ci(conn, &email) {
        Ok(u) => u,
        Err(e) => {
            error!("[auth] forgot password lookup failed: {e}");
            return internal_error();
        }
    };
    // Issued (and rate-limited) for unknown addresses too, so the answer
    // doesn't depend on whether the account exists. Nothing is sent to them.
    match email_codes::issue(conn, &email, Purpose::PasswordReset) {
        Ok(Issued::Code(code)) => {
            if user.is_some() {
                mailer.dispatch(templates::password_reset_code(&email, &code, CODE_TTL_SECS));
            }
            HttpResponse::Accepted().json(json!({ "ok": true }))
        }
        Ok(Issued::RetryAfter(wait)) => too_many_codes(wait),
        Err(e) => {
            error!("[auth] issuing reset code failed: {e}");
            internal_error()
        }
    }
}

#[derive(Deserialize)]
pub struct ResetPasswordBody {
    pub email: String,
    pub code: String,
    pub new_password: String,
}

pub async fn reset_password(
    pool: web::Data<DbPool>,
    mailer: web::Data<Mailer>,
    body: web::Json<ResetPasswordBody>,
) -> HttpResponse {
    let body = body.into_inner();
    let email = match normalize_email(&body.email) {
        Ok(e) => e,
        Err(msg) => return bad_request(msg),
    };
    if !mailer.is_enabled() {
        return email_off();
    }
    // Before the code, so a rejected password doesn't use it up.
    if let Err(msg) = validate_password(&body.new_password, &email) {
        return bad_request(msg);
    }
    let user = {
        let conn = &mut db_conn!(pool);
        match email_codes::redeem(conn, &email, Purpose::PasswordReset, &body.code) {
            Ok(true) => {}
            Ok(false) => return invalid_code(),
            Err(e) => {
                error!("[auth] reset code check failed: {e}");
                return internal_error();
            }
        }
        match get_user_by_email_ci(conn, &email) {
            Ok(Some(u)) => u,
            // Deleted since the code was sent.
            Ok(None) => return invalid_code(),
            Err(e) => {
                error!("[auth] reset lookup failed: {e}");
                return internal_error();
            }
        }
    };

    let new_password = body.new_password;
    let Some(Ok(hash)) = blocking(move || hash_password(&new_password)).await else {
        return internal_error();
    };
    let conn = &mut db_conn!(pool);
    match set_password(conn, &user.id, &hash) {
        Ok(version) => {
            info!("Password reset by email for {}", user.email);
            signed_in(HttpResponse::Ok(), &user, version, Some(&email))
        }
        Err(e) => {
            error!("[auth] reset password failed: {e}");
            internal_error()
        }
    }
}
