//! `/releases/latest` and `/releases/updater` (crate::releases) against a
//! local stand-in for the release bucket.

use actix_web::{App, HttpResponse, HttpServer, test, web};
use nexora::releases::{ReleaseSource, configure_with};
use serde_json::{Value, json};

fn signed() -> Value {
    json!({
        "version": "v1.0.23",
        "publishedAt": "2026-11-06T17:48:04Z",
        "notes": "widget fix",
        "downloads": { "linux-x86_64-appimage": "https://store.example/v1.0.23/nexora.AppImage" },
        "platforms": {
            "linux-x86_64": { "url": "store.example/v1.0.23/nexora.AppImage", "signature": "c2ln\n" },
        },
    })
}

fn unsigned() -> Value {
    json!({ "version": "1.0.22", "publishedAt": "2026-11-01T10:00:00Z", "downloads": {} })
}

/// Serves `/signed.json`, `/unsigned.json`, `/notjson` and errors for the rest
/// (`/missing` 404, `/boom` 500). Returns its base URL.
async fn bucket() -> String {
    let server = HttpServer::new(|| {
        App::new()
            .route("/signed.json", web::get().to(|| async { HttpResponse::Ok().json(signed()) }))
            .route("/unsigned.json", web::get().to(|| async { HttpResponse::Ok().json(unsigned()) }))
            .route("/notjson", web::get().to(|| async { HttpResponse::Ok().body("<html>") }))
            .route("/boom", web::get().to(|| async { HttpResponse::InternalServerError().finish() }))
    })
    .workers(1)
    .bind(("127.0.0.1", 0))
    .unwrap();
    let addr = server.addrs()[0];
    actix_web::rt::spawn(server.run());
    format!("http://{addr}")
}

fn source(url: Option<String>) -> ReleaseSource {
    ReleaseSource { configured: url, configured_public: None }
}

async fn get(source: ReleaseSource, path: &str) -> (u16, Option<String>, Vec<u8>) {
    let app = test::init_service(App::new().configure(|cfg| configure_with(cfg, source))).await;
    let res = test::call_service(&app, test::TestRequest::get().uri(path).to_request()).await;
    let status = res.status().as_u16();
    let cache = res
        .headers()
        .get("cache-control")
        .map(|v| v.to_str().unwrap().to_owned());
    let body = test::read_body(res).await.to_vec();
    (status, cache, body)
}

fn json_of(body: &[u8]) -> Value {
    serde_json::from_slice(body).unwrap()
}

#[actix_web::test]
async fn latest_returns_the_manifest_and_where_it_came_from() {
    let base = bucket().await;
    let url = format!("{base}/signed.json");
    let (status, cache, body) = get(source(Some(url.clone())), "/releases/latest").await;
    assert_eq!(status, 200);
    assert_eq!(cache, None);
    assert_eq!(json_of(&body), json!({ "manifestUrl": url, "manifest": signed() }));
}

#[actix_web::test]
async fn latest_passes_the_bucket_status_through() {
    let base = bucket().await;
    let (status, _, body) = get(source(Some(format!("{base}/missing"))), "/releases/latest").await;
    assert_eq!(status, 404);
    assert_eq!(json_of(&body), json!({ "error": "Manifest request failed (404)" }));

    let (status, _, body) = get(source(Some(format!("{base}/notjson"))), "/releases/latest").await;
    assert_eq!(status, 502);
    assert!(json_of(&body)["error"].is_string());
}

#[actix_web::test]
async fn latest_says_what_it_was_configured_with() {
    let (status, _, body) = get(
        ReleaseSource { configured: Some(String::new()), configured_public: Some("https://b.example/x".into()) },
        "/releases/latest",
    )
    .await;
    assert_eq!(status, 500);
    assert_eq!(
        json_of(&body),
        json!({
            "error": "Manifest URL not configured",
            "received": { "RELEASES_MANIFEST_URL": "", "NEXT_PUBLIC_RELEASES_MANIFEST_URL": "https://b.example/x" },
        })
    );
}

#[actix_web::test]
async fn latest_ignores_a_plain_http_override() {
    let base = bucket().await;
    let url = format!("{base}/signed.json");
    let probe = format!("{base}/unsigned.json");
    let path = format!("/releases/latest?manifest={}", url::form_urlencoded::byte_serialize(probe.as_bytes()).collect::<String>());
    let (status, _, body) = get(source(Some(url.clone())), &path).await;
    assert_eq!(status, 200);
    assert_eq!(json_of(&body)["manifestUrl"], json!(url));
}

#[actix_web::test]
async fn updater_serves_the_tauri_format_cached_for_a_minute() {
    let base = bucket().await;
    let (status, cache, body) = get(source(Some(format!("{base}/signed.json"))), "/releases/updater").await;
    assert_eq!(status, 200);
    assert_eq!(cache.as_deref(), Some("public, max-age=60"));
    assert_eq!(
        json_of(&body),
        json!({
            "version": "1.0.23",
            "notes": "widget fix",
            "pub_date": "2026-11-06T17:48:04Z",
            "platforms": {
                "linux-x86_64": { "url": "https://store.example/v1.0.23/nexora.AppImage", "signature": "c2ln" },
            },
        })
    );
}

#[actix_web::test]
async fn updater_has_nothing_for_an_unsigned_release() {
    let base = bucket().await;
    let (status, _, body) = get(source(Some(format!("{base}/unsigned.json"))), "/releases/updater").await;
    assert_eq!(status, 204);
    assert!(body.is_empty());
}

#[actix_web::test]
async fn updater_reports_bucket_failures_as_bad_gateway() {
    let base = bucket().await;
    let (status, _, body) = get(source(Some(format!("{base}/boom"))), "/releases/updater").await;
    assert_eq!(status, 502);
    assert_eq!(json_of(&body), json!({ "error": "Manifest request failed (500)" }));

    // Nothing listening.
    let (status, _, _) = get(source(Some("http://127.0.0.1:9/latest.json".into())), "/releases/updater").await;
    assert_eq!(status, 502);

    let (status, _, body) = get(source(None), "/releases/updater").await;
    assert_eq!(status, 500);
    assert_eq!(json_of(&body), json!({ "error": "Manifest URL not configured" }));
}
