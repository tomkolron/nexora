//! Emailed codes: verifying an address before sign-up, and resetting a
//! forgotten password.

mod common;

use common::*;
use nexora::users::email_codes::{MAX_ATTEMPTS, MAX_PER_HOUR};
use serde_json::{Value, json};

const PW: &str = "correct horse battery";
const NEW_PW: &str = "a brand new passphrase";

async fn post<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    uri: &str,
    body: Value,
) -> (u16, Value) {
    send(app, "POST", uri, As::Anonymous, Some(&body)).await
}

async fn start<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, email: &str) -> (u16, Value) {
    post(app, "/auth/signup/start", json!({"email": email})).await
}

async fn finish<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    email: &str,
    password: &str,
    code: &str,
) -> (u16, Value) {
    post(app, "/auth/signup", json!({"email": email, "password": password, "code": code})).await
}

async fn forgot<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, email: &str) -> (u16, Value) {
    post(app, "/auth/password/forgot", json!({"email": email})).await
}

async fn reset<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    email: &str,
    code: &str,
    password: &str,
) -> (u16, Value) {
    post(
        app,
        "/auth/password/reset",
        json!({"email": email, "code": code, "new_password": password}),
    )
    .await
}

async fn login<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    email: &str,
    password: &str,
) -> u16 {
    // 202: the password was accepted and a sign-in code emailed (that step
    // is covered in tests/login_codes.rs).
    match post(app, "/auth/login", json!({"email": email, "password": password})).await.0 {
        202 => 200,
        s => s,
    }
}

/// A code that isn't `code` (for wrong-guess tests).
fn other(code: &str) -> String {
    format!("{:06}", (code.parse::<u32>().unwrap() + 1) % 1_000_000)
}

/// An email + password account, made through the real sign-up flow.
async fn account<S: Svc<B>, B: actix_web::body::MessageBody>(ctx: &Ctx, app: &S, email: &str) {
    assert_eq!(start(app, email).await.0, 202);
    let code = ctx.last_code(email).unwrap();
    assert_eq!(finish(app, email, PW, &code).await.0, 201);
}

// ── Sign-up ──────────────────────────────────────────────────────────────────

#[actix_web::test]
async fn sign_up_needs_the_emailed_code() {
    let ctx = Ctx::new();
    let app = app!(ctx);

    let (status, body) = start(&app, " Alice@Example.com ").await;
    assert_eq!(status, 202);
    assert_eq!(body["verification"], "email");
    let sent = ctx.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].to, "alice@example.com", "normalized");
    let code = ctx.last_code("alice@example.com").unwrap();
    assert!(sent[0].subject.contains(&code));
    assert!(sent[0].html.contains(&code));

    let (status, body) = finish(&app, "alice@example.com", PW, "").await;
    assert_eq!((status, body["error"].as_str()), (400, Some("invalid_code")), "no code");
    let (status, _) = finish(&app, "alice@example.com", PW, &other(&code)).await;
    assert_eq!(status, 400, "wrong code");

    let (status, body) = finish(&app, "alice@example.com", PW, &code).await;
    assert_eq!(status, 201);
    assert!(body["token"].is_string());
    assert_eq!(login(&app, "alice@example.com", PW).await, 200);
}

#[actix_web::test]
async fn a_code_works_once_and_only_for_its_address() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    assert_eq!(start(&app, "alice@example.com").await.0, 202);
    let code = ctx.last_code("alice@example.com").unwrap();

    assert_eq!(finish(&app, "bob@example.com", PW, &code).await.0, 400, "other address");
    assert_eq!(finish(&app, "alice@example.com", PW, &code).await.0, 201);
    let (status, body) = finish(&app, "alice@example.com", NEW_PW, &code).await;
    assert_eq!((status, body["error"].as_str()), (400, Some("invalid_code")), "used up");
}

#[actix_web::test]
async fn a_rejected_password_does_not_use_up_the_code() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    assert_eq!(start(&app, "alice@example.com").await.0, 202);
    let code = ctx.last_code("alice@example.com").unwrap();

    let (status, body) = finish(&app, "alice@example.com", "short", &code).await;
    assert_eq!((status, body["error"].as_str()), (400, Some("invalid_input")));
    assert_eq!(finish(&app, "alice@example.com", PW, &code).await.0, 201);
}

#[actix_web::test]
async fn too_many_wrong_guesses_kill_the_code() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    assert_eq!(start(&app, "alice@example.com").await.0, 202);
    let code = ctx.last_code("alice@example.com").unwrap();
    for _ in 0..MAX_ATTEMPTS {
        assert_eq!(finish(&app, "alice@example.com", PW, &other(&code)).await.0, 400);
    }
    assert_eq!(
        finish(&app, "alice@example.com", PW, &code).await.0,
        400,
        "even the right code is dead now"
    );

    // A new code works.
    ctx.age_email_codes(120);
    assert_eq!(start(&app, "alice@example.com").await.0, 202);
    let fresh = ctx.last_code("alice@example.com").unwrap();
    assert_eq!(finish(&app, "alice@example.com", PW, &fresh).await.0, 201);
}

#[actix_web::test]
async fn codes_expire() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    assert_eq!(start(&app, "alice@example.com").await.0, 202);
    let code = ctx.last_code("alice@example.com").unwrap();
    ctx.age_email_codes(11 * 60);
    assert_eq!(finish(&app, "alice@example.com", PW, &code).await.0, 400);
}

#[actix_web::test]
async fn resending_is_rate_limited_and_retires_the_old_code() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    assert_eq!(start(&app, "alice@example.com").await.0, 202);
    let first = ctx.last_code("alice@example.com").unwrap();

    let (status, body) = start(&app, "alice@example.com").await;
    assert_eq!((status, body["error"].as_str()), (429, Some("too_many_codes")));
    assert!(body["retry_after"].as_u64().is_some_and(|s| s > 0 && s <= 60));
    assert_eq!(ctx.sent().len(), 1, "nothing sent while limited");

    ctx.age_email_codes(61);
    assert_eq!(start(&app, "alice@example.com").await.0, 202);
    let second = ctx.last_code("alice@example.com").unwrap();
    if second != first {
        assert_eq!(finish(&app, "alice@example.com", PW, &first).await.0, 400, "retired");
    }
    assert_eq!(finish(&app, "alice@example.com", PW, &second).await.0, 201);
}

#[actix_web::test]
async fn codes_per_hour_are_capped() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    for _ in 0..MAX_PER_HOUR {
        assert_eq!(start(&app, "alice@example.com").await.0, 202);
        ctx.age_email_codes(61);
    }
    let (status, body) = start(&app, "alice@example.com").await;
    assert_eq!(status, 429);
    assert!(body["retry_after"].as_u64().unwrap() > 60);
    // Other addresses aren't affected.
    assert_eq!(start(&app, "bob@example.com").await.0, 202);
}

#[actix_web::test]
async fn sign_up_start_does_not_reveal_existing_accounts() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app, "alice@example.com").await;
    ctx.user("gina"); // Google-only

    let fresh = start(&app, "nobody@example.com").await;
    for email in ["alice@example.com", "gina@example.com"] {
        ctx.age_email_codes(120);
        assert_eq!(start(&app, email).await, fresh, "{email}: same answer as a new address");
        let last = ctx.sent().last().unwrap().clone();
        assert_eq!(last.to, email);
        assert_eq!(last.subject, "You already have a Nexora account");
        assert!(ctx.last_code(email).is_none(), "no code for an existing account");
    }
}

// ── Password reset ───────────────────────────────────────────────────────────

#[actix_web::test]
async fn forgot_password_sends_a_code_only_to_real_accounts() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app, "alice@example.com").await;
    let before = ctx.sent().len();

    let unknown = forgot(&app, "nobody@example.com").await;
    let known = forgot(&app, "Alice@Example.com").await;
    assert_eq!(unknown, known, "same answer either way");
    assert_eq!(known.0, 202);

    let sent = &ctx.sent()[before..];
    assert_eq!(sent.len(), 1, "nothing to the unknown address");
    assert_eq!(sent[0].to, "alice@example.com");
    assert!(sent[0].subject.contains("password reset"));
}

#[actix_web::test]
async fn reset_sets_the_password_signs_in_and_signs_out_everywhere_else() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    assert_eq!(start(&app, "alice@example.com").await.0, 202);
    let code = ctx.last_code("alice@example.com").unwrap();
    let (_, body) = finish(&app, "alice@example.com", PW, &code).await;
    let old = TestUser {
        id: String::new(),
        mqtt_secret: String::new(),
        token: body["token"].as_str().unwrap().to_string(),
    };

    assert_eq!(forgot(&app, "alice@example.com").await.0, 202);
    let code = ctx.last_code("alice@example.com").unwrap();
    assert_eq!(reset(&app, "alice@example.com", &other(&code), NEW_PW).await.0, 400);
    let (status, body) = reset(&app, "alice@example.com", &code, "short").await;
    assert_eq!((status, body["error"].as_str()), (400, Some("invalid_input")), "code kept");

    let (status, body) = reset(&app, "alice@example.com", &code, NEW_PW).await;
    assert_eq!(status, 200);
    let new = TestUser {
        id: String::new(),
        mqtt_secret: String::new(),
        token: body["token"].as_str().unwrap().to_string(),
    };
    assert_eq!(send(&app, "GET", "/users/me", As::Bearer(&new), None).await.0, 200);
    assert_eq!(send(&app, "GET", "/users/me", As::Bearer(&old), None).await.0, 401, "old session revoked");
    assert_eq!(login(&app, "alice@example.com", PW).await, 401);
    assert_eq!(login(&app, "alice@example.com", NEW_PW).await, 200);
    assert_eq!(reset(&app, "alice@example.com", &code, "yet another passphrase").await.0, 400, "used up");
}

#[actix_web::test]
async fn a_signup_code_cannot_reset_a_password() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    // A real sign-up code for bob, then bob's account appears another way
    // (Google): that code must not work as a reset code.
    assert_eq!(start(&app, "bob@example.com").await.0, 202);
    let signup_code = ctx.last_code("bob@example.com").unwrap();
    ctx.user("bob");
    assert_eq!(reset(&app, "bob@example.com", &signup_code, NEW_PW).await.0, 400);

    assert_eq!(forgot(&app, "bob@example.com").await.0, 202);
    let reset_code = ctx.last_code("bob@example.com").unwrap();
    assert_eq!(reset(&app, "bob@example.com", &reset_code, NEW_PW).await.0, 200);
}

#[actix_web::test]
async fn a_google_account_can_add_a_password_by_reset() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    ctx.user("gina");
    assert_eq!(forgot(&app, "gina@example.com").await.0, 202);
    let code = ctx.last_code("gina@example.com").unwrap();
    assert_eq!(reset(&app, "gina@example.com", &code, NEW_PW).await.0, 200);
    assert_eq!(login(&app, "gina@example.com", NEW_PW).await, 200);
}

// ── Email off ────────────────────────────────────────────────────────────────

#[actix_web::test]
async fn with_email_off_sign_up_needs_no_code_and_reset_is_unavailable() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let (status, body) = start(&app, "alice@example.com").await;
    assert_eq!((status, body["verification"].as_str()), (200, Some("none")));
    assert_eq!(finish(&app, "alice@example.com", PW, "").await.0, 201);

    let (status, body) = forgot(&app, "alice@example.com").await;
    assert_eq!((status, body["error"].as_str()), (503, Some("email_unavailable")));
    assert_eq!(reset(&app, "alice@example.com", "123456", NEW_PW).await.0, 503);
    assert!(ctx.sent().is_empty());
}
