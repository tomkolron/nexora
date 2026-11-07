//! Fleet rollouts of the server's firmware release: who they reach, how the
//! worker sends and settles, when they pause and end, and who can run them.

mod common;

use common::*;
use nexora::devices::ingest::{ChartedTopics, Incoming, write_batch};
use nexora::ota::rollouts::tick;
use serde_json::{Value, json};

fn publish(ctx: &Ctx, user: &TestUser, device: &str, suffix: &str, payload: &str) {
    let m = Incoming::parse(&format!("home/{}/devices/{device}/{suffix}", user.id), payload.as_bytes()).unwrap();
    write_batch(&mut ctx.conn(), &[m], &mut ChartedTopics::default()).unwrap();
}

async fn run(ctx: &Ctx, minutes_later: i64) {
    let now = chrono::Utc::now().naive_utc() + chrono::Duration::minutes(minutes_later);
    tick(&mut ctx.conn(), &ctx.mqtt, Some(RELEASE_VERSION), now).await.unwrap();
}

async fn new_device<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, who: &TestUser, name: &str) -> String {
    let (s, dev) = send(app, "POST", "/devices", As::Bearer(who), Some(&json!({"name": name}))).await;
    assert_eq!(s, 201, "{dev}");
    dev["id"].as_str().unwrap().to_string()
}

async fn rollout<S: Svc<B>, B: actix_web::body::MessageBody>(ctx: &Ctx, app: &S) -> Value {
    let (s, l) = send(app, "GET", "/admin/rollouts", As::Bearer(&ctx.app_admin()), None).await;
    assert_eq!(s, 200, "{l}");
    l["rollouts"][0].clone()
}

async fn states<S: Svc<B>, B: actix_web::body::MessageBody>(ctx: &Ctx, app: &S, id: &str) -> Vec<(String, String)> {
    let (s, d) = send(app, "GET", &format!("/admin/rollouts/{id}/devices"), As::Bearer(&ctx.app_admin()), None).await;
    assert_eq!(s, 200, "{d}");
    let mut v: Vec<(String, String)> = d
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["device_name"].as_str().unwrap_or("").to_string(), r["state"].as_str().unwrap().to_string()))
        .collect();
    v.sort();
    v
}

fn pair(name: &str, state: &str) -> (String, String) {
    (name.to_string(), state.to_string())
}

const HOUR: i64 = 60;

fn set_firmware(ctx: &Ctx, device: &str, status: &str) {
    use diesel::prelude::*;
    use nexora::schema::device_firmware;
    diesel::update(device_firmware::table.find(device))
        .set((device_firmware::ota_status.eq(status), device_firmware::target_version.eq(RELEASE_VERSION)))
        .execute(&mut ctx.conn())
        .unwrap();
}

/// The test fakes the rollout's clock, not the update path's: make the last
/// send look as old as the fake clock says, so a retry isn't refused as an
/// update still in progress (5 real minutes, ota::state).
fn age_last_send(ctx: &Ctx, device: &str) {
    use diesel::prelude::*;
    use nexora::schema::device_firmware;
    let long_ago = chrono::Utc::now().naive_utc() - chrono::Duration::hours(1);
    diesel::update(device_firmware::table.find(device))
        .set(device_firmware::last_ota_at.eq(Some(long_ago)))
        .execute(&mut ctx.conn())
        .unwrap();
}

async fn detail<S: Svc<B>, B: actix_web::body::MessageBody>(ctx: &Ctx, app: &S, id: &str, name: &str) -> Value {
    let (_, d) = send(app, "GET", &format!("/admin/rollouts/{id}/devices"), As::Bearer(&ctx.app_admin()), None).await;
    d.as_array().unwrap().iter().find(|r| r["device_name"] == name).unwrap().clone()
}

#[actix_web::test]
async fn a_rollout_goes_to_the_listed_accounts_then_widens() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let (ann, bob) = (ctx.user("ann"), ctx.user("bob"));
    let lamp = new_device(&app, &ann, "Lamp").await;
    let fan = new_device(&app, &bob, "Fan").await;
    new_device(&app, &bob, "Kettle").await;
    publish(&ctx, &ann, &lamp, "status", "online");
    publish(&ctx, &ann, &lamp, "fw", "2026.1001.000000+old");
    let admin = ctx.app_admin();

    // Who it would reach, before starting it.
    let (s, p) = send(&app, "GET", &format!("/admin/rollouts/preview?percent=0&home_ids={}", ann.id), As::Bearer(&admin), None).await;
    assert_eq!(s, 200, "{p}");
    assert_eq!(p, json!({"homes": 1, "devices": 1, "on_release": 0}));

    let (s, r) = send(&app, "POST", "/admin/rollouts", As::Bearer(&admin), Some(&json!({"percent": 0, "home_ids": [ann.id]}))).await;
    assert_eq!(s, 201, "{r}");
    assert_eq!(r["version"], RELEASE_VERSION);
    assert_eq!(r["status"], "active");
    assert_eq!(r["homes"][0]["email"], "ann@example.com");
    let id = r["id"].as_str().unwrap().to_string();

    // Ann's lamp is online: sent now. Bob's devices aren't in it.
    run(&ctx, 0).await;
    assert_eq!(states(&ctx, &app, &id).await, [pair("Lamp", "sent")]);
    publish(&ctx, &ann, &lamp, "fw", RELEASE_VERSION);
    run(&ctx, 1).await;
    assert_eq!(states(&ctx, &app, &id).await, [pair("Lamp", "updated")]);

    // Everyone: Bob's offline devices wait for their chance.
    let (s, r) = send(&app, "PUT", &format!("/admin/rollouts/{id}"), As::Bearer(&admin), Some(&json!({"percent": 100}))).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!(r["reach"], json!({"homes": 2, "devices": 3, "on_release": 1}));
    run(&ctx, 2).await;
    assert_eq!(states(&ctx, &app, &id).await, [pair("Fan", "waiting"), pair("Kettle", "waiting"), pair("Lamp", "updated")]);

    // The fan comes online a day later: sent then.
    publish(&ctx, &bob, &fan, "status", "online");
    run(&ctx, 24 * HOUR).await;
    assert_eq!(detail(&ctx, &app, &id, "Fan").await["state"], "sent");
    publish(&ctx, &bob, &fan, "fw", RELEASE_VERSION);
    run(&ctx, 24 * HOUR + 1).await;

    // The kettle never shows up in its 72 hours: expired, and that's the end.
    run(&ctx, 2 + 72 * HOUR + 1).await;
    assert_eq!(states(&ctx, &app, &id).await, [pair("Fan", "updated"), pair("Kettle", "expired"), pair("Lamp", "updated")]);
    let r = rollout(&ctx, &app).await;
    assert_eq!(r["counts"]["updated"], 2, "{r}");
    assert_eq!(r["counts"]["expired"], 1);
    assert_eq!(r["status"], "done");
}

#[actix_web::test]
async fn a_failed_try_is_retried_after_a_wait() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let lamp = new_device(&app, &ann, "Lamp").await;
    publish(&ctx, &ann, &lamp, "status", "online");
    let (_, r) = send(&app, "POST", "/admin/rollouts", As::Bearer(&ctx.app_admin()), Some(&json!({"home_ids": [ann.id], "max_failures": 10}))).await;
    let id = r["id"].as_str().unwrap().to_string();

    run(&ctx, 0).await;
    publish(&ctx, &ann, &lamp, "ota/status", &json!({"phase": "failed", "version": RELEASE_VERSION, "detail": "sha mismatch"}).to_string());
    run(&ctx, 1).await;
    let d = detail(&ctx, &app, &id, "Lamp").await;
    assert_eq!(d["state"], "waiting", "{d}");
    assert_eq!(d["detail"], "try 1 of 5: sha mismatch");
    age_last_send(&ctx, &lamp);
    run(&ctx, 10).await;
    assert_eq!(detail(&ctx, &app, &id, "Lamp").await["state"], "waiting", "not before 15 minutes");
    run(&ctx, 17).await;
    let d = detail(&ctx, &app, &id, "Lamp").await;
    assert_eq!((d["state"].as_str(), d["attempts"].as_i64()), (Some("sent"), Some(2)), "{d}");
    publish(&ctx, &ann, &lamp, "fw", RELEASE_VERSION);
    run(&ctx, 18).await;
    assert_eq!(detail(&ctx, &app, &id, "Lamp").await["state"], "updated");
}

#[actix_web::test]
async fn a_device_that_never_answers_is_tried_five_times_then_failed() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let lamp = new_device(&app, &ann, "Lamp").await;
    publish(&ctx, &ann, &lamp, "status", "online");
    let (_, r) = send(&app, "POST", "/admin/rollouts", As::Bearer(&ctx.app_admin()), Some(&json!({"home_ids": [ann.id], "max_failures": 1}))).await;
    let id = r["id"].as_str().unwrap().to_string();
    // Sent, 30 minutes of silence, 15 minutes' wait: five times over.
    for t in [0, 20, 31, 47, 78, 94, 125, 141, 172, 188] {
        age_last_send(&ctx, &lamp);
        run(&ctx, t).await;
    }
    let d = detail(&ctx, &app, &id, "Lamp").await;
    assert_eq!((d["state"].as_str(), d["attempts"].as_i64()), (Some("sent"), Some(5)), "{d}");
    // Silence while retrying isn't a failure the rollout pauses for.
    assert_eq!(rollout(&ctx, &app).await["status"], "active");
    run(&ctx, 219).await;
    let d = detail(&ctx, &app, &id, "Lamp").await;
    assert_eq!(d["state"], "failed");
    assert_eq!(d["detail"], "no answer within 30 minutes (after 5 tries)");
    // Given up on, it counts.
    run(&ctx, 220).await;
    assert_eq!(rollout(&ctx, &app).await["status"], "paused");

    // It installs the release after all: counted as updated.
    publish(&ctx, &ann, &lamp, "fw", RELEASE_VERSION);
    run(&ctx, 221).await;
    assert_eq!(detail(&ctx, &app, &id, "Lamp").await["state"], "updated");
}

#[actix_web::test]
async fn a_rollback_is_final_and_pauses_at_the_limit() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let lamp = new_device(&app, &ann, "Lamp").await;
    let fan = new_device(&app, &ann, "Fan").await;
    publish(&ctx, &ann, &lamp, "status", "online");
    let admin = ctx.app_admin();
    let (_, r) = send(&app, "POST", "/admin/rollouts", As::Bearer(&admin), Some(&json!({"home_ids": [ann.id], "max_failures": 1}))).await;
    let id = r["id"].as_str().unwrap().to_string();

    run(&ctx, 0).await;
    set_firmware(&ctx, &lamp, "rolled_back");
    run(&ctx, 1).await;
    assert_eq!(detail(&ctx, &app, &id, "Lamp").await["state"], "failed", "not retried");
    run(&ctx, 2).await;
    let r = rollout(&ctx, &app).await;
    assert_eq!(r["status"], "paused", "{r}");
    assert!(r["status_reason"].as_str().unwrap().contains("1 devices failed"));

    // Paused, the fan's 72 hours don't run out; resuming gives it fresh ones.
    run(&ctx, 80 * HOUR).await;
    assert_eq!(detail(&ctx, &app, &id, "Fan").await["state"], "waiting");
    let (s, r) = send(&app, "PUT", &format!("/admin/rollouts/{id}"), As::Bearer(&admin), Some(&json!({"status": "active", "max_failures": 5}))).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!(r["status_reason"], Value::Null);
    let d = detail(&ctx, &app, &id, "Fan").await;
    let since = chrono::NaiveDateTime::parse_from_str(d["since"].as_str().unwrap(), "%Y-%m-%dT%H:%M:%S%.f").unwrap();
    assert!(chrono::Utc::now().naive_utc() - since < chrono::Duration::minutes(1), "{d}");
    let _ = fan;
}

#[actix_web::test]
async fn a_reported_failure_counts_toward_the_limit_while_it_is_retried() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let lamp = new_device(&app, &ann, "Lamp").await;
    publish(&ctx, &ann, &lamp, "status", "online");
    let (_, r) = send(&app, "POST", "/admin/rollouts", As::Bearer(&ctx.app_admin()), Some(&json!({"home_ids": [ann.id], "max_failures": 1}))).await;
    let id = r["id"].as_str().unwrap().to_string();
    run(&ctx, 0).await;
    set_firmware(&ctx, &lamp, "failed");
    run(&ctx, 1).await;
    assert_eq!(detail(&ctx, &app, &id, "Lamp").await["state"], "waiting", "a retry is due");
    run(&ctx, 2).await;
    assert_eq!(rollout(&ctx, &app).await["status"], "paused", "but a bad release stops early");
}

#[actix_web::test]
async fn devices_on_the_release_and_unsupported_boards_are_left_alone() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let current = new_device(&app, &ann, "Current").await;
    let odd = new_device(&app, &ann, "Odd").await;
    publish(&ctx, &ann, &current, "fw", RELEASE_VERSION);
    let (s, _) = send(&app, "PUT", &format!("/devices/{odd}/board"), As::Bearer(&ann), Some(&json!({"board": "esp32dev"}))).await;
    assert_eq!(s, 200);
    let (_, r) = send(&app, "POST", "/admin/rollouts", As::Bearer(&ctx.app_admin()), Some(&json!({"percent": 100}))).await;
    let id = r["id"].as_str().unwrap().to_string();
    // Skipped at once, though it's offline: no waiting out 72 hours.
    run(&ctx, 0).await;
    assert_eq!(states(&ctx, &app, &id).await, [pair("Odd", "skipped")]);
    let r = rollout(&ctx, &app).await;
    assert_eq!(r["status"], "done", "nothing left to send: {r}");
}

#[actix_web::test]
async fn a_new_release_ends_the_old_ones_rollout() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    new_device(&app, &ann, "Lamp").await;
    let (_, r) = send(&app, "POST", "/admin/rollouts", As::Bearer(&ctx.app_admin()), Some(&json!({"percent": 10}))).await;
    assert_eq!(r["status"], "active");
    let now = chrono::Utc::now().naive_utc();
    tick(&mut ctx.conn(), &ctx.mqtt, Some("2027.0101.000000+new"), now).await.unwrap();
    let r = rollout(&ctx, &app).await;
    assert_eq!(r["status"], "done");
    assert!(r["status_reason"].as_str().unwrap().contains("2027.0101.000000+new"));
    // Ended: it can't be changed, and a new one can start.
    let id = r["id"].as_str().unwrap();
    let (s, _) = send(&app, "PUT", &format!("/admin/rollouts/{id}"), As::Bearer(&ctx.app_admin()), Some(&json!({"status": "active"}))).await;
    assert_eq!(s, 409);
    let (s, _) = send(&app, "POST", "/admin/rollouts", As::Bearer(&ctx.app_admin()), Some(&json!({"percent": 10}))).await;
    assert_eq!(s, 201);
}

#[actix_web::test]
async fn one_open_rollout_at_a_time_and_sensible_settings() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let admin = ctx.app_admin();
    for bad in [
        json!({"percent": 0}),
        json!({"percent": 101}),
        json!({"percent": 10, "per_minute": 0}),
        json!({"percent": 10, "max_failures": 0}),
        json!({"home_ids": ["nobody"]}),
    ] {
        let (s, b) = send(&app, "POST", "/admin/rollouts", As::Bearer(&admin), Some(&bad)).await;
        assert_eq!(s, 400, "{bad}: {b}");
    }
    let (s, r) = send(&app, "POST", "/admin/rollouts", As::Bearer(&admin), Some(&json!({"percent": 5}))).await;
    assert_eq!(s, 201);
    assert_eq!(r["per_minute"], 20);
    assert_eq!(r["max_failures"], 5);
    let (s, _) = send(&app, "POST", "/admin/rollouts", As::Bearer(&admin), Some(&json!({"percent": 5}))).await;
    assert_eq!(s, 409, "one open at a time");
    let id = r["id"].as_str().unwrap();
    let (s, r) = send(&app, "PUT", &format!("/admin/rollouts/{id}"), As::Bearer(&admin), Some(&json!({"status": "cancelled"}))).await;
    assert_eq!(s, 200);
    assert_eq!(r["status"], "cancelled");
    let (s, _) = send(&app, "PUT", &format!("/admin/rollouts/{id}"), As::Bearer(&admin), Some(&json!({"status": "nonsense"}))).await;
    assert_eq!(s, 409, "it has ended");
}

#[actix_web::test]
async fn rollouts_are_for_app_admins_only() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    for (m, uri, body) in [
        ("GET", "/admin/rollouts", None),
        ("GET", "/admin/rollouts/preview?percent=10", None),
        ("POST", "/admin/rollouts", Some(json!({"percent": 10}))),
        ("PUT", "/admin/rollouts/x", Some(json!({"status": "paused"}))),
        ("GET", "/admin/rollouts/x/devices", None),
    ] {
        assert_eq!(send(&app, m, uri, As::Bearer(&ann), body.as_ref()).await.0, 404, "{m} {uri}");
        assert_eq!(send(&app, m, uri, As::Anonymous, body.as_ref()).await.0, 404, "{m} {uri}");
    }
}
