//! The accounts panel: app admins see every account with its home, and can
//! delete an account or a device in case of abuse; nobody else can tell it
//! exists.

mod common;

use common::*;
use serde_json::{Value, json};

async fn join<S: Svc<B>, B: actix_web::body::MessageBody>(ctx: &Ctx, app: &S, owner: &TestUser, who: &TestUser, role: &str) {
    let email = send(app, "GET", "/users/me", As::Bearer(who), None).await.1["email"].as_str().unwrap().to_string();
    let (status, inv) = send(app, "POST", "/home/invites", As::Bearer(owner), Some(&json!({"role": role, "email": email}))).await;
    assert_eq!(status, 201, "{inv}");
    let token = ctx.invite_token(&email).expect("invite emailed");
    let (status, body) = send(app, "POST", &format!("/invites/{token}/accept"), As::Bearer(who), None).await;
    assert_eq!(status, 200, "{body}");
}

async fn room<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, who: &TestUser, name: &str) -> String {
    let (s, r) = send(app, "POST", "/templates", As::Bearer(who), Some(&json!({"name": name}))).await;
    assert!(s == 200 || s == 201, "{r}");
    r["id"].as_str().unwrap().to_string()
}

async fn device<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, who: &TestUser, name: &str, room: &str) -> String {
    let (s, d) = send(app, "POST", "/devices", As::Bearer(who), Some(&json!({"name": name, "template_id": room}))).await;
    assert_eq!(s, 201, "{d}");
    d["id"].as_str().unwrap().to_string()
}

fn account<'a>(list: &'a Value, email: &str) -> &'a Value {
    list["accounts"].as_array().unwrap().iter().find(|a| a["email"] == email).unwrap()
}

#[actix_web::test]
async fn admins_see_every_account_and_its_home() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let (ann, bob, carl) = (ctx.user("ann"), ctx.user("bob"), ctx.user("carl"));
    let hall = room(&app, &ann, "Hall").await;
    let lamp = device(&app, &ann, "Lamp", &hall).await;
    device(&app, &ann, "Fan", &hall).await;
    join(&ctx, &app, &ann, &bob, "member").await;
    let m = nexora::devices::ingest::Incoming::parse(&format!("home/{}/devices/{lamp}/status", ann.id), b"online").unwrap();
    nexora::devices::ingest::write_batch(&mut ctx.conn(), &[m], &mut Default::default()).unwrap();
    let _ = carl;

    let admin = ctx.app_admin();
    let (s, l) = send(&app, "GET", "/admin/accounts", As::Bearer(&admin), None).await;
    assert_eq!(s, 200, "{l}");
    let a = account(&l, "ann@example.com");
    assert_eq!(a["role"], "owner");
    assert_eq!(a["members"], 1);
    assert_eq!(a["counts"], json!({"devices": 2, "online": 1, "rooms": 1, "automations": 0, "open_alerts": 0}));
    assert!(a["last_device_activity"].is_string());
    let b = account(&l, "bob@example.com");
    assert_eq!(b["role"], "member");
    assert_eq!(b["home_owner_email"], "ann@example.com");
    assert_eq!(b["counts"]["devices"], 2, "the home's");
    let c = account(&l, "carl@example.com");
    assert_eq!((c["role"].as_str(), c["counts"]["devices"].as_i64()), (Some("owner"), Some(0)));
    assert_eq!(account(&l, "factory@example.com")["app_admin"], true);
    assert_eq!(l["summary"]["accounts"], 4);
    assert_eq!(l["summary"]["new_last_7_days"], 4);
    assert_eq!(l["summary"]["homes_with_devices"], 1);
    assert_eq!(l["summary"]["shared_homes"], 1);
    assert_eq!(l["summary"]["devices"], 2);

    let (s, d) = send(&app, "GET", &format!("/admin/accounts/{}", ann.id), As::Bearer(&admin), None).await;
    assert_eq!(s, 200, "{d}");
    let people: Vec<(&str, &str)> = d["people"].as_array().unwrap().iter().map(|p| (p["email"].as_str().unwrap(), p["role"].as_str().unwrap())).collect();
    assert_eq!(people, [("ann@example.com", "owner"), ("bob@example.com", "member")]);
    let devices: Vec<(&str, &str, &str)> = d["devices"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| (d["name"].as_str().unwrap(), d["room"].as_str().unwrap(), d["status"].as_str().unwrap()))
        .collect();
    assert_eq!(devices, [("Lamp", "Hall", "online"), ("Fan", "Hall", "unknown")]);
    assert_eq!(d["deleting"], json!({"home": true, "members_moved": 1, "devices_wiped": 2, "allowed": true}));
    // A member's account: deleting it leaves the home alone.
    let (_, d) = send(&app, "GET", &format!("/admin/accounts/{}", bob.id), As::Bearer(&admin), None).await;
    assert_eq!(d["deleting"], json!({"home": false, "members_moved": 0, "devices_wiped": 0, "allowed": true}));
    assert_eq!(send(&app, "GET", "/admin/accounts/nobody", As::Bearer(&admin), None).await.0, 404);
}

#[actix_web::test]
async fn deleting_an_account_takes_its_home_and_sends_its_members_home() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let (ann, bob) = (ctx.user("ann"), ctx.user("bob"));
    let hall = room(&app, &ann, "Hall").await;
    device(&app, &ann, "Lamp", &hall).await;
    join(&ctx, &app, &ann, &bob, "admin").await;
    let admin = ctx.app_admin();

    let (s, r) = send(&app, "DELETE", &format!("/admin/accounts/{}", ann.id), As::Bearer(&admin), None).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!(r, json!({"ok": true, "homes_deleted": 1, "devices_wiped": 1}));
    assert_eq!(send(&app, "GET", "/users/me", As::Bearer(&ann), None).await.0, 401, "signed out for good");
    // Bob is back in his own (empty) home.
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&bob), None).await;
    assert_eq!(me["home"]["role"], "owner", "{me}");
    let (_, l) = send(&app, "GET", "/admin/accounts", As::Bearer(&admin), None).await;
    assert!(l["accounts"].as_array().unwrap().iter().all(|a| a["email"] != "ann@example.com"));
    assert_eq!(account(&l, "bob@example.com")["counts"]["devices"], 0);
    assert_eq!(send(&app, "DELETE", &format!("/admin/accounts/{}", ann.id), As::Bearer(&admin), None).await.0, 404);
}

#[actix_web::test]
async fn admins_cant_delete_themselves_or_another_admin() {
    let ctx = Ctx::new();
    // A second app admin, for this test binary only (after Ctx::new, whose
    // one-time setup sets the list).
    unsafe { std::env::set_var("NEXORA_APP_ADMINS", "factory@example.com,boss@example.com") };
    let app = app!(ctx);
    let admin = ctx.app_admin();
    let boss = ctx.user("boss");
    let (s, _) = send(&app, "DELETE", &format!("/admin/accounts/{}", admin.id), As::Bearer(&admin), None).await;
    assert_eq!(s, 400);
    let (s, b) = send(&app, "DELETE", &format!("/admin/accounts/{}", boss.id), As::Bearer(&admin), None).await;
    assert_eq!(s, 403, "{b}");
    let (_, d) = send(&app, "GET", &format!("/admin/accounts/{}", boss.id), As::Bearer(&admin), None).await;
    assert_eq!(d["deleting"]["allowed"], false);
    assert_eq!(send(&app, "GET", "/users/me", As::Bearer(&boss), None).await.0, 200);
}

#[actix_web::test]
async fn admins_delete_a_device_from_any_home() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let hall = room(&app, &ann, "Hall").await;
    let lamp = device(&app, &ann, "Lamp", &hall).await;
    device(&app, &ann, "Fan", &hall).await;
    let admin = ctx.app_admin();
    assert_eq!(send(&app, "DELETE", &format!("/admin/devices/{lamp}"), As::Bearer(&admin), None).await.0, 204);
    let (_, d) = send(&app, "GET", &format!("/admin/accounts/{}", ann.id), As::Bearer(&admin), None).await;
    let names: Vec<&str> = d["devices"].as_array().unwrap().iter().map(|d| d["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Fan"]);
    let (_, owner_view) = send(&app, "GET", "/devices", As::Bearer(&ann), None).await;
    assert!(!owner_view.to_string().contains(&lamp), "gone for the owner too");
    assert_eq!(send(&app, "DELETE", &format!("/admin/devices/{lamp}"), As::Bearer(&admin), None).await.0, 404);
}

#[actix_web::test]
async fn accounts_are_for_app_admins_only() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let (ann, bob) = (ctx.user("ann"), ctx.user("bob"));
    let hall = room(&app, &bob, "Hall").await;
    let lamp = device(&app, &bob, "Lamp", &hall).await;
    for (m, uri) in [
        ("GET", "/admin/accounts".to_string()),
        ("GET", format!("/admin/accounts/{}", bob.id)),
        ("DELETE", format!("/admin/accounts/{}", bob.id)),
        ("DELETE", format!("/admin/devices/{lamp}")),
    ] {
        assert_eq!(send(&app, m, &uri, As::Bearer(&ann), None).await.0, 404, "{m} {uri}");
        assert_eq!(send(&app, m, &uri, As::Anonymous, None).await.0, 404, "{m} {uri}");
    }
    assert_eq!(send(&app, "GET", "/users/me", As::Bearer(&bob), None).await.0, 200, "bob's still here");
}
