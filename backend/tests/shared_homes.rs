//! Shared homes: invites, roles, per-room / per-device limits, and the MQTT
//! ACL for members.

mod common;

use common::*;
use serde_json::{Value, json};

async fn invite<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    by: &TestUser,
    body: Value,
) -> (u16, Value) {
    send(app, "POST", "/home/invites", As::Bearer(by), Some(&body)).await
}

async fn email_of<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, who: &TestUser) -> String {
    send(app, "GET", "/users/me", As::Bearer(who), None).await.1["email"].as_str().unwrap().to_string()
}

/// Invites `who` into `owner`'s home with `role` (and limits) and accepts.
async fn join<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    owner: &TestUser,
    who: &TestUser,
    role: &str,
    access: Value,
) {
    let email = email_of(app, who).await;
    let (status, inv) = invite(app, owner, json!({"role": role, "access": access, "email": email})).await;
    assert_eq!(status, 201, "{inv}");
    let token = inv["token"].as_str().unwrap();
    let (status, body) = send(app, "POST", &format!("/invites/{token}/accept"), As::Bearer(who), None).await;
    assert_eq!(status, 200, "{body}");
}

async fn room<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, owner: &TestUser, name: &str) -> String {
    let (status, r) = send(app, "POST", "/templates", As::Bearer(owner), Some(&json!({"name": name}))).await;
    assert_eq!(status, 201);
    r["id"].as_str().unwrap().to_string()
}

async fn device<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    owner: &TestUser,
    room: &str,
    name: &str,
) -> String {
    let (status, d) =
        send(app, "POST", "/devices", As::Bearer(owner), Some(&json!({"name": name, "template_id": room}))).await;
    assert_eq!(status, 201);
    d["id"].as_str().unwrap().to_string()
}

async fn component<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    owner: &TestUser,
    room: &str,
    label: &str,
) -> String {
    let (status, c) = send(
        app,
        "POST",
        &format!("/templates/{room}/components"),
        As::Bearer(owner),
        Some(&json!({"component_type": "toggle", "label": label, "topic_suffix": label, "cmd_suffix": format!("{label}_cmd"), "config": "{\"pin\":4}"})),
    )
    .await;
    assert_eq!(status, 201, "{c}");
    c["id"].as_str().unwrap().to_string()
}

/// Asks the broker's ACL hook (acc: 1 read, 2 write, 4 subscribe).
async fn acl<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, user: &TestUser, topic: &str, acc: i32) -> bool {
    let (status, _) = send(
        app,
        "POST",
        "/mqtt/acl",
        As::Anonymous,
        Some(&json!({"username": user.id, "topic": topic, "acc": acc})),
    )
    .await;
    status == 200
}

fn ids(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|x| x["id"].as_str().unwrap().to_string()).collect()
}

// ── Invites ──────────────────────────────────────────────────────────────────

#[actix_web::test]
async fn an_invited_account_uses_the_home_it_joined() {
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let dana = ctx.user("dana");
    let kitchen = room(&app, &owner, "Kitchen").await;

    let (status, inv) = invite(&app, &owner, json!({"role": "member", "email": "dana@example.com"})).await;
    assert_eq!(status, 201);
    assert_eq!(inv["sent"], false);
    assert!(inv["url"].as_str().unwrap().contains("/invite?token="));
    let token = inv["token"].as_str().unwrap();

    // The link can be previewed signed out.
    let (status, preview) = send(&app, "GET", &format!("/invites/{token}"), As::Anonymous, None).await;
    assert_eq!(status, 200);
    assert_eq!(preview["home_name"], "olivia's Home");
    assert_eq!(preview["role"], "member");

    let (status, joined) = send(&app, "POST", &format!("/invites/{token}/accept"), As::Bearer(&dana), None).await;
    assert_eq!(status, 200);
    assert_eq!(joined["home_id"], owner.id);

    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&dana), None).await;
    assert_eq!(me["id"], dana.id, "still signs in as herself");
    assert_eq!(me["home"]["id"], owner.id);
    assert_eq!(me["home"]["role"], "member");
    assert_eq!(me["home"]["owner_name"], "olivia");
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&dana), None).await;
    assert_eq!(ids(&rooms), vec![kitchen]);

    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&owner), None).await;
    assert_eq!((me["home"]["role"].as_str(), me["home"]["shared"].as_bool()), (Some("owner"), Some(true)));

    // Single use.
    let (status, _) = send(&app, "POST", &format!("/invites/{token}/accept"), As::Bearer(&ctx.user("eve")), None).await;
    assert_eq!(status, 410);
    assert_eq!(send(&app, "GET", &format!("/invites/{token}"), As::Anonymous, None).await.0, 410);
}

#[actix_web::test]
async fn an_invite_for_an_email_only_works_for_that_account() {
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let (_, inv) = invite(&app, &owner, json!({"role": "guest", "email": "Dana@Example.com"})).await;
    let token = inv["token"].as_str().unwrap();
    let (_, preview) = send(&app, "GET", &format!("/invites/{token}"), As::Anonymous, None).await;
    assert_eq!(preview["email"], "dana@example.com");

    let eve = ctx.user("eve");
    assert_eq!(send(&app, "POST", &format!("/invites/{token}/accept"), As::Bearer(&eve), None).await.0, 403);
    let dana = ctx.user("dana");
    assert_eq!(send(&app, "POST", &format!("/invites/{token}/accept"), As::Bearer(&dana), None).await.0, 200);
}

#[actix_web::test]
async fn revoked_and_expired_invites_stop_working() {
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let (_, a) = invite(&app, &owner, json!({"role": "member", "email": "dana@example.com"})).await;
    let (_, b) = invite(&app, &owner, json!({"role": "member", "email": "eve@example.com"})).await;
    let (_, pending) = send(&app, "GET", "/home/invites", As::Bearer(&owner), None).await;
    assert_eq!(pending.as_array().unwrap().len(), 2);
    assert!(pending[0].get("token").is_none(), "tokens are only shown once");

    let id = a["id"].as_str().unwrap();
    assert_eq!(send(&app, "DELETE", &format!("/home/invites/{id}"), As::Bearer(&owner), None).await.0, 200);
    let accept = |t: &Value| format!("/invites/{}/accept", t["token"].as_str().unwrap());
    assert_eq!(send(&app, "POST", &accept(&a), As::Bearer(&ctx.user("dana")), None).await.0, 410);

    diesel::sql_query("UPDATE home_invites SET expires_at = datetime('now', '-1 minute')")
        .execute(&mut ctx.conn())
        .unwrap();
    assert_eq!(send(&app, "POST", &accept(&b), As::Bearer(&ctx.user("eve")), None).await.0, 410);
}

#[actix_web::test]
async fn an_account_with_its_own_home_or_a_home_cannot_join_another() {
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let other = ctx.user("oscar");
    room(&app, &other, "Oscar's room").await;
    let (_, inv) = invite(&app, &owner, json!({"role": "member", "email": "oscar@example.com"})).await;
    let token = inv["token"].as_str().unwrap();
    let (status, body) = send(&app, "POST", &format!("/invites/{token}/accept"), As::Bearer(&other), None).await;
    assert_eq!((status, body["error"].as_str()), (409, Some("has_own_home")));
    // The owner can't be invited to their own home.
    let (status, body) = invite(&app, &owner, json!({"role": "member", "email": "olivia@example.com"})).await;
    assert_eq!((status, body["error"].as_str()), (409, Some("already_in_home")));

    // Already in a home: leave it first.
    let dana = ctx.user("dana");
    join(&app, &other, &dana, "guest", json!([])).await;
    let (_, inv) = invite(&app, &owner, json!({"role": "member", "email": "dana@example.com"})).await;
    let token = inv["token"].as_str().unwrap();
    let (status, body) = send(&app, "POST", &format!("/invites/{token}/accept"), As::Bearer(&dana), None).await;
    assert_eq!((status, body["error"].as_str()), (409, Some("already_member")));
}

// ── Roles ────────────────────────────────────────────────────────────────────

#[actix_web::test]
async fn roles_decide_who_can_change_what() {
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let (admin, member, guest) = (ctx.user("ada"), ctx.user("max"), ctx.user("gus"));
    join(&app, &owner, &admin, "admin", json!([])).await;
    join(&app, &owner, &member, "member", json!([])).await;
    join(&app, &owner, &guest, "guest", json!([])).await;
    let kitchen = room(&app, &owner, "Kitchen").await;

    let new_room = json!({"name": "Attic"});
    assert_eq!(send(&app, "POST", "/templates", As::Bearer(&admin), Some(&new_room)).await.0, 201);
    assert_eq!(send(&app, "POST", "/templates", As::Bearer(&member), Some(&new_room)).await.0, 403);
    assert_eq!(send(&app, "POST", "/templates", As::Bearer(&guest), Some(&new_room)).await.0, 403);
    let rename = json!({"name": "Galley"});
    assert_eq!(send(&app, "PUT", &format!("/templates/{kitchen}"), As::Bearer(&member), Some(&rename)).await.0, 403);
    let new_device = json!({"name": "ESP", "template_id": kitchen});
    assert_eq!(send(&app, "POST", "/devices", As::Bearer(&member), Some(&new_device)).await.0, 403);

    let cmd = json!({"name": "Movie", "icon": "film", "color": "#fff", "actions": []});
    assert_eq!(send(&app, "POST", "/commands", As::Bearer(&member), Some(&cmd)).await.0, 201);
    assert_eq!(send(&app, "POST", "/commands", As::Bearer(&guest), Some(&cmd)).await.0, 403);

    // Commands and rooms are shared: everyone sees the same home.
    let (_, cmds) = send(&app, "GET", "/commands", As::Bearer(&guest), None).await;
    assert_eq!(cmds.as_array().unwrap().len(), 1);

    // Only the owner hands out admin.
    assert_eq!(invite(&app, &admin, json!({"role": "admin", "email": "new1@example.com"})).await.0, 403);
    assert_eq!(invite(&app, &admin, json!({"role": "member", "email": "new2@example.com"})).await.0, 201);
    assert_eq!(invite(&app, &member, json!({"role": "guest", "email": "new3@example.com"})).await.0, 403);
    let promote = json!({"role": "admin"});
    assert_eq!(send(&app, "PUT", &format!("/home/members/{}", guest.id), As::Bearer(&admin), Some(&promote)).await.0, 403);
    assert_eq!(send(&app, "PUT", &format!("/home/members/{}", guest.id), As::Bearer(&owner), Some(&promote)).await.0, 200);
    // Admins can't demote or remove another admin.
    let demote = json!({"role": "guest"});
    assert_eq!(send(&app, "PUT", &format!("/home/members/{}", guest.id), As::Bearer(&admin), Some(&demote)).await.0, 403);
    assert_eq!(send(&app, "DELETE", &format!("/home/members/{}", guest.id), As::Bearer(&admin), None).await.0, 403);
    assert_eq!(send(&app, "DELETE", &format!("/home/members/{}", owner.id), As::Bearer(&admin), None).await.0, 403);
}

#[actix_web::test]
async fn removing_or_leaving_takes_the_home_away() {
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let (dana, max) = (ctx.user("dana"), ctx.user("max"));
    join(&app, &owner, &dana, "member", json!([])).await;
    join(&app, &owner, &max, "member", json!([])).await;
    room(&app, &owner, "Kitchen").await;

    let (_, people) = send(&app, "GET", "/home/members", As::Bearer(&dana), None).await;
    assert_eq!(people["members"].as_array().unwrap().len(), 3, "owner + two members");
    assert_eq!(people["members"][0]["role"], "owner");

    assert_eq!(send(&app, "DELETE", &format!("/home/members/{}", dana.id), As::Bearer(&owner), None).await.0, 200);
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&dana), None).await;
    assert_eq!(me["home"]["id"], dana.id, "back to her own (empty) home");
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&dana), None).await;
    assert!(rooms.as_array().unwrap().is_empty());
    assert!(!acl(&app, &dana, &format!("home/{}/devices/x/led_cmd", owner.id), 2).await);

    assert_eq!(send(&app, "DELETE", "/home/members/me", As::Bearer(&max), None).await.0, 200);
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&max), None).await;
    assert_eq!(me["home"]["id"], max.id);
}

// ── Limits ───────────────────────────────────────────────────────────────────

#[actix_web::test]
async fn hidden_rooms_and_devices_disappear_for_that_member() {
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let kid = ctx.user("kid");
    let (living, study) = (room(&app, &owner, "Living").await, room(&app, &owner, "Study").await);
    let lamp = device(&app, &owner, &living, "Lamp ESP").await;
    let heater = device(&app, &owner, &living, "Heater ESP").await;
    let pc = device(&app, &owner, &study, "Study ESP").await;
    join(
        &app,
        &owner,
        &kid,
        "guest",
        json!([
            {"kind": "room", "id": study, "level": "none"},
            {"kind": "device", "id": heater, "level": "none"},
            {"kind": "device", "id": lamp, "level": "view"},
        ]),
    )
    .await;

    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&kid), None).await;
    assert_eq!(me["home"]["restricted"], true);
    assert_eq!(me["home"]["access"].as_array().unwrap().len(), 3, "their own limits");
    assert_eq!(me["home"]["lan_keys"], Value::Null, "guests get no LAN keys");
    assert!(!me.to_string().contains(&owner.mqtt_secret));
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&kid), None).await;
    assert_eq!(ids(&rooms), vec![living.clone()]);
    assert_eq!(send(&app, "GET", &format!("/templates/{study}"), As::Bearer(&kid), None).await.0, 404);
    let (_, devices) = send(&app, "GET", "/devices", As::Bearer(&kid), None).await;
    assert_eq!(ids(&devices), vec![lamp.clone()]);
    assert_eq!(send(&app, "GET", &format!("/devices/{pc}"), As::Bearer(&kid), None).await.0, 404);

    let (_, snap) = send(&app, "GET", "/sync/snapshot", As::Bearer(&kid), None).await;
    assert_eq!(ids(&snap["templates"]), vec![living.clone()]);
    assert_eq!(ids(&snap["devices"]), vec![lamp.clone()]);

    // The owner sees everything.
    let (_, devices) = send(&app, "GET", "/devices", As::Bearer(&owner), None).await;
    assert_eq!(devices.as_array().unwrap().len(), 3);

    // The owner can open a device back up inside a hidden room.
    let body = json!({"access": [
        {"kind": "room", "id": study, "level": "none"},
        {"kind": "device", "id": pc, "level": "control"},
    ]});
    assert_eq!(send(&app, "PUT", &format!("/home/members/{}", kid.id), As::Bearer(&owner), Some(&body)).await.0, 200);
    let (_, devices) = send(&app, "GET", "/devices", As::Bearer(&kid), None).await;
    assert!(ids(&devices).contains(&pc));
}

#[actix_web::test]
async fn members_and_guests_cannot_change_rooms_through_sync_either() {
    // The apps write locally and push through /sync/push, so that route has to
    // hold the same line as POST /templates: a member's token replaying an
    // admin's push gets nowhere.
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let (admin, member, guest) = (ctx.user("ada"), ctx.user("max"), ctx.user("gus"));
    join(&app, &owner, &admin, "admin", json!([])).await;
    join(&app, &owner, &member, "member", json!([])).await;
    join(&app, &owner, &guest, "guest", json!([])).await;
    let kitchen = room(&app, &owner, "Kitchen").await;
    let lamp = device(&app, &owner, &kitchen, "Lamp ESP").await;
    let switch = component(&app, &owner, &kitchen, "switch").await;

    let new_room = || json!({"templates": [{"id": "00000000-0000-4000-8000-000000000001", "name": "Attic", "position": 9}]});
    let pushes = [
        new_room(),
        json!({"templates": [{"id": kitchen, "name": "Galley", "position": 0}]}),
        json!({"components": [{"id": switch, "template_id": kitchen, "component_type": "toggle", "label": "x", "topic_suffix": "x", "cmd_suffix": "x_cmd", "config": "{}", "grid_x": 0, "grid_y": 0, "grid_w": 1, "grid_h": 1}]}),
        json!({"devices": [{"id": lamp, "name": "Mine now", "template_id": null}]}),
        json!({"deletes": [{"kind": "templates", "id": kitchen}]}),
        json!({"deletes": [{"kind": "devices", "id": lamp}]}),
        json!({"deletes": [{"kind": "components", "id": switch}]}),
    ];
    for who in [&member, &guest] {
        for body in &pushes {
            let (status, resp) = send(&app, "POST", "/sync/push", As::Bearer(who), Some(body)).await;
            assert_eq!(status, 403, "{body} -> {resp}");
        }
    }
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&owner), None).await;
    assert_eq!(ids(&rooms), vec![kitchen.clone()], "nothing was created or deleted");
    assert_eq!(rooms[0]["name"], "Kitchen");
    let (_, dev) = send(&app, "GET", &format!("/devices/{lamp}"), As::Bearer(&owner), None).await;
    assert_eq!(dev["device"]["name"], "Lamp ESP");
    assert_eq!(dev["components"][0]["label"], "switch");

    // The same push from an admin goes through.
    assert_eq!(send(&app, "POST", "/sync/push", As::Bearer(&admin), Some(&new_room())).await.0, 200);
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&owner), None).await;
    assert_eq!(rooms.as_array().unwrap().len(), 2);
}

#[actix_web::test]
async fn a_members_sync_catches_up_when_their_access_changes() {
    // Nothing in the home changes when the owner opens or closes a room for
    // someone, so their app's "what changed since" pull has to resend it.
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let kid = ctx.user("kid");
    let (living, study) = (room(&app, &owner, "Living").await, room(&app, &owner, "Study").await);
    let lamp = device(&app, &owner, &living, "Lamp ESP").await;
    let pc = device(&app, &owner, &study, "Study ESP").await;
    join(&app, &owner, &kid, "member", json!([{"kind": "room", "id": study, "level": "none"}])).await;

    let (_, snap) = send(&app, "GET", "/sync/snapshot", As::Bearer(&kid), None).await;
    assert_eq!(ids(&snap["templates"]), vec![living.clone()]);
    let since = snap["server_time"].as_str().unwrap().to_string();
    let changes = |since: &str| format!("/sync/changes?since={}", since.replace('+', "%2B"));

    // Swap them: the study opens up, the living room closes.
    let body = json!({"access": [{"kind": "room", "id": living, "level": "none"}]});
    assert_eq!(send(&app, "PUT", &format!("/home/members/{}", kid.id), As::Bearer(&owner), Some(&body)).await.0, 200);
    let (status, diff) = send(&app, "GET", &changes(&since), As::Bearer(&kid), None).await;
    assert_eq!(status, 200, "{diff}");
    assert_eq!(ids(&diff["templates"]), vec![study.clone()], "the room that came into sight");
    assert_eq!(ids(&diff["devices"]), vec![pc.clone()]);
    let gone: Vec<(String, String)> = diff["tombstones"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| (t["kind"].as_str().unwrap().to_string(), t["entity_id"].as_str().unwrap().to_string()))
        .collect();
    assert!(gone.contains(&("templates".into(), living.clone())), "{gone:?}");
    assert!(gone.contains(&("devices".into(), lamp.clone())), "{gone:?}");
    assert!(!gone.iter().any(|(_, id)| id == &study || id == &pc), "{gone:?}");

    // The owner's own pulls are untouched.
    let (_, own) = send(&app, "GET", &changes(&since), As::Bearer(&owner), None).await;
    assert!(own["tombstones"].as_array().unwrap().is_empty(), "{own}");
}

#[actix_web::test]
async fn members_only_change_their_own_phone() {
    // Someone else's phone is what "when Olivia gets home" automations run on,
    // with the home's rights.
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let (max, ada) = (ctx.user("max"), ctx.user("ada"));
    join(&app, &owner, &max, "member", json!([])).await;
    join(&app, &owner, &ada, "admin", json!([])).await;
    let person = |name: &str, mac: &str, member: Option<&str>| json!({"name": name, "mac": mac, "member_user_id": member});
    let (status, olivia) =
        send(&app, "POST", "/presence/people", As::Bearer(&owner), Some(&person("Olivia", "aa:bb:cc:00:00:01", Some(&owner.id)))).await;
    assert_eq!(status, 201, "{olivia}");
    let olivia = olivia["id"].as_str().unwrap().to_string();

    let hijack = person("Olivia", "aa:bb:cc:00:00:99", Some(&owner.id));
    assert_eq!(send(&app, "PUT", &format!("/presence/people/{olivia}"), As::Bearer(&max), Some(&hijack)).await.0, 403);
    assert_eq!(send(&app, "DELETE", &format!("/presence/people/{olivia}"), As::Bearer(&max), None).await.0, 403);
    let ip = json!({"ip": "192.168.1.50"});
    assert_eq!(send(&app, "POST", &format!("/presence/people/{olivia}/this-phone"), As::Bearer(&max), Some(&ip)).await.0, 403);
    let as_olivia = person("Not me", "aa:bb:cc:00:00:02", Some(&owner.id));
    assert_eq!(send(&app, "POST", "/presence/people", As::Bearer(&max), Some(&as_olivia)).await.0, 403);
    let unlinked = person("Nobody", "aa:bb:cc:00:00:03", None);
    assert_eq!(send(&app, "POST", "/presence/people", As::Bearer(&max), Some(&unlinked)).await.0, 403);

    // Their own phone is theirs to manage.
    let (status, mine) =
        send(&app, "POST", "/presence/people", As::Bearer(&max), Some(&person("Max", "aa:bb:cc:00:00:04", Some(&max.id)))).await;
    assert_eq!(status, 201, "{mine}");
    let mine = mine["id"].as_str().unwrap().to_string();
    let moved = person("Max", "aa:bb:cc:00:00:05", Some(&max.id));
    assert_eq!(send(&app, "PUT", &format!("/presence/people/{mine}"), As::Bearer(&max), Some(&moved)).await.0, 204);
    let given_away = person("Max", "aa:bb:cc:00:00:05", Some(&owner.id));
    assert_eq!(send(&app, "PUT", &format!("/presence/people/{mine}"), As::Bearer(&max), Some(&given_away)).await.0, 403);
    assert_eq!(send(&app, "DELETE", &format!("/presence/people/{mine}"), As::Bearer(&max), None).await.0, 204);
    // Admins manage everyone's.
    assert_eq!(send(&app, "PUT", &format!("/presence/people/{olivia}"), As::Bearer(&ada), Some(&hijack)).await.0, 204);
}

#[actix_web::test]
async fn commands_cannot_reach_past_a_members_limits() {
    // Anyone in the home can run a command, so a member mustn't aim one at a
    // device they can only look at.
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let kid = ctx.user("kid");
    let (living, garage) = (room(&app, &owner, "Living").await, room(&app, &owner, "Garage").await);
    device(&app, &owner, &living, "Lamp ESP").await;
    device(&app, &owner, &garage, "Heater ESP").await;
    let (light, heat) = (component(&app, &owner, &living, "light").await, component(&app, &owner, &garage, "heat").await);
    join(&app, &owner, &kid, "member", json!([{"kind": "room", "id": garage, "level": "view"}])).await;

    let cmd = |actions: Value| json!({"name": "Night", "icon": "moon", "color": "#fff", "actions": actions});
    assert_eq!(send(&app, "POST", "/commands", As::Bearer(&kid), Some(&cmd(json!({ light.clone(): "off" })))).await.0, 201);
    assert_eq!(send(&app, "POST", "/commands", As::Bearer(&kid), Some(&cmd(json!({ heat.clone(): "on" })))).await.0, 403);

    let (_, owners) = send(&app, "POST", "/commands", As::Bearer(&owner), Some(&cmd(json!({ heat.clone(): "off" })))).await;
    let id = owners["id"].as_str().unwrap().to_string();
    let retarget = cmd(json!({ light.clone(): "on" }));
    assert_eq!(send(&app, "PUT", &format!("/commands/{id}"), As::Bearer(&kid), Some(&retarget)).await.0, 403, "it switches the heater");
    assert_eq!(send(&app, "DELETE", &format!("/commands/{id}"), As::Bearer(&kid), None).await.0, 403);

    // Same through sync.
    let push = json!({"commands": [{"id": id, "name": "Night", "icon": "moon", "color": "#fff", "actions": format!("{{\"{heat}\":\"on\"}}"), "show_on_home": true}]});
    assert_eq!(send(&app, "POST", "/sync/push", As::Bearer(&kid), Some(&push)).await.0, 403);
    let push = json!({"deletes": [{"kind": "commands", "id": id}]});
    assert_eq!(send(&app, "POST", "/sync/push", As::Bearer(&kid), Some(&push)).await.0, 403);
    let (_, list) = send(&app, "GET", "/commands", As::Bearer(&owner), None).await;
    assert!(list.as_array().unwrap().iter().any(|c| c["id"] == id && c["actions"][&heat] == "off"), "{list}");
}

#[actix_web::test]
async fn a_device_moving_out_of_a_members_sight_leaves_their_app() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let kid = ctx.user("kid");
    let (living, study) = (room(&app, &owner, "Living").await, room(&app, &owner, "Study").await);
    let lamp = device(&app, &owner, &living, "Lamp ESP").await;
    join(&app, &owner, &kid, "member", json!([{"kind": "room", "id": study, "level": "none"}])).await;
    // Joined a while ago: only the move can explain a resend.
    diesel::sql_query("UPDATE home_members SET updated_at = datetime(updated_at, '-1 hour')")
        .execute(&mut ctx.conn())
        .unwrap();
    let (_, snap) = send(&app, "GET", "/sync/snapshot", As::Bearer(&kid), None).await;
    assert_eq!(ids(&snap["devices"]), vec![lamp.clone()]);
    let since = snap["server_time"].as_str().unwrap().replace('+', "%2B");

    let moved = json!({"name": "Lamp ESP", "template_id": study});
    assert_eq!(send(&app, "PUT", &format!("/devices/{lamp}"), As::Bearer(&owner), Some(&moved)).await.0, 204);
    let (_, diff) = send(&app, "GET", &format!("/sync/changes?since={since}"), As::Bearer(&kid), None).await;
    assert!(ids(&diff["devices"]).is_empty(), "{diff}");
    assert!(
        diff["tombstones"].as_array().unwrap().iter().any(|t| t["kind"] == "devices" && t["entity_id"] == lamp),
        "{diff}"
    );
}

#[actix_web::test]
async fn deletes_reach_a_member_with_limits() {
    // Their pulls are a resend of what they can see, not a diff: what the
    // owner deleted must still come along as tombstones.
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let kid = ctx.user("kid");
    let (living, kitchen, study) =
        (room(&app, &owner, "Living").await, room(&app, &owner, "Kitchen").await, room(&app, &owner, "Study").await);
    let lamp = device(&app, &owner, &living, "Lamp ESP").await;
    let light = component(&app, &owner, &living, "light").await;
    let cmd = json!({"name": "Night", "icon": "moon", "color": "#fff", "actions": { light.clone(): "off" }});
    let (_, night) = send(&app, "POST", "/commands", As::Bearer(&owner), Some(&cmd)).await;
    let night = night["id"].as_str().unwrap().to_string();
    join(&app, &owner, &kid, "member", json!([{"kind": "room", "id": study, "level": "none"}])).await;
    let (_, snap) = send(&app, "GET", "/sync/snapshot", As::Bearer(&kid), None).await;
    let since = snap["server_time"].as_str().unwrap().replace('+', "%2B");

    for path in [format!("/commands/{night}"), format!("/devices/{lamp}"), format!("/templates/{kitchen}")] {
        let status = send(&app, "DELETE", &path, As::Bearer(&owner), None).await.0;
        assert!((200..300).contains(&status), "{path}: {status}");
    }
    let (_, diff) = send(&app, "GET", &format!("/sync/changes?since={since}"), As::Bearer(&kid), None).await;
    let gone = |kind: &str, id: &str| {
        diff["tombstones"].as_array().unwrap().iter().any(|t| t["kind"] == kind && t["entity_id"] == id)
    };
    assert!(gone("commands", &night), "{diff}");
    assert!(gone("devices", &lamp), "{diff}");
    assert!(gone("templates", &kitchen), "{diff}");
}

#[actix_web::test]
async fn guests_see_first_names_only() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let (max, gus) = (ctx.user("max"), ctx.user("gus"));
    send(&app, "PUT", "/users/me", As::Bearer(&owner), Some(&json!({"name": "Olivia Stone"}))).await;
    join(&app, &owner, &max, "member", json!([])).await;
    join(&app, &owner, &gus, "guest", json!([])).await;

    let (_, people) = send(&app, "GET", "/home/members", As::Bearer(&gus), None).await;
    let people = people["members"].as_array().unwrap().clone();
    let of = |id: &str| people.iter().find(|p| p["user_id"] == id).unwrap().clone();
    assert_eq!(of(&owner.id)["email"], "", "{people:?}");
    assert_eq!(of(&max.id)["email"], "");
    assert!(!of(&owner.id)["name"].as_str().unwrap().contains(' '), "first name only: {people:?}");
    assert_eq!(of(&gus.id)["email"], "gus@example.com", "their own");
    // Members still see everyone.
    let (_, people) = send(&app, "GET", "/home/members", As::Bearer(&max), None).await;
    assert!(people["members"].as_array().unwrap().iter().all(|p| p["email"] != ""), "{people}");
}

#[actix_web::test]
async fn components_follow_the_device_they_run_on() {
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let kid = ctx.user("kid");
    let living = room(&app, &owner, "Living").await;
    let esp = device(&app, &owner, &living, "Living ESP").await;
    component(&app, &owner, &living, "lamp").await;
    join(&app, &owner, &kid, "guest", json!([{"kind": "device", "id": esp, "level": "none"}])).await;
    let (status, r) = send(&app, "GET", &format!("/templates/{living}"), As::Bearer(&kid), None).await;
    assert_eq!(status, 200, "the room itself is visible");
    assert!(r["components"].as_array().unwrap().is_empty(), "but not the hidden device's tiles");
}

#[actix_web::test]
async fn the_broker_applies_the_same_limits() {
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let (kid, admin, stranger) = (ctx.user("kid"), ctx.user("ada"), ctx.user("eve"));
    let living = room(&app, &owner, "Living").await;
    let (lamp, heater, tv) = (
        device(&app, &owner, &living, "Lamp").await,
        device(&app, &owner, &living, "Heater").await,
        device(&app, &owner, &living, "TV").await,
    );
    join(
        &app,
        &owner,
        &kid,
        "guest",
        json!([{"kind": "device", "id": heater, "level": "none"}, {"kind": "device", "id": tv, "level": "view"}]),
    )
    .await;
    join(&app, &owner, &admin, "admin", json!([])).await;
    let t = |d: &str, rest: &str| format!("home/{}/devices/{d}/{rest}", owner.id);

    // Owner (and the devices, which log in as the owner): everything.
    assert!(acl(&app, &owner, &t(&heater, "ota/cmd"), 2).await);
    // Members subscribe to the home; delivery is checked per message.
    assert!(acl(&app, &kid, &format!("home/{}/#", owner.id), 4).await);
    assert!(acl(&app, &kid, &t(&lamp, "led"), 1).await);
    assert!(!acl(&app, &kid, &t(&heater, "led"), 1).await, "hidden device's state");
    assert!(acl(&app, &kid, &t(&tv, "power"), 1).await, "view-only is readable");
    // Commands only to devices they control.
    assert!(acl(&app, &kid, &t(&lamp, "led_cmd"), 2).await);
    assert!(acl(&app, &kid, &t(&lamp, "ac/ac_cmd"), 2).await);
    assert!(!acl(&app, &kid, &t(&tv, "power_cmd"), 2).await, "view-only");
    assert!(!acl(&app, &kid, &t(&heater, "led_cmd"), 2).await, "hidden");
    assert!(acl(&app, &kid, &t(&tv, "ping"), 2).await, "liveness ping to a visible device");
    assert!(!acl(&app, &kid, &t(&heater, "ping"), 2).await);
    // Nothing that isn't a command: no faking states, OTA, wipes or restarts.
    for rest in ["led", "ota/cmd", "nvs_clear", "restart"] {
        assert!(!acl(&app, &kid, &t(&lamp, rest), 2).await, "{rest}");
    }
    // Update manifests link to an image with the home's device login in it,
    // and build output is the owner's: neither reaches members.
    assert!(!acl(&app, &kid, &t(&lamp, "ota/cmd"), 1).await, "OTA manifest");
    assert!(!acl(&app, &kid, &format!("home/{}/builds/b1", owner.id), 1).await, "build output");
    assert!(acl(&app, &kid, &t(&lamp, "ota/state"), 1).await, "update progress is fine");
    assert_eq!(send(&app, "GET", &format!("/devices/{lamp}/ota"), As::Bearer(&kid), None).await.0, 403);
    assert_eq!(send(&app, "GET", &format!("/devices/{lamp}/ota"), As::Bearer(&admin), None).await.0, 200);
    assert!(acl(&app, &kid, &format!("home/{}/app/probe", owner.id), 2).await);
    assert!(!acl(&app, &kid, &format!("home/{}/sync", owner.id), 2).await);
    // Admins: every device and build, but no more than the apps need, and
    // never the update manifests: whatever they saw or sent while admin must
    // not outlast their role.
    assert!(acl(&app, &admin, &t(&heater, "led"), 1).await);
    assert!(acl(&app, &admin, &t(&heater, "led_cmd"), 2).await);
    assert!(acl(&app, &admin, &t(&heater, "ping"), 2).await);
    assert!(acl(&app, &admin, &format!("home/{}/builds/b1", owner.id), 1).await, "build progress");
    assert!(!acl(&app, &admin, &t(&lamp, "ota/cmd"), 1).await, "OTA manifest");
    for rest in ["led", "ota/cmd", "nvs_clear", "restart"] {
        assert!(!acl(&app, &admin, &t(&lamp, rest), 2).await, "{rest}");
    }
    // Strangers: nothing.
    assert!(!acl(&app, &stranger, &t(&lamp, "led"), 1).await);
    assert!(!acl(&app, &stranger, &format!("home/{}/#", owner.id), 4).await);
}

#[actix_web::test]
async fn automations_cannot_reach_past_a_members_limits() {
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let max = ctx.user("max");
    let living = room(&app, &owner, "Living").await;
    let study = room(&app, &owner, "Study").await;
    device(&app, &owner, &living, "Living ESP").await;
    device(&app, &owner, &study, "Study ESP").await;
    let lamp = component(&app, &owner, &living, "lamp").await;
    let heater = component(&app, &owner, &study, "heater").await;
    join(&app, &owner, &max, "member", json!([{"kind": "room", "id": study, "level": "view"}])).await;

    let auto = |target: &str| {
        json!({
            "name": "Morning",
            "enabled": true,
            "trigger": {"type": "weekly", "time": "07:00", "days": [1, 2, 3, 4, 5]},
            "actions": [{"target": {"kind": "component", "id": target}, "state": "on"}],
        })
    };
    let (status, mine) = send(&app, "POST", "/automations", As::Bearer(&max), Some(&auto(&lamp))).await;
    assert_eq!(status, 201, "{mine}");
    assert_eq!(send(&app, "POST", "/automations", As::Bearer(&max), Some(&auto(&heater))).await.0, 403);

    // One the owner made for the study: max can see it but not run, pause,
    // change or delete it.
    let (_, theirs) = send(&app, "POST", "/automations", As::Bearer(&owner), Some(&auto(&heater))).await;
    let id = theirs["id"].as_str().unwrap();
    let (_, list) = send(&app, "GET", "/automations", As::Bearer(&max), None).await;
    assert_eq!(list.as_array().unwrap().len(), 2);
    assert_eq!(send(&app, "POST", &format!("/automations/{id}/run"), As::Bearer(&max), None).await.0, 403);
    assert_eq!(send(&app, "DELETE", &format!("/automations/{id}"), As::Bearer(&max), None).await.0, 403);
    let off = json!({"enabled": false});
    assert_eq!(send(&app, "PUT", &format!("/automations/{id}/enabled"), As::Bearer(&max), Some(&off)).await.0, 403);
    assert_eq!(send(&app, "PUT", &format!("/automations/{id}"), As::Bearer(&max), Some(&auto(&lamp))).await.0, 403);
}

#[actix_web::test]
async fn firmware_carries_the_devices_own_login_never_its_secrets() {
    // The device logs in as itself, and its secrets only go into the copy
    // that is compiled: an admin who leaves must not take them with them.
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let admin = ctx.user("ada");
    join(&app, &owner, &admin, "admin", json!([])).await;
    let living = room(&app, &owner, "Living").await;
    let esp = device(&app, &admin, &living, "ESP").await;
    // What the device is sent carries no login at all: it has its own from setup.
    let settings = nexora::ota::web::device_settings(&mut ctx.conn(), &owner.id, &esp).unwrap().to_string();
    assert!(!settings.contains(&owner.mqtt_secret), "never the owner's password");
    assert!(!settings.contains(&admin.mqtt_secret));
    let (status, login) = send(&app, "POST", &format!("/devices/{esp}/login"), As::Bearer(&admin), None).await;
    assert_eq!(status, 200, "{login}");
    let (secret, lan_key) = (login["secret"].as_str().unwrap(), login["lan_key"].as_str().unwrap());
    assert!(!settings.contains(secret) && !settings.contains(lan_key));
    // The LAN key is the owner's apps' only.
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&admin), None).await;
    assert_eq!(me["home"]["lan_keys"], Value::Null);
    assert!(me["home"].get("device_login").is_none());
    assert!(!me.to_string().contains(&owner.mqtt_secret), "an admin's app never gets the owner's login");
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&owner), None).await;
    assert_eq!(me["home"]["lan_keys"][&esp], login["lan_key"]);

    let member = ctx.user("max");
    join(&app, &owner, &member, "member", json!([])).await;
    assert_eq!(send(&app, "GET", &format!("/devices/{esp}/board"), As::Bearer(&member), None).await.0, 403);
    assert_eq!(send(&app, "POST", &format!("/devices/{esp}/login"), As::Bearer(&member), None).await.0, 403);
}

#[actix_web::test]
async fn a_presence_person_can_be_a_member() {
    // Email off: the link comes back to the inviter (tests/invites.rs
    // covers emailing it).
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let dana = ctx.user("dana");
    join(&app, &owner, &dana, "member", json!([])).await;
    let outsider = ctx.user("eve");

    let person = |member: &str| json!({"name": "Dana's phone", "mac": "aa:bb:cc:dd:ee:01", "member_user_id": member});
    assert_eq!(send(&app, "POST", "/presence/people", As::Bearer(&owner), Some(&person(&outsider.id))).await.0, 400);
    let (status, p) = send(&app, "POST", "/presence/people", As::Bearer(&owner), Some(&person(&dana.id))).await;
    assert_eq!(status, 201, "{p}");
    assert_eq!(p["member_user_id"], dana.id);

    // Removing her from the home unlinks the phone, which stays tracked.
    send(&app, "DELETE", &format!("/home/members/{}", dana.id), As::Bearer(&owner), None).await;
    let (_, people) = send(&app, "GET", "/presence/people", As::Bearer(&owner), None).await;
    assert_eq!(people[0]["member_user_id"], Value::Null);
}

use diesel::RunQueryDsl;

#[actix_web::test]
async fn the_widget_shows_and_switches_only_what_a_member_may() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let kid = ctx.user("kid");
    let living = room(&app, &owner, "Living").await;
    let esp = device(&app, &owner, &living, "Living ESP").await;
    let lamp = component(&app, &owner, &living, "lamp").await;
    let study = room(&app, &owner, "Study").await;
    device(&app, &owner, &study, "Study ESP").await;
    let desk = component(&app, &owner, &study, "desk").await;
    nexora::devices::upsert_device_state(&mut ctx.conn(), &owner.id, &format!("{esp}/lamp"), "ON").unwrap();

    // The owner's widget: in the order asked, with the device's last state.
    let (status, r) =
        send(&app, "GET", &format!("/widget/lights?ids={desk},{lamp},gone"), As::Bearer(&owner), None).await;
    assert_eq!(status, 200, "{r}");
    let lights = r["lights"].as_array().unwrap();
    assert_eq!(ids(&r["lights"]), vec![desk.clone(), lamp.clone()], "ordered, unknown ids dropped");
    assert_eq!(lights[0]["on"], Value::Null, "the desk hasn't reported yet");
    assert_eq!(lights[1]["on"], true);
    assert_eq!(lights[1]["room"], "Living");
    assert_eq!(lights[1]["device_id"], esp.as_str());
    assert_eq!(lights[1]["cmd_key"], "lamp_cmd");
    let (status, _) =
        send(&app, "POST", &format!("/widget/lights/{lamp}"), As::Bearer(&owner), Some(&json!({"on": false}))).await;
    assert_eq!(status, 200);

    // A guest who may only look at the living room and not see the study.
    join(
        &app,
        &owner,
        &kid,
        "guest",
        json!([{"kind": "room", "id": living, "level": "view"}, {"kind": "room", "id": study, "level": "none"}]),
    )
    .await;
    let (status, r) = send(&app, "GET", &format!("/widget/lights?ids={lamp},{desk}"), As::Bearer(&kid), None).await;
    assert_eq!(status, 200, "{r}");
    assert_eq!(ids(&r["lights"]), vec![lamp.clone()], "the hidden study's light is left out");
    assert_eq!(r["lights"][0]["can_control"], false);
    let off = json!({"on": false});
    let (status, _) = send(&app, "POST", &format!("/widget/lights/{lamp}"), As::Bearer(&kid), Some(&off)).await;
    assert_eq!(status, 403, "view-only can't switch it");
    let (status, _) = send(&app, "POST", &format!("/widget/lights/{desk}"), As::Bearer(&kid), Some(&off)).await;
    assert_eq!(status, 404, "a hidden light doesn't exist for them");
}

#[actix_web::test]
async fn the_widget_runs_commands_and_drops_deleted_ones() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let living = room(&app, &owner, "Living").await;
    device(&app, &owner, &living, "Living ESP").await;
    let lamp = component(&app, &owner, &living, "lamp").await;
    let body = json!({"name": "Movie", "icon": "film", "color": "#b197fc", "actions": {lamp.clone(): "off"}});
    let (status, cmd) = send(&app, "POST", "/commands", As::Bearer(&owner), Some(&body)).await;
    assert_eq!(status, 201, "{cmd}");
    let cmd = cmd["id"].as_str().unwrap().to_string();

    let (status, r) = send(&app, "GET", &format!("/widget/lights?commands={cmd},gone"), As::Bearer(&owner), None).await;
    assert_eq!(status, 200, "{r}");
    assert_eq!(ids(&r["commands"]), vec![cmd.clone()]);
    assert_eq!(r["commands"][0]["icon"], "film");

    let (status, r) = send(&app, "POST", &format!("/widget/commands/{cmd}"), As::Bearer(&owner), None).await;
    assert_eq!(status, 200, "{r}");
    assert_eq!(r["sent"], 1);
    let (status, _) = send(&app, "POST", "/widget/commands/gone", As::Bearer(&owner), None).await;
    assert_eq!(status, 404);
}

#[actix_web::test]
async fn the_widget_shows_gauge_readings_and_cannot_switch_them() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let living = room(&app, &owner, "Living").await;
    let esp = device(&app, &owner, &living, "Living ESP").await;
    let body = json!({"component_type": "gauge", "label": "Temp", "topic_suffix": "temp", "config": "{\"preset\":\"temperature\"}"});
    let (status, c) = send(&app, "POST", &format!("/templates/{living}/components"), As::Bearer(&owner), Some(&body)).await;
    assert_eq!(status, 201, "{c}");
    let temp = c["id"].as_str().unwrap().to_string();
    nexora::devices::upsert_device_state(&mut ctx.conn(), &owner.id, &format!("{esp}/temp"), "21.04").unwrap();

    let (status, r) = send(&app, "GET", &format!("/widget/lights?ids={temp}"), As::Bearer(&owner), None).await;
    assert_eq!(status, 200, "{r}");
    assert_eq!(r["lights"][0]["value"], "21.0°C");
    assert_eq!(r["lights"][0]["can_control"], false);
    let (status, _) =
        send(&app, "POST", &format!("/widget/lights/{temp}"), As::Bearer(&owner), Some(&json!({"on": true}))).await;
    assert_eq!(status, 404, "a gauge isn't a switch");
}

#[actix_web::test]
async fn an_admin_leaving_rotates_every_device_login() {
    use nexora::devices::login;
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let (owner, admin, member) = (ctx.user("olivia"), ctx.user("adam"), ctx.user("max"));
    join(&app, &owner, &admin, "admin", json!([])).await;
    join(&app, &owner, &member, "member", json!([])).await;
    let living = room(&app, &owner, "Living").await;
    let esp = device(&app, &admin, &living, "ESP").await;
    let (status, old) = send(&app, "POST", &format!("/devices/{esp}/login"), As::Bearer(&admin), None).await;
    assert_eq!(status, 200, "{old}");
    let user = old["user"].as_str().unwrap().to_string();
    let old_secret = old["secret"].as_str().unwrap().to_string();
    let rekey = format!("{user}{}", login::REKEY);
    let auth = |u: &str, p: &str, c: &str| json!({"username": u, "password": p, "clientid": c});
    let mqtt_auth = |body: Value| {
        let app = &app;
        async move { send(app, "POST", "/mqtt/auth", As::Anonymous, Some(&body)).await.0 }
    };
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&owner), None).await;
    assert_eq!(me["home"]["lan_keys"][&esp], old["lan_key"], "the owner's app has each device's LAN key");

    // The device sent its key when it connected (ingest).
    let key = "ab".repeat(32);
    login::set_device_key(&mut ctx.conn(), &owner.id, &esp, &key).unwrap();
    login::set_device_key(&mut ctx.conn(), &owner.id, &esp, &"cd".repeat(32)).unwrap();

    // A member leaving changes nothing: they were never given a login.
    assert_eq!(send(&app, "DELETE", "/home/members/me", As::Bearer(&member), None).await.0, 200);
    assert_eq!(mqtt_auth(auth(&user, &old_secret, &esp)).await, 200);

    // The admin is demoted: every device gets a new login and LAN key.
    let body = json!({"role": "member"});
    assert_eq!(send(&app, "PUT", &format!("/home/members/{}", admin.id), As::Bearer(&owner), Some(&body)).await.0, 200);
    assert_eq!(mqtt_auth(auth(&user, &old_secret, &esp)).await, 401, "the old secret no longer logs in");
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&owner), None).await;
    assert_ne!(me["home"]["lan_keys"][&esp], old["lan_key"]);
    // ...but a device that missed it may still fetch its new one, sealed with
    // the key it sent first (an ex-admin can fetch it too, and can't open it).
    assert_eq!(mqtt_auth(auth(&rekey, &old_secret, &format!("{esp}~rekey"))).await, 200);
    assert_eq!(mqtt_auth(auth(&rekey, &old_secret, &esp)).await, 401, "from its rekey client id");
    assert_eq!(mqtt_auth(auth(&rekey, "guess", &format!("{esp}~rekey"))).await, 401);
    let new = login::for_device(&mut ctx.conn(), &owner.id, &esp).unwrap().unwrap();
    assert_ne!(new.secret, old_secret);
    // Until it does, a session still open on the old secret (an ex-admin's,
    // say) can only fetch what it can't open.
    let acl = |topic: &str, acc: i32| json!({"username": user, "topic": format!("home/{}/devices/{esp}/{topic}", owner.id), "acc": acc, "clientid": esp});
    let mqtt_acl = |body: Value| {
        let app = &app;
        async move { send(app, "POST", "/mqtt/acl", As::Anonymous, Some(&body)).await.0 }
    };
    assert_eq!(mqtt_acl(acl("relay", 2)).await, 401);
    assert_eq!(mqtt_acl(acl("relay_cmd", 1)).await, 401);
    assert_eq!(mqtt_acl(acl("keys/new", 1)).await, 200);

    // Its first login with the new secret ends the old ones.
    assert_eq!(mqtt_auth(auth(&user, &new.secret, &esp)).await, 200);
    assert_eq!(mqtt_acl(acl("relay", 2)).await, 200, "back to its own topics");
    assert_eq!(mqtt_auth(auth(&rekey, &old_secret, &format!("{esp}~rekey"))).await, 401);
    assert_eq!(mqtt_auth(auth(&rekey, &new.secret, &format!("{esp}~rekey"))).await, 200);
}

#[actix_web::test]
async fn devices_still_on_the_owners_login_are_moved_once() {
    use nexora::devices::migrate;
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let living = room(&app, &owner, "Living").await;
    let esp = device(&app, &owner, &living, "ESP").await;
    let conn = &mut ctx.conn();
    assert!(!migrate::due(conn, &owner.id, &esp).unwrap(), "no firmware of ours on it: left alone");
    assert!(!migrate::due(conn, &owner.id, "the-app").unwrap(), "the owner's app isn't a device");
    let image = json!(format!("{IMAGE_PREFIX}v1"));
    assert_eq!(send(&app, "POST", &format!("/devices/{esp}/ota/upload"), As::Bearer(&owner), Some(&image)).await.0, 200);
    assert!(migrate::due(conn, &owner.id, &esp).unwrap());
    assert!(!migrate::due(conn, &owner.id, &esp).unwrap(), "one try per few hours, not per reconnect");
    let other = ctx.user("eve");
    assert!(!migrate::due(conn, &other.id, &esp).unwrap(), "someone else's device");
    assert!(migrate::pending(conn, &esp).unwrap());

    // On the owner's login, from its own client id, the device may do its key
    // exchange and read its settings; nobody else may, the owner's app included.
    let acl = |topic: &str, acc: i32, clientid: &str| {
        json!({"username": owner.id, "topic": format!("home/{}/devices/{esp}/{topic}", owner.id), "acc": acc, "clientid": clientid})
    };
    let mqtt_acl = |body: Value| {
        let app = &app;
        async move { send(app, "POST", "/mqtt/acl", As::Anonymous, Some(&body)).await.0 }
    };
    assert_eq!(mqtt_acl(acl("keys", 2, &esp)).await, 200);
    assert_eq!(mqtt_acl(acl("keys/new", 1, &esp)).await, 200);
    assert_eq!(mqtt_acl(acl("settings", 1, &esp)).await, 200);
    assert_eq!(mqtt_acl(acl("keys", 1, &esp)).await, 401, "can't read its key back");
    assert_eq!(mqtt_acl(acl("settings", 1, "the-app")).await, 401, "not the owner's app");
    assert_eq!(mqtt_acl(acl("keys/new", 1, "the-app")).await, 401);

    // Its key arrives: its own login is sealed to it, for its keys/new.
    let key = "11".repeat(32);
    migrate::key_received(conn, &ctx.mqtt, &owner.id, &esp, &key);
    let sealed = nexora::devices::login::seal_current(conn, &owner.id, &esp).unwrap().expect("sealed to its key");
    assert_eq!(sealed.topic, format!("home/{}/devices/{esp}/keys/new", owner.id));
    let opened = nexora::devices::login::unseal(&key, &esp, &sealed.payload).unwrap();
    assert!(opened.contains(&format!("\"user\":\"{}.{esp}\"", owner.id)), "its own login: {opened}");

    // Its first login as itself ends the move.
    nexora::devices::login::confirm(conn, &ctx.mqtt, &format!("{}.{esp}", owner.id)).unwrap();
    assert!(!migrate::pending(conn, &esp).unwrap());
}
