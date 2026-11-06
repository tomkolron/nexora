//! The monitoring panel: app admins see every home's devices, versions,
//! connection log and alerts; nobody else can tell it exists.

mod common;

use common::*;
use nexora::devices::ingest::{ChartedTopics, Incoming, write_batch};
use nexora::devices::logs;
use serde_json::json;

fn publish(ctx: &Ctx, user: &TestUser, device: &str, suffix: &str, payload: &str) {
    let m = Incoming::parse(&format!("home/{}/devices/{device}/{suffix}", user.id), payload.as_bytes()).unwrap();
    write_batch(&mut ctx.conn(), &[m], &mut ChartedTopics::default()).unwrap();
}

#[actix_web::test]
async fn admins_see_every_homes_devices_and_alerts() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let b = ctx.user("bob");
    let (_, dev) = send(&app, "POST", "/devices", As::Bearer(&a), Some(&json!({"name": "Porch"}))).await;
    let porch = dev["id"].as_str().unwrap().to_string();
    let (_, dev) = send(&app, "POST", "/devices", As::Bearer(&b), Some(&json!({"name": "Kettle"}))).await;
    let kettle = dev["id"].as_str().unwrap().to_string();

    publish(&ctx, &a, &porch, "status", "online");
    publish(&ctx, &a, &porch, "fw", "1.4.0");
    publish(&ctx, &a, &porch, "health", r#"{"rssi":-88,"uptime":7200,"heap":150000,"min_heap":120000,"reset":"power-on"}"#);
    publish(&ctx, &b, &kettle, "status", "online");
    publish(&ctx, &b, &kettle, "fw", "1.10.0");
    // The monitor records alice's weak-signal alert.
    send(&app, "GET", "/home-health", As::Bearer(&a), None).await;

    // Everyone else: it isn't there.
    assert_eq!(send(&app, "GET", "/admin/monitoring", As::Anonymous, None).await.0, 404);
    assert_eq!(send(&app, "GET", "/admin/monitoring", As::Bearer(&a), None).await.0, 404);
    let path = format!("/admin/monitoring/devices/{porch}");
    assert_eq!(send(&app, "GET", &path, As::Bearer(&a), None).await.0, 404);

    let admin = ctx.app_admin();
    let (status, o) = send(&app, "GET", "/admin/monitoring", As::Bearer(&admin), None).await;
    assert_eq!(status, 200, "{o}");
    assert_eq!(o["summary"]["homes"], 2);
    assert_eq!(o["summary"]["devices"], 2);
    assert_eq!(o["summary"]["online"], 2);
    assert_eq!(o["summary"]["newest_version"], "1.10.0");
    assert_eq!(o["summary"]["versions"][0]["version"], "1.10.0");
    assert_eq!(o["summary"]["versions"][1]["version"], "1.4.0");
    assert_eq!(o["summary"]["versions"][0]["newest"], true);
    assert_eq!(o["summary"]["versions"][1]["newest"], false);

    let rows = o["devices"].as_array().unwrap();
    let row = rows.iter().find(|d| d["id"] == porch.as_str()).unwrap();
    assert_eq!(row["home_id"], a.id.as_str());
    assert_eq!(row["version"], "1.4.0");
    assert_eq!(row["uptime_s"], 7200);
    assert_eq!(row["rssi"], -88);
    assert_eq!(row["open_alerts"]["critical"], 1);
    assert_eq!(row["behind"], true);
    let kettle_row = rows.iter().find(|d| d["id"] == kettle.as_str()).unwrap();
    assert_eq!(kettle_row["behind"], false);

    let alert = o["alerts"].as_array().unwrap().iter().find(|i| i["code"] == "weak_signal").unwrap();
    assert_eq!(alert["home_id"], a.id.as_str());
    assert_eq!(alert["subject_name"], "Porch");

    let (status, d) = send(&app, "GET", &path, As::Bearer(&admin), None).await;
    assert_eq!(status, 200, "{d}");
    assert_eq!(d["device"]["name"], "Porch");
    assert_eq!(d["device"]["behind"], true, "the device page knows too");
    assert_eq!(d["events"][0]["kind"], "connect");
    assert_eq!(d["alerts"][0]["code"], "weak_signal");

    assert_eq!(send(&app, "GET", "/admin/monitoring/devices/nope", As::Bearer(&admin), None).await.0, 404);
}

#[actix_web::test]
async fn admins_read_logs_and_act_on_any_device() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let (_, dev) = send(&app, "POST", "/devices", As::Bearer(&a), Some(&json!({"name": "Porch"}))).await;
    let porch = dev["id"].as_str().unwrap().to_string();
    let (_, dev) = send(&app, "POST", "/devices", As::Bearer(&a), Some(&json!({"name": "Hall"}))).await;
    let hall = dev["id"].as_str().unwrap().to_string();
    publish(&ctx, &a, &porch, "log", "fw=1.6.0 uptime=120s heap=180000");
    publish(&ctx, &a, &porch, "log", "wifi rssi=-61");
    let admin = ctx.app_admin();
    let base = format!("/admin/monitoring/devices/{porch}");

    // Everyone else, the owner included: none of it is there.
    for (method, path) in [("GET", "/logs"), ("POST", "/logs/request"), ("POST", "/restart"), ("POST", "/update")] {
        let uri = format!("{base}{path}");
        assert_eq!(send(&app, method, &uri, As::Bearer(&a), None).await.0, 404, "{method} {uri}");
    }

    let (status, logs) = send(&app, "GET", &format!("{base}/logs"), As::Bearer(&admin), None).await;
    assert_eq!(status, 200, "{logs}");
    assert_eq!(logs["lines"][0]["text"], "fw=1.6.0 uptime=120s heap=180000");
    assert_eq!(logs["lines"][1]["text"], "wifi rssi=-61");
    let (_, other) = send(&app, "GET", &format!("/admin/monitoring/devices/{hall}/logs"), As::Bearer(&admin), None).await;
    assert_eq!(other["lines"], json!([]));

    assert_eq!(send(&app, "POST", &format!("{base}/logs/request"), As::Bearer(&admin), None).await.0, 200);
    assert_eq!(send(&app, "POST", &format!("{base}/restart"), As::Bearer(&admin), None).await.0, 200);
    assert_eq!(send(&app, "POST", "/admin/monitoring/devices/nope/restart", As::Bearer(&admin), None).await.0, 404);

    // An admin's update is the owner's: the same answer for the same kind of device.
    let (admin_status, admin_body) = send(&app, "POST", &format!("{base}/update"), As::Bearer(&admin), None).await;
    let owner_uri = format!("/devices/{hall}/ota/build");
    let (owner_status, owner_body) = send(&app, "POST", &owner_uri, As::Bearer(&a), Some(&json!({"deploy": true}))).await;
    assert_eq!(admin_status, owner_status, "admin: {admin_body} owner: {owner_body}");
    assert_eq!(admin_body.get("error").is_some(), owner_body.get("error").is_some());
}

#[actix_web::test]
async fn a_dismissed_alert_counts_the_same_everywhere() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let (_, dev) = send(&app, "POST", "/devices", As::Bearer(&a), Some(&json!({"name": "Porch"}))).await;
    let porch = dev["id"].as_str().unwrap().to_string();
    publish(&ctx, &a, &porch, "status", "online");
    publish(&ctx, &a, &porch, "health", r#"{"rssi":-88,"uptime":7200,"heap":150000,"min_heap":120000,"reset":"power-on"}"#);
    let (_, h) = send(&app, "GET", "/home-health", As::Bearer(&a), None).await;
    let issue = h["issues"][0]["id"].as_str().unwrap().to_string();
    let dismiss = format!("/home-health/issues/{issue}/dismiss");
    assert_eq!(send(&app, "POST", &dismiss, As::Bearer(&a), None).await.0, 204);

    // The user hid it, but the problem is still there: the summary, the
    // device's row and the alert list all still count it.
    let (_, o) = send(&app, "GET", "/admin/monitoring", As::Bearer(&ctx.app_admin()), None).await;
    assert_eq!(o["summary"]["alerts"]["critical"], 1, "{o}");
    assert_eq!(o["devices"][0]["open_alerts"]["critical"], 1);
    assert!(o["alerts"][0]["dismissed_at"].is_string());
}

#[actix_web::test]
async fn a_devices_page_is_its_own_data_only() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let b = ctx.user("bob");
    let (_, dev) = send(&app, "POST", "/devices", As::Bearer(&a), Some(&json!({"name": "Porch"}))).await;
    let porch = dev["id"].as_str().unwrap().to_string();
    let (_, dev) = send(&app, "POST", "/devices", As::Bearer(&b), Some(&json!({"name": "Kettle"}))).await;
    let kettle = dev["id"].as_str().unwrap().to_string();
    publish(&ctx, &a, &porch, "status", "online");
    publish(&ctx, &a, &porch, "fw", "1.6.0");
    publish(&ctx, &b, &kettle, "status", "online");
    publish(&ctx, &b, &kettle, "fw", "1.5.0");
    publish(&ctx, &b, &kettle, "health", r#"{"rssi":-88,"uptime":7200,"heap":150000,"min_heap":120000,"reset":"power-on"}"#);
    send(&app, "GET", "/home-health", As::Bearer(&b), None).await;

    let admin = ctx.app_admin();
    let (_, d) = send(&app, "GET", &format!("/admin/monitoring/devices/{porch}"), As::Bearer(&admin), None).await;
    assert_eq!(d["device"]["owner_email"], "alice@example.com", "{d}");
    assert_eq!(d["device"]["version"], "1.6.0");
    assert_eq!(d["device"]["open_alerts"]["critical"], 0);
    assert_eq!(d["alerts"], json!([]));
    let (_, d) = send(&app, "GET", &format!("/admin/monitoring/devices/{kettle}"), As::Bearer(&admin), None).await;
    assert_eq!(d["device"]["owner_email"], "bob@example.com");
    assert_eq!(d["device"]["version"], "1.5.0");
    assert_eq!(d["device"]["open_alerts"]["critical"], 1);
}

#[actix_web::test]
async fn replayed_log_lines_are_skipped_and_a_deleted_devices_log_goes() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let (_, dev) = send(&app, "POST", "/devices", As::Bearer(&a), Some(&json!({"name": "Porch"}))).await;
    let porch = dev["id"].as_str().unwrap().to_string();
    let mut old = Incoming::parse(&format!("home/{}/devices/{porch}/log", a.id), b"retained boot line").unwrap();
    old.retained = true;
    write_batch(&mut ctx.conn(), &[old], &mut ChartedTopics::default()).unwrap();
    publish(&ctx, &a, &porch, "log", "fresh line");

    let admin = ctx.app_admin();
    let logs = format!("/admin/monitoring/devices/{porch}/logs");
    let (_, l) = send(&app, "GET", &logs, As::Bearer(&admin), None).await;
    assert_eq!(l["lines"].as_array().unwrap().len(), 1, "{l}");
    assert_eq!(l["lines"][0]["text"], "fresh line");

    assert_eq!(send(&app, "DELETE", &format!("/devices/{porch}"), As::Bearer(&a), None).await.0, 204);
    assert!(logs::lines(&mut ctx.conn(), &a.id, &porch, 10).unwrap().is_empty());
    assert_eq!(send(&app, "GET", &logs, As::Bearer(&admin), None).await.0, 404);
}

#[actix_web::test]
async fn logs_are_kept_a_week_and_500_lines_per_device() {
    let ctx = Ctx::new();
    let conn = &mut ctx.conn();
    let now = chrono::Utc::now().naive_utc();
    let old = now - logs::LOG_RETENTION - chrono::Duration::minutes(1);
    logs::record(conn, "h1", "quiet", "from last week", old).unwrap();
    logs::record(conn, "h1", "quiet", "from today", now).unwrap();
    for i in 0..logs::LINES_PER_DEVICE + 20 {
        logs::record(conn, "h1", "chatty", &format!("line {i}"), now).unwrap();
    }
    logs::record(conn, "h2", "chatty", "another home's device", now).unwrap();

    let removed = nexora::health::db::prune(conn, now).unwrap();
    assert!(removed >= 21, "{removed}");
    let quiet = logs::lines(conn, "h1", "quiet", 10).unwrap();
    assert_eq!(quiet.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(), ["from today"]);
    let chatty = logs::lines(conn, "h1", "chatty", 1000).unwrap();
    assert_eq!(chatty.len() as i64, logs::LINES_PER_DEVICE);
    assert_eq!(chatty[0].text, "line 20", "the oldest go first");
    assert_eq!(chatty.last().unwrap().text, format!("line {}", logs::LINES_PER_DEVICE + 19));
    assert_eq!(logs::lines(conn, "h2", "chatty", 10).unwrap().len(), 1);
    // Nothing left to prune.
    assert_eq!(logs::prune(conn, now).unwrap(), 0);
}

#[actix_web::test]
async fn a_long_line_is_cut() {
    let ctx = Ctx::new();
    let conn = &mut ctx.conn();
    logs::record(conn, "h", "d", &"é".repeat(5000), chrono::Utc::now().naive_utc()).unwrap();
    assert_eq!(logs::lines(conn, "h", "d", 1).unwrap()[0].text.chars().count(), 1000);
}

#[actix_web::test]
async fn build_metadata_doesnt_make_a_device_behind() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let mut ids = Vec::new();
    for (name, fw) in [("A", "1.10.0"), ("B", "1.10.0+abc"), ("C", "1.10.0-rc1")] {
        let (_, dev) = send(&app, "POST", "/devices", As::Bearer(&a), Some(&json!({"name": name}))).await;
        let id = dev["id"].as_str().unwrap().to_string();
        publish(&ctx, &a, &id, "fw", fw);
        ids.push(id);
    }
    let (_, o) = send(&app, "GET", "/admin/monitoring", As::Bearer(&ctx.app_admin()), None).await;
    let behind = |id: &str| o["devices"].as_array().unwrap().iter().find(|d| d["id"] == id).unwrap()["behind"].clone();
    assert_eq!(behind(&ids[0]), false, "{o}");
    assert_eq!(behind(&ids[1]), false);
    assert_eq!(behind(&ids[2]), true, "a pre-release is behind its release");
}
