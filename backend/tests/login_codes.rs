//! Signing in from a device that isn't remembered needs a code emailed to the
//! account, on top of the password. "Remember this device for 2 weeks" skips
//! the code on that device until the two weeks are up, the password changes,
//! or every session is signed out.

mod common;

use actix_web::test as atest;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use common::*;
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;

const PW: &str = "correct horse battery";
const EMAIL: &str = "alice@example.com";

async fn post<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, uri: &str, body: Value) -> (u16, Value) {
    send(app, "POST", uri, As::Anonymous, Some(&body)).await
}

/// An account, created the way the app does it.
async fn account<S: Svc<B>, B: actix_web::body::MessageBody>(ctx: &Ctx, app: &S) {
    assert_eq!(post(app, "/auth/signup/start", json!({"email": EMAIL})).await.0, 202);
    let code = ctx.last_code(EMAIL).unwrap();
    let (status, body) = post(app, "/auth/signup", json!({"email": EMAIL, "password": PW, "code": code})).await;
    assert_eq!(status, 201, "{body}");
}

async fn password<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, extra: Value) -> (u16, Value) {
    let mut body = json!({"email": EMAIL, "password": PW});
    body.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    post(app, "/auth/login", body).await
}

async fn verify<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    challenge: &Value,
    code: &str,
    remember: bool,
) -> (u16, Value) {
    post(app, "/auth/login/verify", json!({"challenge": challenge, "code": code, "remember": remember})).await
}

async fn me<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, token: &str) -> u16 {
    let user = TestUser { id: String::new(), mqtt_secret: String::new(), token: token.to_string() };
    send(app, "GET", "/users/me", As::Bearer(&user), None).await.0
}

fn wrong(code: &str) -> String {
    format!("{:06}", (code.parse::<u32>().unwrap() + 1) % 1_000_000)
}

/// Signs `payload` the way the server does (to forge expired tokens).
fn sign(payload: &Value) -> String {
    let encoded = URL_SAFE_NO_PAD.encode(payload.to_string());
    let mut mac = Hmac::<Sha256>::new_from_slice(TEST_SECRET.as_bytes()).unwrap();
    mac.update(encoded.as_bytes());
    format!("{encoded}.{}", URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes()))
}

/// Signs in with the password and the emailed code; returns the signed-in body.
async fn sign_in_with_code<S: Svc<B>, B: actix_web::body::MessageBody>(ctx: &Ctx, app: &S, remember: bool) -> Value {
    let (status, step) = password(app, json!({"remember": remember})).await;
    assert_eq!(status, 202, "{step}");
    let (status, body) = verify(app, &step["challenge"], &ctx.last_code(EMAIL).unwrap(), remember).await;
    assert_eq!(status, 200, "{body}");
    body
}

#[actix_web::test]
async fn a_new_device_needs_the_emailed_code() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app).await;
    let before = ctx.sent().len();

    let (status, step) = password(&app, json!({})).await;
    assert_eq!(status, 202, "{step}");
    assert_eq!(step["verification"], "email_code");
    assert!(step.get("token").is_none(), "no session before the code");
    let sent = ctx.sent();
    assert_eq!(sent.len(), before + 1);
    assert!(sent.last().unwrap().subject.contains("sign-in code"), "{}", sent.last().unwrap().subject);
    let code = ctx.last_code(EMAIL).unwrap();

    let (status, body) = verify(&app, &step["challenge"], &wrong(&code), false).await;
    assert_eq!((status, body["error"].as_str()), (400, Some("invalid_code")));

    let (status, body) = verify(&app, &step["challenge"], &code, false).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(me(&app, body["token"].as_str().unwrap()).await, 200);
    assert!(body.get("trusted_token").is_none(), "not remembered unless asked");

    // Used up.
    assert_eq!(verify(&app, &step["challenge"], &code, false).await.0, 400);
}

#[actix_web::test]
async fn a_wrong_password_sends_nothing() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app).await;
    let before = ctx.sent().len();
    let (status, _) = post(&app, "/auth/login", json!({"email": EMAIL, "password": "not the password!"})).await;
    assert_eq!(status, 401);
    let (status, _) = post(&app, "/auth/login", json!({"email": "nobody@example.com", "password": PW})).await;
    assert_eq!(status, 401);
    assert_eq!(ctx.sent().len(), before);
}

#[actix_web::test]
async fn remembering_skips_the_code_on_that_device() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app).await;
    let body = sign_in_with_code(&ctx, &app, true).await;
    let trusted = body["trusted_token"].as_str().expect("a remember token").to_string();

    // Native: the token in the body.
    let before = ctx.sent().len();
    let (status, body) = password(&app, json!({"trusted_token": trusted})).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(me(&app, body["token"].as_str().unwrap()).await, 200);
    assert_eq!(ctx.sent().len(), before, "no code emailed");

    // Signing in again doesn't extend it: no new remember token.
    assert!(body.get("trusted_token").is_none());

    // Elsewhere (no token), the code is still asked for.
    assert_eq!(password(&app, json!({})).await.0, 202);
}

#[actix_web::test]
async fn the_web_app_is_remembered_by_cookie_for_two_weeks() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app).await;
    let (_, step) = password(&app, json!({"remember": true})).await;
    let req = atest::TestRequest::post()
        .uri("/auth/login/verify")
        .set_json(json!({"challenge": step["challenge"], "code": ctx.last_code(EMAIL).unwrap(), "remember": true}))
        .to_request();
    let resp = atest::call_service(&app, req).await;
    assert_eq!(resp.status(), 200);
    let cookie = resp
        .response()
        .cookies()
        .find(|c| c.name() == "nexora_trusted")
        .expect("remember cookie")
        .into_owned();
    assert!(cookie.http_only().unwrap_or(false));
    assert_eq!(cookie.max_age(), Some(actix_web::cookie::time::Duration::days(14)));

    let req = atest::TestRequest::post()
        .uri("/auth/login")
        .cookie(actix_web::cookie::Cookie::new("nexora_trusted", cookie.value().to_string()))
        .set_json(json!({"email": EMAIL, "password": PW}))
        .to_request();
    assert_eq!(atest::call_service(&app, req).await.status(), 200);
}

#[actix_web::test]
async fn unticked_means_the_code_every_time() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app).await;
    sign_in_with_code(&ctx, &app, false).await;
    assert_eq!(password(&app, json!({})).await.0, 202);
}

#[actix_web::test]
async fn trust_ends_after_two_weeks_or_for_another_account() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app).await;
    let now = chrono::Utc::now().timestamp();
    let expired = sign(&json!({"purpose": "trusted_device", "email": EMAIL, "sv": 0, "jti": "x", "exp": now - 1}));
    assert_eq!(password(&app, json!({"trusted_token": expired})).await.0, 202, "two weeks are up");
    let other = sign(&json!({"purpose": "trusted_device", "email": "bob@example.com", "sv": 0, "jti": "x", "exp": now + 3600}));
    assert_eq!(password(&app, json!({"trusted_token": other})).await.0, 202, "someone else's device");
    let device = nexora::tokens::create_device_token(EMAIL, 0);
    assert_eq!(password(&app, json!({"trusted_token": device})).await.0, 202, "a device token isn't a remember token");
    let live = sign(&json!({"purpose": "trusted_device", "email": EMAIL, "sv": 0, "jti": "x", "exp": now + 3600}));
    assert_eq!(password(&app, json!({"trusted_token": live})).await.0, 200, "the control");
}

#[actix_web::test]
async fn signing_out_everywhere_forgets_remembered_devices() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app).await;
    let body = sign_in_with_code(&ctx, &app, true).await;
    let trusted = body["trusted_token"].clone();
    let session = TestUser { id: String::new(), mqtt_secret: String::new(), token: body["token"].as_str().unwrap().to_string() };
    let (status, _) = send(&app, "POST", "/users/me/sessions/revoke", As::Bearer(&session), None).await;
    assert_eq!(status, 200);
    assert_eq!(password(&app, json!({"trusted_token": trusted})).await.0, 202);
}

#[actix_web::test]
async fn challenges_expire_and_die_with_the_password() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app).await;
    let (_, step) = password(&app, json!({})).await;
    let code = ctx.last_code(EMAIL).unwrap();

    let (status, body) = verify(&app, &json!("garbage"), &code, false).await;
    assert_eq!((status, body["error"].as_str()), (401, Some("challenge_expired")));
    let now = chrono::Utc::now().timestamp();
    let old = sign(&json!({"purpose": "login_challenge", "email": EMAIL, "sv": 0, "jti": "x", "exp": now - 1}));
    assert_eq!(verify(&app, &json!(old), &code, false).await.0, 401);
    // A remember token can't stand in for a challenge.
    let trusted = sign(&json!({"purpose": "trusted_device", "email": EMAIL, "sv": 0, "jti": "x", "exp": now + 600}));
    assert_eq!(verify(&app, &json!(trusted), &code, false).await.0, 401);

    // Signing out everywhere (as after a password change) voids it.
    let body = sign_in_with_code(&ctx, &app, false).await;
    let (_, step2) = password(&app, json!({})).await;
    let session = TestUser { id: String::new(), mqtt_secret: String::new(), token: body["token"].as_str().unwrap().to_string() };
    send(&app, "POST", "/users/me/sessions/revoke", As::Bearer(&session), None).await;
    assert_eq!(verify(&app, &step2["challenge"], &ctx.last_code(EMAIL).unwrap(), false).await.0, 401);
    let _ = step;
}

#[actix_web::test]
async fn a_new_code_can_be_sent_after_a_minute() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app).await;
    let (_, step) = password(&app, json!({})).await;
    let first = ctx.last_code(EMAIL).unwrap();

    // Signing in again right away reuses the live code.
    let before = ctx.sent().len();
    let (status, again) = password(&app, json!({})).await;
    assert_eq!(status, 202);
    assert_eq!(ctx.sent().len(), before, "no second email");

    let (status, _) = post(&app, "/auth/login/resend", json!({"challenge": step["challenge"]})).await;
    assert_eq!(status, 429, "too soon");
    ctx.age_email_codes(61);
    let (status, _) = post(&app, "/auth/login/resend", json!({"challenge": step["challenge"]})).await;
    assert_eq!(status, 202);
    let second = ctx.last_code(EMAIL).unwrap();
    assert_ne!(first, second);
    assert_eq!(verify(&app, &again["challenge"], &first, false).await.0, 400, "only the newest code works");
    assert_eq!(verify(&app, &again["challenge"], &second, false).await.0, 200);
}

#[actix_web::test]
async fn too_many_wrong_codes_kill_the_code() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    account(&ctx, &app).await;
    let (_, step) = password(&app, json!({})).await;
    let code = ctx.last_code(EMAIL).unwrap();
    for _ in 0..nexora::users::email_codes::MAX_ATTEMPTS {
        assert_eq!(verify(&app, &step["challenge"], &wrong(&code), false).await.0, 400);
    }
    assert_eq!(verify(&app, &step["challenge"], &code, false).await.0, 400);
}

#[actix_web::test]
async fn without_email_the_password_is_enough() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let (status, _) = post(&app, "/auth/signup", json!({"email": EMAIL, "password": PW})).await;
    assert_eq!(status, 201);
    let (status, body) = password(&app, json!({"remember": true})).await;
    assert_eq!(status, 200, "{body}");
    assert!(ctx.sent().is_empty());
}
