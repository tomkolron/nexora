//! The connect → discover → sync flow against a fake integration runner, so
//! the backend's handling of runner responses (and runner errors) is pinned
//! down end to end.

mod common;

use std::sync::OnceLock;

use actix_web::{App, HttpResponse, HttpServer, web};
use common::*;
use serde_json::{Value, json};

// Every fake response closes its connection. The backend's sidecar client is a
// process-wide static, and each test runs on its own runtime: a pooled
// keep-alive connection from a finished test's runtime would fail the next one.

/// Fake runner keyed off `config.api_key`: "bad" fails validation, "flaky"
/// validates but fails discovery, anything else has one lamp that is ON.
async fn fake_validate(body: web::Json<Value>) -> HttpResponse {
    match body["config"]["api_key"].as_str() {
        Some("bad") => HttpResponse::BadRequest()
            .force_close()
            .json(json!({"detail": "Invalid API key"})),
        _ => HttpResponse::Ok().force_close().json(json!({"ok": true})),
    }
}

async fn fake_devices(body: web::Json<Value>) -> HttpResponse {
    match body["config"]["api_key"].as_str() {
        Some("flaky") => HttpResponse::BadGateway()
            .force_close()
            .json(json!({"detail": "Couldn't reach Fake: connection refused"})),
        _ => HttpResponse::Ok().force_close().json(json!([
            {"external_id": "d1", "name": "Lamp", "device_type": "light", "model": "L1"}
        ])),
    }
}

async fn fake_states() -> HttpResponse {
    HttpResponse::Ok().force_close().json(json!({"d1": "ON"}))
}

async fn fake_plugins() -> HttpResponse {
    HttpResponse::Ok().force_close().json(json!([
        {"id": "fake", "name": "Fake", "description": "", "available": true,
         "unavailable_reason": null, "credentials_fields": []},
        // An older runner that doesn't report availability yet.
        {"id": "old", "name": "Old", "description": "", "credentials_fields": []}
    ]))
}

/// Starts the fake runner once per test binary and points the backend at it.
fn fake_runner() {
    static ADDR: OnceLock<String> = OnceLock::new();
    ADDR.get_or_init(|| {
        init_env();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            actix_web::rt::System::new().block_on(async move {
                let server = HttpServer::new(|| {
                    App::new()
                        .route("/plugins", web::get().to(fake_plugins))
                        .route("/plugins/{kind}/validate", web::post().to(fake_validate))
                        .route("/plugins/{kind}/devices", web::post().to(fake_devices))
                        .route("/plugins/{kind}/states", web::post().to(fake_states))
                })
                .workers(1)
                .bind("127.0.0.1:0")
                .unwrap();
                tx.send(server.addrs()[0]).unwrap();
                server.run().await.unwrap();
            });
        });
        let url = format!("http://{}", rx.recv().unwrap());
        // SAFETY: set once, before any handler in this binary reads it.
        unsafe { std::env::set_var("INTEGRATION_RUNNER_URL", &url) };
        url
    });
}

fn create_body(api_key: &str) -> Value {
    json!({"kind": "fake", "name": "My fake", "config": {"api_key": api_key}})
}

#[actix_web::test]
async fn bad_credentials_return_the_runner_message_and_save_nothing() {
    fake_runner();
    let ctx = Ctx::new();
    let app = app!(ctx);
    let u = ctx.user("alice");

    let (status, body) = send(
        &app,
        "POST",
        "/integrations",
        As::Bearer(&u),
        Some(&create_body("bad")),
    )
    .await;
    assert_eq!(status, 400);
    // Not the raw `{"detail": …}` JSON the runner sent.
    assert_eq!(body["error"], "Invalid API key");

    let (_, list) = send(&app, "GET", "/integrations", As::Bearer(&u), None).await;
    assert_eq!(list, json!([]));
}

#[actix_web::test]
async fn connecting_discovers_devices_immediately() {
    fake_runner();
    let ctx = Ctx::new();
    let app = app!(ctx);
    let u = ctx.user("bob");

    let (status, body) = send(
        &app,
        "POST",
        "/integrations",
        As::Bearer(&u),
        Some(&create_body("ok")),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["status"], "connected");
    assert_eq!(body["device_count"], 1);
    let id = body["id"].as_str().unwrap().to_string();

    let (_, list) = send(&app, "GET", "/integrations", As::Bearer(&u), None).await;
    assert_eq!(list[0]["status"], "connected");
    assert_eq!(list[0]["error"], Value::Null);

    let (_, devices) = send(
        &app,
        "GET",
        &format!("/integrations/{id}/devices"),
        As::Bearer(&u),
        None,
    )
    .await;
    assert_eq!(devices[0]["external_id"], "d1");
    assert_eq!(devices[0]["state"], "ON");
}

#[actix_web::test]
async fn a_failed_discovery_is_saved_as_an_error_the_user_can_see() {
    fake_runner();
    let ctx = Ctx::new();
    let app = app!(ctx);
    let u = ctx.user("carol");

    let (status, body) = send(
        &app,
        "POST",
        "/integrations",
        As::Bearer(&u),
        Some(&create_body("flaky")),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["status"], "error");
    assert_eq!(body["error"], "Couldn't reach Fake: connection refused");
    let id = body["id"].as_str().unwrap().to_string();

    let (_, list) = send(&app, "GET", "/integrations", As::Bearer(&u), None).await;
    assert_eq!(list[0]["status"], "error");
    assert_eq!(list[0]["error"], "Couldn't reach Fake: connection refused");

    let (status, body) = send(
        &app,
        "POST",
        &format!("/integrations/{id}/sync"),
        As::Bearer(&u),
        None,
    )
    .await;
    assert_eq!(status, 400);
    assert_eq!(body["error"], "Couldn't reach Fake: connection refused");
}

#[actix_web::test]
async fn blank_name_is_rejected() {
    fake_runner();
    let ctx = Ctx::new();
    let app = app!(ctx);
    let u = ctx.user("dave");
    let body = json!({"kind": "fake", "name": "  ", "config": {"api_key": "ok"}});
    let (status, body) = send(&app, "POST", "/integrations", As::Bearer(&u), Some(&body)).await;
    assert_eq!(status, 400);
    assert_eq!(body["error"], "Name is required");
}

#[actix_web::test]
async fn plugins_report_availability_defaulting_to_available() {
    fake_runner();
    let ctx = Ctx::new();
    let app = app!(ctx);
    let u = ctx.user("erin");
    let (status, body) = send(&app, "GET", "/integrations/plugins", As::Bearer(&u), None).await;
    assert_eq!(status, 200);
    assert_eq!(body[0]["available"], true);
    assert_eq!(body[1]["available"], true);
    assert_eq!(body[1]["unavailable_reason"], Value::Null);
}
