//! Email + password sign-up / sign-in, brute-force lockout, password changes,
//! session revocation, and the profile endpoints.

mod common;

use actix_web::test as atest;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use common::*;
use hmac::{Hmac, Mac};
use nexora::login_throttle::MAX_FAILURES;
use nexora::tokens::{
    create_google_link_token, create_token, verify_google_link_token, verify_token,
};
use serde_json::{Value, json};
use sha2::Sha256;

const PW: &str = "correct horse battery";

fn bearer(token: &str) -> TestUser {
    TestUser {
        id: String::new(),
        mqtt_secret: String::new(),
        token: token.to_string(),
    }
}

async fn signup<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    email: &str,
    password: &str,
) -> (u16, Value) {
    send(
        app,
        "POST",
        "/auth/signup",
        As::Anonymous,
        Some(&json!({"email": email, "password": password, "name": "Alice"})),
    )
    .await
}

async fn login<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    email: &str,
    password: &str,
) -> (u16, Value) {
    send(
        app,
        "POST",
        "/auth/login",
        As::Anonymous,
        Some(&json!({"email": email, "password": password})),
    )
    .await
}

async fn me<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, token: &str) -> (u16, Value) {
    send(app, "GET", "/users/me", As::Bearer(&bearer(token)), None).await
}

/// Signs an arbitrary session payload the way tokens.rs does.
fn sign(payload: &Value) -> String {
    let encoded = URL_SAFE_NO_PAD.encode(payload.to_string());
    let mut mac = Hmac::<Sha256>::new_from_slice(TEST_SECRET.as_bytes()).unwrap();
    mac.update(encoded.as_bytes());
    format!(
        "{encoded}.{}",
        URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
    )
}

#[actix_web::test]
async fn sign_up_signs_in_and_sets_the_session_cookie() {
    let ctx = Ctx::new();
    let app = app!(ctx);

    let req = request(
        "POST",
        "/auth/signup",
        As::Anonymous,
        Some(&json!({"email": "  Alice@Example.com ", "password": PW, "name": " Alice "})),
    );
    let resp = atest::call_service(&app, req).await;
    assert_eq!(resp.status(), 201);
    let cookie = resp
        .response()
        .cookies()
        .find(|c| c.name() == "session_token")
        .expect("session cookie")
        .into_owned();
    assert!(cookie.http_only().unwrap_or(false));
    let body: Value = atest::read_body_json(resp).await;
    let token = body["token"].as_str().unwrap();
    assert_eq!(cookie.value(), token);
    assert_eq!(body["user"]["email"], "alice@example.com", "normalized");

    let (status, user) = me(&app, token).await;
    assert_eq!(status, 200);
    assert_eq!(user["name"], "Alice");
    assert_eq!(user["email"], "alice@example.com");
    assert_eq!(
        user["auth_methods"],
        json!({"google": false, "password": true})
    );
    assert!(
        user.get("password_hash").is_none(),
        "hash must never be serialized"
    );
    assert!(!user.to_string().contains("argon2"));
}

#[actix_web::test]
async fn sign_up_name_defaults_to_the_email_local_part() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let (status, body) = send(
        &app,
        "POST",
        "/auth/signup",
        As::Anonymous,
        Some(&json!({"email": "bob@example.com", "password": PW})),
    )
    .await;
    assert_eq!(status, 201);
    assert_eq!(body["user"]["name"], "bob");
}

#[actix_web::test]
async fn sign_up_rejects_invalid_input() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    for (email, password) in [
        ("not-an-email", PW),
        ("alice@example.com", "short"),
        ("alice@example.com", "password123"),
        ("alice@example.com", "alice@example.com"),
    ] {
        let (status, body) = signup(&app, email, password).await;
        assert_eq!(status, 400, "{email} / {password}");
        assert_eq!(body["error"], "invalid_input");
        assert!(body["message"].as_str().is_some_and(|m| !m.is_empty()));
    }
    let (status, _) = send(
        &app,
        "POST",
        "/auth/signup",
        As::Anonymous,
        Some(&json!({"email": "a@example.com", "password": PW, "name": "x".repeat(81)})),
    )
    .await;
    assert_eq!(status, 400, "over-long name");
}

#[actix_web::test]
async fn sign_up_never_attaches_to_an_existing_account() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    assert_eq!(signup(&app, "alice@example.com", PW).await.0, 201);
    let (status, body) = signup(&app, "ALICE@example.com", "another good passphrase").await;
    assert_eq!(status, 400, "same email, different case");
    assert!(
        body["message"]
            .as_str()
            .unwrap()
            .contains("sign in instead")
    );

    // A Google account (ctx.user creates one) can't be claimed by sign-up.
    ctx.user("gina");
    assert_eq!(signup(&app, "gina@example.com", PW).await.0, 400);
    // ...and its owner still signs in as before: no password was attached.
    assert_eq!(login(&app, "gina@example.com", PW).await.0, 401);
}

#[actix_web::test]
async fn login_failures_are_indistinguishable() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    assert_eq!(signup(&app, "alice@example.com", PW).await.0, 201);
    ctx.user("gina"); // Google-only, no password

    let (status, body) = login(&app, "Alice@Example.com", PW).await;
    assert_eq!(status, 200, "email is case-insensitive");
    assert_eq!(me(&app, body["token"].as_str().unwrap()).await.0, 200);

    let wrong = login(&app, "alice@example.com", "wrong password!!").await;
    let unknown = login(&app, "nobody@example.com", PW).await;
    let google_only = login(&app, "gina@example.com", PW).await;
    let malformed = login(&app, "nobody", PW).await;
    for r in [&unknown, &google_only, &malformed] {
        assert_eq!(r, &wrong);
    }
    assert_eq!(wrong.0, 401);
    assert_eq!(wrong.1["error"], "invalid_credentials");
}

#[actix_web::test]
async fn repeated_failures_lock_the_account_temporarily() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    assert_eq!(signup(&app, "alice@example.com", PW).await.0, 201);
    for _ in 0..MAX_FAILURES {
        assert_eq!(
            login(&app, "alice@example.com", "wrong password!!").await.0,
            401
        );
    }
    let (status, body) = login(&app, "alice@example.com", PW).await;
    assert_eq!(status, 429, "locked even with the right password");
    assert_eq!(body["error"], "locked_out");

    // Unknown emails lock the same way, so a lockout reveals nothing.
    for _ in 0..MAX_FAILURES {
        login(&app, "nobody@example.com", PW).await;
    }
    assert_eq!(login(&app, "nobody@example.com", PW).await, (status, body));

    // Other accounts are unaffected.
    assert_eq!(signup(&app, "bob@example.com", PW).await.0, 201);
    assert_eq!(login(&app, "bob@example.com", PW).await.0, 200);
}

#[actix_web::test]
async fn changing_the_password_needs_the_current_one_and_revokes_other_sessions() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let (_, body) = signup(&app, "alice@example.com", PW).await;
    let first = body["token"].as_str().unwrap().to_string();
    let (_, body) = login(&app, "alice@example.com", PW).await;
    let second = body["token"].as_str().unwrap().to_string();
    let new_pw = "a brand new passphrase";

    for current in [None, Some("wrong password!!")] {
        let (status, body) = send(
            &app,
            "POST",
            "/users/me/password",
            As::Bearer(&bearer(&first)),
            Some(&json!({"current_password": current, "new_password": new_pw})),
        )
        .await;
        assert_eq!(status, 403);
        assert_eq!(body["error"], "invalid_current_password");
    }
    let (status, _) = send(
        &app,
        "POST",
        "/users/me/password",
        As::Bearer(&bearer(&first)),
        Some(&json!({"current_password": PW, "new_password": "short"})),
    )
    .await;
    assert_eq!(status, 400, "new password must meet the policy");

    let (status, body) = send(
        &app,
        "POST",
        "/users/me/password",
        As::Bearer(&bearer(&first)),
        Some(&json!({"current_password": PW, "new_password": new_pw})),
    )
    .await;
    assert_eq!(status, 200);
    let fresh = body["token"].as_str().unwrap();
    assert_eq!(me(&app, fresh).await.0, 200, "caller gets a new session");
    assert_eq!(me(&app, &first).await.0, 401, "old sessions revoked");
    assert_eq!(me(&app, &second).await.0, 401, "other devices revoked");

    assert_eq!(login(&app, "alice@example.com", PW).await.0, 401);
    assert_eq!(login(&app, "alice@example.com", new_pw).await.0, 200);
}

#[actix_web::test]
async fn wrong_current_passwords_are_throttled() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let (_, body) = signup(&app, "alice@example.com", PW).await;
    let token = body["token"].as_str().unwrap().to_string();
    let attempt = |current: &'static str| {
        let token = token.clone();
        let app = &app;
        async move {
            send(
                app,
                "POST",
                "/users/me/password",
                As::Bearer(&bearer(&token)),
                Some(
                    &json!({"current_password": current, "new_password": "a brand new passphrase"}),
                ),
            )
            .await
            .0
        }
    };
    for _ in 0..MAX_FAILURES {
        assert_eq!(attempt("wrong password!!").await, 403);
    }
    assert_eq!(attempt(PW).await, 429);
}

#[actix_web::test]
async fn google_users_can_add_a_password_only_right_after_signing_in() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let g = ctx.user("gina");
    let now = chrono::Utc::now().timestamp();

    // A session from before `iat` existed, and one signed in an hour ago.
    let legacy = sign(&json!({"user_id": g.id, "exp": now + 3600}));
    let stale = sign(&json!({"user_id": g.id, "exp": now + 3600, "iat": now - 3600, "sv": 0}));
    for token in [&legacy, &stale] {
        assert_eq!(me(&app, token).await.0, 200, "still a valid session");
        let (status, body) = send(
            &app,
            "POST",
            "/users/me/password",
            As::Bearer(&bearer(token)),
            Some(&json!({"new_password": PW})),
        )
        .await;
        assert_eq!(status, 403);
        assert_eq!(body["error"], "reauth_required");
    }

    // ctx.user's token was just issued.
    let (status, body) = send(
        &app,
        "POST",
        "/users/me/password",
        As::Bearer(&g),
        Some(&json!({"new_password": PW})),
    )
    .await;
    assert_eq!(status, 200);
    let (_, user) = me(&app, body["token"].as_str().unwrap()).await;
    assert_eq!(
        user["auth_methods"],
        json!({"google": true, "password": true})
    );
    assert_eq!(login(&app, "gina@example.com", PW).await.0, 200);
}

#[actix_web::test]
async fn sign_out_everywhere_revokes_every_session() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let g = ctx.user("gina");
    let other = create_token(&g.id);
    let resp = atest::call_service(
        &app,
        request("POST", "/users/me/sessions/revoke", As::Cookie(&g), None),
    )
    .await;
    assert_eq!(resp.status(), 200);
    let cleared = resp
        .response()
        .cookies()
        .find(|c| c.name() == "session_token")
        .expect("cookie cleared")
        .into_owned();
    assert_eq!(cleared.value(), "");
    assert_eq!(me(&app, &g.token).await.0, 401);
    assert_eq!(me(&app, &other).await.0, 401);
}

#[actix_web::test]
async fn tokens_without_a_session_version_stay_valid_until_revoked() {
    init_env();
    let ctx = Ctx::new();
    let app = app!(ctx);
    let g = ctx.user("gina");
    let legacy = sign(&json!({"user_id": g.id, "exp": chrono::Utc::now().timestamp() + 60}));
    assert_eq!(me(&app, &legacy).await.0, 200);
    assert_eq!(verify_token(&legacy).unwrap().session_version(), 0);
}

#[actix_web::test]
async fn profile_name_can_be_changed() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let g = ctx.user("gina");
    let (status, body) = send(
        &app,
        "PUT",
        "/users/me",
        As::Bearer(&g),
        Some(&json!({"name": "  Gina R. "})),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(body["name"], "Gina R.");
    assert_eq!(me(&app, &g.token).await.1["name"], "Gina R.");
    for bad in ["   ", &"x".repeat(81)] {
        let (status, _) = send(
            &app,
            "PUT",
            "/users/me",
            As::Bearer(&g),
            Some(&json!({"name": bad})),
        )
        .await;
        assert_eq!(status, 400);
    }
    let (status, _) = send(
        &app,
        "PUT",
        "/users/me",
        As::Anonymous,
        Some(&json!({"name": "x"})),
    )
    .await;
    assert_eq!(status, 401);
}

#[actix_web::test]
async fn google_link_tokens_are_only_for_password_accounts_and_only_for_linking() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let g = ctx.user("gina");
    let (status, _) = send(&app, "POST", "/users/me/google/link", As::Bearer(&g), None).await;
    assert_eq!(status, 409, "already has Google");

    let (_, body) = signup(&app, "alice@example.com", PW).await;
    let alice = bearer(body["token"].as_str().unwrap());
    let alice_id = body["user"]["id"].as_str().unwrap().to_string();
    let (status, body) = send(
        &app,
        "POST",
        "/users/me/google/link",
        As::Bearer(&alice),
        None,
    )
    .await;
    assert_eq!(status, 200);
    let link = body["link"].as_str().unwrap();
    assert_eq!(verify_google_link_token(link).unwrap(), alice_id);

    // Not interchangeable with sessions in either direction.
    assert_eq!(me(&app, link).await.0, 401);
    assert!(verify_google_link_token(&alice.token).is_err());
    assert!(verify_google_link_token(&create_google_link_token("x")).is_ok());
    assert!(verify_google_link_token(&format!("{link}x")).is_err());
}

#[actix_web::test]
async fn auth_endpoints_reject_non_json_bodies() {
    // Form posts are what a cross-site page can send without a CORS preflight.
    let ctx = Ctx::new();
    let app = app!(ctx);
    let req = atest::TestRequest::post()
        .uri("/auth/login")
        .insert_header(("Content-Type", "application/x-www-form-urlencoded"))
        .set_payload("email=a%40b.com&password=xxxxxxxxxxxx")
        .to_request();
    let status = atest::call_service(&app, req).await.status().as_u16();
    assert!(status == 400 || status == 415, "{status}");
}

async fn login_from<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    ip: &str,
    email: &str,
    password: &str,
) -> u16 {
    let req = atest::TestRequest::post()
        .uri("/auth/login")
        .peer_addr(format!("{ip}:40000").parse().unwrap())
        .set_json(json!({"email": email, "password": password}))
        .to_request();
    atest::call_service(app, req).await.status().as_u16()
}

#[actix_web::test]
async fn a_lockout_from_one_address_does_not_lock_out_the_owner() {
    // Anyone who knows the email can trip the lockout; it must only stop them.
    let ctx = Ctx::new();
    let app = app!(ctx);
    assert_eq!(signup(&app, "alice@example.com", PW).await.0, 201);
    let attacker = "203.0.113.7";
    for _ in 0..MAX_FAILURES {
        assert_eq!(
            login_from(&app, attacker, "alice@example.com", "wrong password!!").await,
            401
        );
    }
    assert_eq!(
        login_from(&app, attacker, "alice@example.com", PW).await,
        429
    );
    assert_eq!(
        login_from(&app, "198.51.100.9", "alice@example.com", PW).await,
        200
    );
}

#[actix_web::test]
async fn a_bearer_token_wins_over_the_session_cookie() {
    // A native webview can hold an httpOnly cookie it can't clear; the token
    // the app actually holds must decide who it is.
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let b = ctx.user("bob");
    let both = |bearer: &str| {
        atest::TestRequest::get()
            .uri("/users/me")
            .cookie(actix_web::cookie::Cookie::new(
                "session_token",
                a.token.clone(),
            ))
            .insert_header(("Authorization", format!("Bearer {bearer}")))
            .to_request()
    };
    let resp = atest::call_service(&app, both(&b.token)).await;
    assert_eq!(resp.status(), 200);
    let body: Value = atest::read_body_json(resp).await;
    assert_eq!(body["id"], json!(b.id));

    // A signed-out (revoked) token doesn't fall back to the cookie.
    let (status, _) = send(
        &app,
        "POST",
        "/users/me/sessions/revoke",
        As::Bearer(&b),
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        atest::call_service(&app, both(&b.token)).await.status(),
        401
    );
    assert_eq!(
        atest::call_service(&app, both("garbage")).await.status(),
        401
    );
}
