//! Automations end to end against a real (temporary) database: the HTTP API,
//! the scheduler's claim step, and presence arrival / departure debouncing.

mod common;

use chrono::{DateTime, Duration, Utc};
use common::*;
use nexora::automations::db as adb;
use nexora::automations::engine::{ScanReport, apply_departures, apply_scan, claim_due};
use serde_json::{Value, json};

struct Home {
    user: TestUser,
    component: String,
    device: String,
}

async fn home<S: Svc<B>, B: actix_web::body::MessageBody>(ctx: &Ctx, app: &S) -> Home {
    let user = ctx.user("tom");
    let who = As::Bearer(&user);
    let (_, room) = send(app, "POST", "/templates", who, Some(&json!({"name": "Porch"}))).await;
    let room = room["id"].as_str().unwrap().to_string();
    let (_, c) = send(
        app,
        "POST",
        &format!("/templates/{room}/components"),
        who,
        Some(&json!({"component_type": "toggle", "label": "Porch light", "topic_suffix": "porch", "cmd_suffix": "porch_cmd"})),
    )
    .await;
    let (_, d) = send(app, "POST", "/devices", who, Some(&json!({"name": "porch-esp", "template_id": room}))).await;
    Home {
        component: c["id"].as_str().unwrap().to_string(),
        device: d["id"].as_str().unwrap().to_string(),
        user,
    }
}

fn porch_on(h: &Home) -> Value {
    json!([{ "target": { "kind": "component", "id": h.component }, "state": "on" }])
}

async fn create<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, h: &Home, body: Value) -> Value {
    let (status, json) = send(app, "POST", "/automations", As::Bearer(&h.user), Some(&body)).await;
    assert_eq!(status, 201, "{json}");
    json
}

/// Pretend a timer came due at `at` by moving its next run there.
fn due_at(ctx: &Ctx, id: &str, at: DateTime<Utc>) {
    adb::set_next_fire(&mut ctx.conn(), id, Some(at.naive_utc())).unwrap();
}

fn next_fire(ctx: &Ctx, user: &TestUser, id: &str) -> Option<DateTime<Utc>> {
    adb::get_automation(&mut ctx.conn(), id, &user.id)
        .unwrap()
        .and_then(|r| r.next_fire_at)
        .map(|t| t.and_utc())
}

#[actix_web::test]
async fn a_due_timer_runs_exactly_once_and_moves_to_its_next_slot() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let a = create(&app, &h, json!({
        "trigger": { "type": "weekly", "time": "07:00", "days": [0, 1, 2, 3, 4, 5, 6] },
        "actions": porch_on(&h),
    }))
    .await;
    let id = a["id"].as_str().unwrap();
    assert!(a["next_fire_at"].is_string(), "{a}");

    let now = Utc::now();
    due_at(&ctx, id, now - Duration::seconds(5));
    let runs = claim_due(&mut ctx.conn(), now).unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].user_id, h.user.id);
    assert_eq!(runs[0].actions.len(), 1);

    // A second pass (or a second backend process) finds nothing to do.
    assert!(claim_due(&mut ctx.conn(), now).unwrap().is_empty());
    let next = next_fire(&ctx, &h.user, id).unwrap();
    assert!(next > now && next <= now + Duration::days(1), "{next}");
}

#[actix_web::test]
async fn a_one_shot_timer_removes_itself() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let at = Utc::now() + Duration::minutes(30);
    let a = create(&app, &h, json!({
        "trigger": { "type": "once", "at": at.to_rfc3339() },
        "actions": porch_on(&h),
    }))
    .await;
    let id = a["id"].as_str().unwrap();
    let now = Utc::now();
    due_at(&ctx, id, now - Duration::seconds(1));
    assert_eq!(claim_due(&mut ctx.conn(), now).unwrap().len(), 1);
    let (_, list) = send(&app, "GET", "/automations", As::Bearer(&h.user), None).await;
    assert_eq!(list, json!([]));
}

#[actix_web::test]
async fn a_timer_missed_during_an_outage_is_skipped_not_run_late() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let a = create(&app, &h, json!({
        "trigger": { "type": "weekly", "time": "18:00", "days": [0, 1, 2, 3, 4, 5, 6] },
        "actions": porch_on(&h),
    }))
    .await;
    let id = a["id"].as_str().unwrap();
    let now = Utc::now();
    due_at(&ctx, id, now - Duration::hours(2));
    assert!(claim_due(&mut ctx.conn(), now).unwrap().is_empty());
    assert!(next_fire(&ctx, &h.user, id).unwrap() > now);
}

#[actix_web::test]
async fn a_one_shot_saved_just_after_its_time_runs_on_the_next_tick() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let at = Utc::now() - Duration::seconds(30);
    let a = create(&app, &h, json!({
        "trigger": { "type": "once", "at": at.to_rfc3339() },
        "actions": porch_on(&h),
    }))
    .await;
    assert!(a["next_fire_at"].is_string(), "a just-past one-shot must still be scheduled: {a}");
    assert_eq!(claim_due(&mut ctx.conn(), Utc::now()).unwrap().len(), 1);
    let (_, list) = send(&app, "GET", "/automations", As::Bearer(&h.user), None).await;
    assert_eq!(list, json!([]));

    // More than a minute in the past is refused outright.
    let (status, _) = send(&app, "POST", "/automations", As::Bearer(&h.user), Some(&json!({
        "trigger": { "type": "once", "at": (Utc::now() - Duration::minutes(5)).to_rfc3339() },
        "actions": porch_on(&h),
    })))
    .await;
    assert_eq!(status, 400);
}

#[actix_web::test]
async fn a_missed_one_shot_still_turns_things_off_but_not_on() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let at = Utc::now() + Duration::minutes(30);
    let a = create(&app, &h, json!({
        "trigger": { "type": "once", "at": at.to_rfc3339() },
        "actions": [
            { "target": { "kind": "component", "id": h.component }, "state": "off" },
            { "target": { "kind": "component", "id": h.component }, "state": "on" },
        ],
    }))
    .await;
    let now = Utc::now();
    due_at(&ctx, a["id"].as_str().unwrap(), now - Duration::hours(2));
    let runs = claim_due(&mut ctx.conn(), now).unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].actions.len(), 1);
    assert_eq!(runs[0].actions[0].state, nexora::automations::models::Power::Off);

    // Past the catch-up limit even "off" is dropped.
    let b = create(&app, &h, json!({
        "trigger": { "type": "once", "at": at.to_rfc3339() },
        "actions": [{ "target": { "kind": "component", "id": h.component }, "state": "off" }],
    }))
    .await;
    due_at(&ctx, b["id"].as_str().unwrap(), now - Duration::hours(13));
    assert!(claim_due(&mut ctx.conn(), now).unwrap().is_empty());
}

#[actix_web::test]
async fn the_timezone_is_unset_until_a_client_sets_it() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let who = As::Bearer(&h.user);
    let (_, s) = send(&app, "GET", "/automations/settings", who, None).await;
    assert_eq!((s["timezone"].clone(), s["timezone_set"].clone()), (json!("UTC"), json!(false)));
    // Changing something else (or a scan creating the row) doesn't count as choosing UTC.
    let (_, s) = send(&app, "PUT", "/automations/settings", who, Some(&json!({"away_after_minutes": 15}))).await;
    assert_eq!(s["timezone_set"], json!(false));
    let (_, s) = send(&app, "PUT", "/automations/settings", who, Some(&json!({"timezone": "Europe/Rome"}))).await;
    assert_eq!((s["timezone"].clone(), s["timezone_set"].clone()), (json!("Europe/Rome"), json!(true)));
}

#[actix_web::test]
async fn disabled_timers_do_not_run_and_reenabling_reschedules() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let a = create(&app, &h, json!({
        "trigger": { "type": "weekly", "time": "07:00", "days": [0] },
        "actions": porch_on(&h),
    }))
    .await;
    let id = a["id"].as_str().unwrap();
    let uri = format!("/automations/{id}/enabled");

    let (status, off) = send(&app, "PUT", &uri, As::Bearer(&h.user), Some(&json!({"enabled": false}))).await;
    assert_eq!(status, 200);
    assert_eq!(off["enabled"], json!(false));
    assert!(off["next_fire_at"].is_null());
    assert!(claim_due(&mut ctx.conn(), Utc::now() + Duration::days(8)).unwrap().is_empty());

    let (_, on) = send(&app, "PUT", &uri, As::Bearer(&h.user), Some(&json!({"enabled": true}))).await;
    assert_eq!(on["enabled"], json!(true));
    assert!(on["next_fire_at"].is_string());
}

#[actix_web::test]
async fn changing_the_timezone_moves_recurring_timers() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let a = create(&app, &h, json!({
        "trigger": { "type": "weekly", "time": "07:00", "days": [0, 1, 2, 3, 4, 5, 6] },
        "actions": porch_on(&h),
    }))
    .await;
    let id = a["id"].as_str().unwrap();
    let utc = next_fire(&ctx, &h.user, id).unwrap();
    let (status, s) = send(
        &app,
        "PUT",
        "/automations/settings",
        As::Bearer(&h.user),
        Some(&json!({"timezone": "Asia/Tokyo"})),
    )
    .await;
    assert_eq!(status, 200, "{s}");
    assert_eq!(s["timezone"], json!("Asia/Tokyo"));
    let tokyo = next_fire(&ctx, &h.user, id).unwrap();
    // 07:00 JST is 22:00 UTC: never the same instant as 07:00 UTC.
    assert_ne!(utc, tokyo);
    assert_eq!(tokyo.format("%H:%M").to_string(), "22:00");

    let (status, _) = send(
        &app,
        "PUT",
        "/automations/settings",
        As::Bearer(&h.user),
        Some(&json!({"timezone": "Mars/Olympus"})),
    )
    .await;
    assert_eq!(status, 400);
}

#[actix_web::test]
async fn rejects_references_it_cannot_resolve() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let who = As::Bearer(&h.user);
    let (status, _) = send(&app, "POST", "/automations", who, Some(&json!({
        "trigger": { "type": "arrive", "who": { "kind": "person", "person_id": "nobody" } },
        "actions": porch_on(&h),
    })))
    .await;
    assert_eq!(status, 400);
    let (status, _) = send(&app, "POST", "/automations", who, Some(&json!({
        "trigger": { "type": "arrive", "who": { "kind": "anyone" } },
        "actions": [{ "target": { "kind": "component", "id": "missing" }, "state": "on" }],
    })))
    .await;
    assert_eq!(status, 400);
    let (status, _) = send(&app, "POST", "/presence/people", who, Some(&json!({"name": "Tom", "mac": "not-a-mac"}))).await;
    assert_eq!(status, 400);
    let (status, _) = send(&app, "POST", "/presence/people", who, Some(&json!({"name": "Tom", "mac": "aa:bb:cc:dd:ee:01"}))).await;
    assert_eq!(status, 201);
    let (status, _) = send(&app, "POST", "/presence/people", who, Some(&json!({"name": "Tom 2", "mac": "AA-BB-CC-DD-EE-01"}))).await;
    assert_eq!(status, 400, "same phone, different spelling");
}

fn scan(h: &Home, macs: &[&str]) -> ScanReport {
    ScanReport {
        user_id: h.user.id.clone(),
        reporter_id: h.device.clone(),
        hosts: macs.iter().map(|m| (m.to_string(), "192.168.1.50".to_string())).collect(),
    }
}

const TOM: &str = "aa:bb:cc:dd:ee:01";
const ANA: &str = "aa:bb:cc:dd:ee:02";

#[actix_web::test]
async fn arrivals_fire_once_and_departures_wait_out_the_grace_period() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let who = As::Bearer(&h.user);
    let (_, tom) = send(&app, "POST", "/presence/people", who, Some(&json!({"name": "Tom", "mac": TOM}))).await;
    let tom_id = tom["id"].as_str().unwrap().to_string();
    send(&app, "POST", "/presence/people", who, Some(&json!({"name": "Ana", "mac": ANA}))).await;
    send(&app, "PUT", "/automations/settings", who, Some(&json!({"away_after_minutes": 10}))).await;

    let arrive_tom = create(&app, &h, json!({
        "trigger": { "type": "arrive", "who": { "kind": "person", "person_id": tom_id } },
        "actions": porch_on(&h),
    }))
    .await;
    let first_home = create(&app, &h, json!({
        "trigger": { "type": "arrive", "who": { "kind": "everyone" } },
        "actions": porch_on(&h),
    }))
    .await;
    let last_out = create(&app, &h, json!({
        "trigger": { "type": "leave", "who": { "kind": "everyone" } },
        "actions": [{ "target": { "kind": "component", "id": h.component }, "state": "off" }],
    }))
    .await;
    let ids = |runs: &[nexora::automations::engine::Run]| {
        let mut v: Vec<String> = runs.iter().map(|r| r.automation_id.clone()).collect();
        v.sort();
        v
    };
    let id = |a: &Value| a["id"].as_str().unwrap().to_string();

    let t0 = Utc::now();
    let mut conn = ctx.conn();

    // Tom's phone shows up: both "Tom arrives" and "first one home" fire.
    let runs = apply_scan(&mut conn, &scan(&h, &[TOM, "11:22:33:44:55:66"]), t0).unwrap();
    let mut want = vec![id(&arrive_tom), id(&first_home)];
    want.sort();
    assert_eq!(ids(&runs), want);

    // Seen again: nothing new.
    assert!(apply_scan(&mut conn, &scan(&h, &[TOM]), t0 + Duration::minutes(1)).unwrap().is_empty());

    // Ana arrives: not first home, not Tom.
    assert!(apply_scan(&mut conn, &scan(&h, &[TOM, ANA]), t0 + Duration::minutes(2)).unwrap().is_empty());

    // Both phones sleep their Wi-Fi; scans keep coming without them.
    for m in 3..=11 {
        let now = t0 + Duration::minutes(m);
        apply_scan(&mut conn, &scan(&h, &[]), now).unwrap();
        assert!(apply_departures(&mut conn, now).unwrap().is_empty(), "left too early at +{m}m");
    }
    // Tom (last seen +2m) and Ana (+2m) pass 10 minutes at +12m: the house
    // empties, so "last one out" fires once.
    let now = t0 + Duration::minutes(12);
    apply_scan(&mut conn, &scan(&h, &[]), now).unwrap();
    assert_eq!(ids(&apply_departures(&mut conn, now).unwrap()), vec![id(&last_out)]);
    assert!(apply_departures(&mut conn, now + Duration::minutes(1)).unwrap().is_empty());

    // Neighbors seen are offered for picking, flagged private or not.
    drop(conn);
    let (_, neighbors) = send(&app, "GET", "/presence/neighbors", who, None).await;
    assert!(neighbors.as_array().unwrap().iter().any(|n| n["mac"] == json!("11:22:33:44:55:66")));
}

#[actix_web::test]
async fn nobody_leaves_when_the_scanner_goes_quiet() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let who = As::Bearer(&h.user);
    send(&app, "POST", "/presence/people", who, Some(&json!({"name": "Tom", "mac": TOM}))).await;
    create(&app, &h, json!({
        "trigger": { "type": "leave", "who": { "kind": "anyone" } },
        "actions": porch_on(&h),
    }))
    .await;
    let t0 = Utc::now();
    let mut conn = ctx.conn();
    apply_scan(&mut conn, &scan(&h, &[TOM]), t0).unwrap();
    // The scanner (or the home internet) dies. An hour later Tom is still home.
    assert!(apply_departures(&mut conn, t0 + Duration::hours(1)).unwrap().is_empty());
    let people = adb::list_people(&mut conn, &h.user.id).unwrap();
    assert!(people[0].is_home);
}

#[actix_web::test]
async fn arrival_rules_respect_their_time_window() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let who = As::Bearer(&h.user);
    send(&app, "PUT", "/automations/settings", who, Some(&json!({"timezone": "UTC"}))).await;
    send(&app, "POST", "/presence/people", who, Some(&json!({"name": "Tom", "mac": TOM}))).await;
    // Porch light only after 18:00; living room any time.
    let porch = create(&app, &h, json!({
        "trigger": { "type": "arrive", "who": { "kind": "anyone" } },
        "condition": { "window": { "from": "18:00", "to": "00:00" } },
        "actions": porch_on(&h),
    }))
    .await;
    let living = create(&app, &h, json!({
        "trigger": { "type": "arrive", "who": { "kind": "anyone" } },
        "actions": porch_on(&h),
    }))
    .await;
    let midday: DateTime<Utc> = "2026-10-19T12:00:00Z".parse().unwrap();
    let evening: DateTime<Utc> = "2026-10-20T19:30:00Z".parse().unwrap();
    let mut conn = ctx.conn();
    let runs = apply_scan(&mut conn, &scan(&h, &[TOM]), midday).unwrap();
    assert_eq!(runs.iter().map(|r| r.automation_id.as_str()).collect::<Vec<_>>(), vec![living["id"].as_str().unwrap()]);

    // Mark Tom away and come home in the evening: both fire.
    let tom = &adb::list_people(&mut conn, &h.user.id).unwrap()[0];
    adb::flip_home(&mut conn, &tom.id, false, midday.naive_utc()).unwrap();
    let runs = apply_scan(&mut conn, &scan(&h, &[TOM]), evening).unwrap();
    assert_eq!(runs.len(), 2);
    assert!(runs.iter().any(|r| r.automation_id == porch["id"].as_str().unwrap()));
}

#[actix_web::test]
async fn picking_scanners_publishes_their_config() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let who = As::Bearer(&h.user);
    let (status, s) = send(&app, "PUT", "/automations/settings", who, Some(&json!({"scanner_device_ids": [h.device]}))).await;
    assert_eq!(status, 200);
    assert_eq!(s["scanner_device_ids"], json!([h.device]));
    let (status, _) = send(&app, "PUT", "/automations/settings", who, Some(&json!({"scanner_device_ids": ["someone-elses"]}))).await;
    assert_eq!(status, 400);
}

fn scan_at(h: &Home, hosts: &[(&str, &str)]) -> ScanReport {
    ScanReport {
        user_id: h.user.id.clone(),
        reporter_id: h.device.clone(),
        hosts: hosts.iter().map(|(m, ip)| (m.to_string(), ip.to_string())).collect(),
    }
}

#[actix_web::test]
async fn the_app_finds_its_phone_by_ip_and_follows_a_new_private_address() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let who = As::Bearer(&h.user);

    // Nothing at this IP yet.
    let (status, r) = send(&app, "POST", "/presence/locate", who, Some(&json!({"ip": "192.168.1.23"}))).await;
    assert_eq!(status, 200, "{r}");
    assert_eq!(r["mac"], Value::Null);
    // A public address isn't a phone on the home Wi-Fi.
    let (status, _) = send(&app, "POST", "/presence/locate", who, Some(&json!({"ip": "8.8.8.8"}))).await;
    assert_eq!(status, 400);

    // The watcher sees the phone at .23 (private MAC) and a laptop at .40.
    let private = "da:a1:19:00:00:23";
    apply_scan(&mut ctx.conn(), &scan_at(&h, &[(private, "192.168.1.23"), ("a4:83:e7:00:00:40", "192.168.1.40")]), Utc::now()).unwrap();
    let (_, r) = send(&app, "POST", "/presence/locate", who, Some(&json!({"ip": "192.168.1.23"}))).await;
    assert_eq!(r["mac"], json!(private));
    assert_eq!(r["private"], json!(true));

    let (_, tom) = send(&app, "POST", "/presence/people", who, Some(&json!({"name": "Tom", "mac": private}))).await;
    let tom = tom["id"].as_str().unwrap().to_string();
    let this_phone = format!("/presence/people/{tom}/this-phone");

    // Same address: nothing to do.
    let (_, r) = send(&app, "POST", &this_phone, who, Some(&json!({"ip": "192.168.1.23"}))).await;
    assert_eq!(r, json!({"mac": private, "changed": false, "found": true}));

    // The phone rotated its private MAC; the app reports from the same IP.
    // While the old address was seen moments ago, that's not a rotation yet.
    let rotated = "6e:00:00:00:00:23";
    adb::mark_seen(&mut ctx.conn(), &tom, Utc::now().naive_utc()).unwrap();
    apply_scan(&mut ctx.conn(), &scan_at(&h, &[(rotated, "192.168.1.23")]), Utc::now() + Duration::seconds(5)).unwrap();
    let (_, r) = send(&app, "POST", &this_phone, who, Some(&json!({"ip": "192.168.1.23"}))).await;
    assert_eq!(r["changed"], json!(false), "old address still answering");
    // Once the old address has been quiet a while, follow the new one.
    adb::mark_seen(&mut ctx.conn(), &tom, (Utc::now() - Duration::minutes(10)).naive_utc()).unwrap();
    let (_, r) = send(&app, "POST", &this_phone, who, Some(&json!({"ip": "192.168.1.23"}))).await;
    assert_eq!(r, json!({"mac": rotated, "changed": true, "found": true}));

    // On another Wi-Fi the app may get an IP that, at home, belongs to a TV
    // with a private MAC that has been on the network all along: not followed.
    let tv = "7a:00:00:00:00:99";
    apply_scan(&mut ctx.conn(), &scan_at(&h, &[(tv, "192.168.1.99")]), Utc::now() - Duration::hours(1)).unwrap();
    apply_scan(&mut ctx.conn(), &scan_at(&h, &[(tv, "192.168.1.99")]), Utc::now()).unwrap();
    adb::mark_seen(&mut ctx.conn(), &tom, (Utc::now() - Duration::minutes(10)).naive_utc()).unwrap();
    let (_, r) = send(&app, "POST", &this_phone, who, Some(&json!({"ip": "192.168.1.99"}))).await;
    assert_eq!(r["changed"], json!(false), "a long-known device isn't this phone");
    let people = adb::list_people(&mut ctx.conn(), &h.user.id).unwrap();
    assert_eq!(people[0].mac, rotated);

    // An IP that belongs to someone else's registered phone is left alone.
    send(&app, "POST", "/presence/people", who, Some(&json!({"name": "Laptop", "mac": "a4:83:e7:00:00:40"}))).await;
    let (_, r) = send(&app, "POST", &this_phone, who, Some(&json!({"ip": "192.168.1.40"}))).await;
    assert_eq!(r["changed"], json!(false));
    assert_eq!(adb::list_people(&mut ctx.conn(), &h.user.id).unwrap()[0].mac, rotated);

    // Not someone else's person.
    let bob = ctx.user("bob");
    let (status, _) = send(&app, "POST", &this_phone, As::Bearer(&bob), Some(&json!({"ip": "192.168.1.23"}))).await;
    assert_eq!(status, 404);
}

#[actix_web::test]
async fn settings_show_which_watchers_report() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let who = As::Bearer(&h.user);
    send(&app, "PUT", "/automations/settings", who, Some(&json!({"scanner_device_ids": [h.device]}))).await;
    let (_, s) = send(&app, "GET", "/automations/settings", who, None).await;
    assert_eq!(s["scanners"], json!([]), "picked but never reported");

    apply_scan(&mut ctx.conn(), &scan(&h, &[]), Utc::now()).unwrap();
    let (_, s) = send(&app, "GET", "/automations/settings", who, None).await;
    assert_eq!(s["scanners"][0]["device_id"], json!(h.device));
    assert!(s["scanners"][0]["last_scan_at"].is_string());

    // A report naming a device that isn't this user's is not recorded.
    let stray = ScanReport { user_id: h.user.id.clone(), reporter_id: "not-a-device".into(), hosts: vec![] };
    apply_scan(&mut ctx.conn(), &stray, Utc::now()).unwrap();
    let (_, s) = send(&app, "GET", "/automations/settings", who, None).await;
    assert_eq!(s["scanners"].as_array().unwrap().len(), 1);
}

// ── Running a saved command ──────────────────────────────────────────────────

/// Adds an AC beside the porch light and a "Morning" command for both.
async fn morning<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, h: &Home) -> (String, String) {
    let who = As::Bearer(&h.user);
    let (_, rooms) = send(app, "GET", "/templates", who, None).await;
    let room = rooms[0]["id"].as_str().unwrap().to_string();
    let (status, ac) = send(
        app,
        "POST",
        &format!("/templates/{room}/components"),
        who,
        Some(&json!({"component_type": "ac", "label": "AC", "topic_suffix": "ac", "cmd_suffix": "ac_cmd"})),
    )
    .await;
    assert_eq!(status, 201, "{ac}");
    let ac = ac["id"].as_str().unwrap().to_string();
    let actions = json!({ h.component.clone(): "on", ac.clone(): "on" });
    let (status, cmd) = send(
        app,
        "POST",
        "/commands",
        who,
        Some(&json!({"name": "Morning", "icon": "sun", "color": "#b197fc", "actions": actions})),
    )
    .await;
    assert_eq!(status, 201, "{cmd}");
    (cmd["id"].as_str().unwrap().to_string(), ac)
}

#[actix_web::test]
async fn an_automation_can_run_a_saved_command() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let (cmd, _) = morning(&app, &h).await;
    // What the AC last reported; the command keeps it and only turns it on.
    for (field, value) in [("temp", "19"), ("mode", "Heat"), ("fan", "Low")] {
        nexora::devices::db::upsert_device_state(&mut ctx.conn(), &h.user.id, &format!("{}/ac/{field}", h.device), value)
            .unwrap();
    }

    let a = create(&app, &h, json!({
        "trigger": { "type": "weekly", "time": "09:00", "days": [0, 1, 2, 3, 4] },
        "condition": { "presence": "someone_home" },
        "actions": [{ "target": { "kind": "command", "id": cmd }, "state": "on" }],
    }))
    .await;
    assert_eq!(a["actions"][0]["target"]["kind"], "command");

    let mut sent = nexora::automations::execute::plan_command(&mut ctx.conn(), &h.user.id, &cmd).unwrap().unwrap();
    sent.sort();
    let base = format!("home/{}/devices/{}", h.user.id, h.device);
    assert_eq!(sent, vec![
        (format!("{base}/ac/ac_cmd"), r#"{"power":"ON","temp":19,"mode":"Heat","fan":"Low","swing":"Off"}"#.to_string()),
        (format!("{base}/porch_cmd"), "ON".to_string()),
    ]);

    // A command deleted later runs nothing rather than failing.
    let (status, _) = send(&app, "DELETE", &format!("/commands/{cmd}"), As::Bearer(&h.user), None).await;
    assert!((200..300).contains(&status), "{status}");
    assert_eq!(nexora::automations::execute::plan_command(&mut ctx.conn(), &h.user.id, &cmd).unwrap(), None);
}

#[actix_web::test]
async fn a_command_must_exist_and_be_within_the_members_limits() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let (cmd, _) = morning(&app, &h).await;
    let (status, _) = send(&app, "POST", "/automations", As::Bearer(&h.user), Some(&json!({
        "trigger": { "type": "arrive", "who": { "kind": "anyone" } },
        "actions": [{ "target": { "kind": "command", "id": "missing" }, "state": "on" }],
    })))
    .await;
    assert_eq!(status, 400);

    // A member who may only look at the AC can't schedule a command that
    // switches it: the automation would run with the home's rights.
    let dana = ctx.user("dana");
    let (status, inv) = send(&app, "POST", "/home/invites", As::Bearer(&h.user), Some(&json!({
        "role": "member",
        "email": "dana@example.com",
        "access": [{ "kind": "device", "id": h.device, "level": "control" }],
    })))
    .await;
    assert_eq!(status, 201, "{inv}");
    let token = inv["token"].as_str().unwrap();
    assert_eq!(send(&app, "POST", &format!("/invites/{token}/accept"), As::Bearer(&dana), None).await.0, 200);
    let body = json!({
        "trigger": { "type": "arrive", "who": { "kind": "anyone" } },
        "actions": [{ "target": { "kind": "command", "id": cmd }, "state": "on" }],
    });
    assert_eq!(send(&app, "POST", "/automations", As::Bearer(&dana), Some(&body)).await.0, 201, "controls everything in it");
    let (status, _) = send(&app, "PUT", &format!("/home/members/{}", dana.id), As::Bearer(&h.user), Some(&json!({
        "access": [{ "kind": "device", "id": h.device, "level": "view" }],
    })))
    .await;
    assert_eq!(status, 200);
    assert_eq!(send(&app, "POST", "/automations", As::Bearer(&dana), Some(&body)).await.0, 403);
}

#[actix_web::test]
async fn sun_rules_need_a_shared_location_and_follow_it() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let h = home(&ctx, &app).await;
    let who = As::Bearer(&h.user);
    let at_sunset = json!({
        "trigger": { "type": "sun", "event": "sunset", "offset_min": 0, "days": [0, 1, 2, 3, 4, 5, 6] },
        "condition": { "presence": "someone_home" },
        "actions": porch_on(&h),
    });

    // No location yet: sun rules (and sun windows) are refused.
    let (status, _) = send(&app, "POST", "/automations", who, Some(&at_sunset)).await;
    assert_eq!(status, 400);
    let (status, _) = send(&app, "POST", "/automations", who, Some(&json!({
        "trigger": { "type": "arrive", "who": { "kind": "anyone" } },
        "condition": { "window": { "from": "dusk", "to": "dawn" } },
        "actions": porch_on(&h),
    }))).await;
    assert_eq!(status, 400);
    let (_, s) = send(&app, "GET", "/automations/settings", who, None).await;
    assert!(s["location"].is_null() && s["sun_today"].is_null(), "{s}");

    // Share it: stored rounded to ~10 km, with today's sun times.
    let (status, s) = send(&app, "PUT", "/automations/settings", who, Some(&json!({
        "timezone": "America/New_York", "location": { "lat": 38.90719, "lng": -77.03687 },
    }))).await;
    assert_eq!(status, 200, "{s}");
    assert_eq!(s["location"], json!({ "lat": 38.9, "lng": -77.0 }));
    for k in ["dawn", "sunrise", "sunset", "dusk"] {
        assert!(s["sun_today"][k].is_string(), "{s}");
    }
    let (status, _) = send(&app, "PUT", "/automations/settings", who, Some(&json!({ "location": { "lat": 91, "lng": 0 } }))).await;
    assert_eq!(status, 400);

    let a = create(&app, &h, at_sunset).await;
    let id = a["id"].as_str().unwrap();
    let next = next_fire(&ctx, &h.user, id).unwrap();
    assert!(next > Utc::now() && next <= Utc::now() + Duration::days(1) + Duration::minutes(5), "{next}");

    // Other settings changes leave the location alone.
    let (_, s) = send(&app, "PUT", "/automations/settings", who, Some(&json!({ "away_after_minutes": 15 }))).await;
    assert_eq!(s["location"], json!({ "lat": 38.9, "lng": -77.0 }));

    // Forgetting the location pauses sun timers until it's shared again.
    let (_, s) = send(&app, "PUT", "/automations/settings", who, Some(&json!({ "location": null }))).await;
    assert!(s["location"].is_null());
    assert_eq!(next_fire(&ctx, &h.user, id), None);
    send(&app, "PUT", "/automations/settings", who, Some(&json!({ "location": { "lat": 38.9, "lng": -77.0 } }))).await;
    assert!(next_fire(&ctx, &h.user, id).is_some());

    // An arrive rule with an "after dark" window can't be switched back on
    // while the location is gone: it could never match.
    let dark = create(&app, &h, json!({
        "trigger": { "type": "arrive", "who": { "kind": "anyone" } },
        "condition": { "window": { "from": "sunset", "to": "sunrise" } },
        "actions": porch_on(&h),
    }))
    .await;
    let dark_id = dark["id"].as_str().unwrap();
    let enabled = format!("/automations/{dark_id}/enabled");
    send(&app, "PUT", &enabled, who, Some(&json!({ "enabled": false }))).await;
    send(&app, "PUT", "/automations/settings", who, Some(&json!({ "location": null }))).await;
    let (status, _) = send(&app, "PUT", &enabled, who, Some(&json!({ "enabled": true }))).await;
    assert_eq!(status, 400);
}
