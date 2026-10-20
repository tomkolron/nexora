//! Home health end to end: what devices publish over MQTT goes through ingest
//! and comes back out of the API as device rows and issues.

mod common;

use common::*;
use nexora::devices::ingest::{ChartedTopics, Incoming, write_batch};
use serde_json::{Value, json};

fn publish(ctx: &Ctx, user: &TestUser, device: &str, suffix: &str, payload: &str) {
    let m = Incoming::parse(
        &format!("home/{}/devices/{device}/{suffix}", user.id),
        payload.as_bytes(),
    )
    .unwrap();
    write_batch(&mut ctx.conn(), &[m], &mut ChartedTopics::default()).unwrap();
}

#[actix_web::test]
async fn a_weak_device_shows_up_with_its_vitals_and_an_issue() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let (_, dev) = send(
        &app,
        "POST",
        "/devices",
        As::Bearer(&a),
        Some(&json!({"name": "Porch"})),
    )
    .await;
    let device = dev["id"].as_str().unwrap().to_string();

    publish(&ctx, &a, &device, "status", "online");
    publish(&ctx, &a, &device, "fw", "1.4.0");
    publish(
        &ctx,
        &a,
        &device,
        "health",
        r#"{"rssi":-88,"uptime":7200,"heap":150000,"min_heap":120000,"reset":"power-on"}"#,
    );

    let (status, o) = send(&app, "GET", "/home-health", As::Bearer(&a), None).await;
    assert_eq!(status, 200, "{o}");
    let row = &o["devices"][0];
    assert_eq!(row["id"], device.as_str());
    assert_eq!(row["status"], "online");
    assert_eq!(row["rssi"], -88);
    assert_eq!(row["signal"], "very weak");
    assert_eq!(row["fw_version"], "1.4.0");
    assert_eq!(row["uptime_s"], 7200);
    assert_eq!(row["reconnects_24h"], 1);
    assert_eq!(row["can_restart"], true);
    assert_eq!(row["worst"], "critical");

    let issue = &o["issues"][0];
    assert_eq!(issue["code"], "weak_signal");
    assert_eq!(issue["severity"], "critical");
    assert!(issue["suggestion"].as_str().unwrap().contains("Wi-Fi"));

    assert_eq!(
        o["summary"],
        json!({"critical": 1, "warning": 0, "info": 0})
    );

    // Nothing of A's leaks to B.
    let b = ctx.user("bob");
    let (_, ob) = send(&app, "GET", "/home-health", As::Bearer(&b), None).await;
    assert_eq!(ob["devices"], json!([]));
    assert_eq!(ob["issues"], json!([]));
}

#[actix_web::test]
async fn restart_is_only_for_the_owner() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let b = ctx.user("bob");
    let (_, dev) = send(
        &app,
        "POST",
        "/devices",
        As::Bearer(&a),
        Some(&json!({"name": "Porch"})),
    )
    .await;
    let uri = format!("/devices/{}/restart", dev["id"].as_str().unwrap());
    assert_eq!(send(&app, "POST", &uri, As::Bearer(&b), None).await.0, 404);
    assert_eq!(send(&app, "POST", &uri, As::Bearer(&a), None).await.0, 200);
}

#[actix_web::test]
async fn deleting_a_device_clears_its_issues() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let (_, dev) = send(
        &app,
        "POST",
        "/devices",
        As::Bearer(&a),
        Some(&json!({"name": "Porch"})),
    )
    .await;
    let device = dev["id"].as_str().unwrap().to_string();
    publish(&ctx, &a, &device, "health", r#"{"rssi":-90,"uptime":100}"#);
    send(&app, "GET", "/home-health", As::Bearer(&a), None).await;

    let (status, _) = send(
        &app,
        "DELETE",
        &format!("/devices/{device}"),
        As::Bearer(&a),
        None,
    )
    .await;
    assert!((200..300).contains(&status));
    let (_, o) = send(&app, "GET", "/home-health", As::Bearer(&a), None).await;
    assert_eq!(
        o["summary"],
        json!({"critical": 0, "warning": 0, "info": 0})
    );
    assert_eq!(o["issues"], json!([]));
}

#[actix_web::test]
async fn a_dismissed_issue_stays_hidden_until_it_clears() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let b = ctx.user("bob");
    let (_, dev) = send(
        &app,
        "POST",
        "/devices",
        As::Bearer(&a),
        Some(&json!({"name": "Porch"})),
    )
    .await;
    let device = dev["id"].as_str().unwrap().to_string();
    publish(&ctx, &a, &device, "health", r#"{"rssi":-90,"uptime":100}"#);
    let (_, o) = send(&app, "GET", "/home-health", As::Bearer(&a), None).await;
    let id = o["issues"][0]["id"].as_str().unwrap().to_string();
    let uri = format!("/home-health/issues/{id}/dismiss");

    // Only the owner can dismiss it.
    assert_eq!(send(&app, "POST", &uri, As::Bearer(&b), None).await.0, 404);
    assert_eq!(send(&app, "POST", &uri, As::Bearer(&a), None).await.0, 204);

    // Gone from the list, the counts and the device's colour — and it stays
    // gone on the next evaluation, while the signal is still weak.
    for _ in 0..2 {
        let (_, o) = send(&app, "GET", "/home-health", As::Bearer(&a), None).await;
        assert_eq!(o["issues"], json!([]));
        assert_eq!(
            o["summary"],
            json!({"critical": 0, "warning": 0, "info": 0})
        );
        assert_eq!(o["devices"][0]["worst"], Value::Null);
    }

    // The signal recovers (the issue resolves), then drops again: that is a
    // new problem, and it shows. RSSI is smoothed, so it takes a few samples
    // each way.
    for up in [200, 210, 220, 230] {
        publish(
            &ctx,
            &a,
            &device,
            "health",
            &format!(r#"{{"rssi":-40,"uptime":{up}}}"#),
        );
    }
    let (_, o) = send(&app, "GET", "/home-health", As::Bearer(&a), None).await;
    assert_eq!(o["issues"], json!([]), "recovered");
    for up in [300, 310, 320, 330, 340] {
        publish(
            &ctx,
            &a,
            &device,
            "health",
            &format!(r#"{{"rssi":-95,"uptime":{up}}}"#),
        );
    }
    let (_, o) = send(&app, "GET", "/home-health", As::Bearer(&a), None).await;
    assert_eq!(o["issues"][0]["code"], "weak_signal");
    assert_eq!(
        send(&app, "POST", &uri, As::Bearer(&a), None).await.0,
        404,
        "the old issue is resolved"
    );
}
