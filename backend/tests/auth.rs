//! Session tokens, the OAuth code exchange, and firmware download tokens.

mod common;

use actix_web::test as atest;
use actix_web::{App, web};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use common::*;
use hmac::{Hmac, Mac};
use nexora::auth_codes::PendingCodes;
use nexora::tokens::{create_download_token, create_token, verify_download_token, verify_token};
use serde_json::{Value, json};
use sha2::Sha256;

/// Signs an arbitrary payload the way tokens.rs does.
fn sign(payload: &Value, secret: &str) -> String {
    let encoded = URL_SAFE_NO_PAD.encode(payload.to_string());
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(encoded.as_bytes());
    format!(
        "{encoded}.{}",
        URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
    )
}

fn future() -> i64 {
    chrono::Utc::now().timestamp() + 3600
}

#[test]
fn session_tokens_round_trip() {
    init_env();
    let t = create_token("u1");
    assert_eq!(verify_token(&t).unwrap().user_id.as_deref(), Some("u1"));
}

#[test]
fn forged_or_altered_session_tokens_are_rejected() {
    init_env();
    let other_key = sign(
        &json!({"user_id": "u1", "exp": future()}),
        "not-the-server-secret",
    );
    assert!(verify_token(&other_key).is_err());

    let good = create_token("u1");
    let (_, sig) = good.split_once('.').unwrap();
    let swapped = format!(
        "{}.{sig}",
        URL_SAFE_NO_PAD.encode(json!({"user_id": "admin", "exp": future()}).to_string())
    );
    assert!(
        verify_token(&swapped).is_err(),
        "payload swapped under a valid signature"
    );

    for garbage in ["", "abc", "a.b.c", "!!!.???", &format!("{good}x")] {
        assert!(verify_token(garbage).is_err(), "accepted {garbage:?}");
    }
}

#[test]
fn expired_and_non_expiring_session_tokens_are_rejected() {
    init_env();
    let past = chrono::Utc::now().timestamp() - 1;
    assert_eq!(
        verify_token(&sign(&json!({"user_id": "u1", "exp": past}), TEST_SECRET)).unwrap_err(),
        "Token expired"
    );
    assert_eq!(
        verify_token(&sign(&json!({"user_id": "u1"}), TEST_SECRET)).unwrap_err(),
        "Missing expiry"
    );
}

/// Both token kinds use the same key and format; each must only work for
/// its own purpose.
#[test]
fn download_and_session_tokens_are_not_interchangeable() {
    init_env();
    assert!(verify_token(&create_download_token("build-1")).is_err());
    assert!(verify_download_token(&create_token("u1")).is_err());
    assert_eq!(
        verify_download_token(&create_download_token("build-1")).unwrap(),
        "build-1"
    );
    let no_exp = sign(&json!({"build_id": "build-1"}), TEST_SECRET);
    assert!(verify_download_token(&no_exp).is_err());
}

#[actix_web::test]
async fn sessions_for_unknown_users_or_download_tokens_are_unauthorized() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    for token in [create_token("deleted-user"), create_download_token("b1")] {
        let req = atest::TestRequest::get()
            .uri("/users/me")
            .insert_header(("Authorization", format!("Bearer {token}")))
            .to_request();
        assert_eq!(atest::call_service(&app, req).await.status(), 401);
    }
    let req = atest::TestRequest::get()
        .uri("/users/me")
        .insert_header(("Authorization", format!("Token {}", ctx.user("a").token)))
        .to_request();
    assert_eq!(
        atest::call_service(&app, req).await.status(),
        401,
        "non-Bearer scheme"
    );
}

#[actix_web::test]
async fn an_oauth_code_can_be_exchanged_once() {
    let ctx = Ctx::new();
    let codes = web::Data::new(PendingCodes::new());
    let app = atest::init_service(
        App::new()
            .app_data(web::Data::new(ctx.pool.clone()))
            .app_data(web::Data::new(ctx.mqtt.clone()))
            .app_data(codes.clone())
            .configure(nexora::web::configure_api),
    )
    .await;
    let a = ctx.user("alice");
    codes.insert("code-1".into(), a.token.clone()).await;

    let (status, body) = send(&app, "GET", "/exchange?code=code-1", As::Anonymous, None).await;
    assert_eq!(status, 200);
    assert_eq!(body["token"], json!(a.token));
    let (status, _) = send(&app, "GET", "/exchange?code=code-1", As::Anonymous, None).await;
    assert_eq!(status, 401, "code reused");
}

#[actix_web::test]
async fn firmware_downloads_need_a_token_for_that_build() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let (_, dev) = send(
        &app,
        "POST",
        "/devices",
        As::Bearer(&a),
        Some(&json!({"name": "esp"})),
    )
    .await;
    let dev = dev["id"].as_str().unwrap();
    let mut builds = Vec::new();
    for v in ["1.0.0", "1.0.1"] {
        let (s, b) = send(
            &app,
            "POST",
            &format!("/devices/{dev}/ota/upload?version={v}"),
            As::Bearer(&a),
            Some(&json!(format!("esp32-image:{v}"))),
        )
        .await;
        assert_eq!(s, 200);
        builds.push(b["build_id"].as_str().unwrap().to_string());
    }

    let get = |build: &str, token: Option<String>| {
        let uri = match token {
            Some(t) => format!("/firmware/{build}/binary?token={t}"),
            None => format!("/firmware/{build}/binary"),
        };
        atest::TestRequest::get().uri(&uri).to_request()
    };

    let resp = atest::call_service(
        &app,
        get(&builds[0], Some(create_download_token(&builds[0]))),
    )
    .await;
    assert_eq!(resp.status(), 200);
    assert_eq!(atest::read_body(resp).await, common::fake_image("1.0.0"));

    let status = |r: actix_web::dev::ServiceResponse<_>| r.status().as_u16();
    assert_eq!(
        status(atest::call_service(&app, get(&builds[0], None)).await),
        401
    );
    assert_eq!(
        status(
            atest::call_service(
                &app,
                get(&builds[0], Some(create_download_token(&builds[1])))
            )
            .await
        ),
        403
    );
    assert_eq!(
        status(atest::call_service(&app, get(&builds[0], Some(a.token.clone()))).await),
        401
    );
    assert_eq!(
        status(
            atest::call_service(
                &app,
                get("..%2F..%2Fetc%2Fpasswd", Some(create_download_token("x")))
            )
            .await
        ),
        400
    );
}
