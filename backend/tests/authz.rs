//! Tenant isolation across the whole HTTP API.
//!
//! Every route in `nexora::web::configure_api` is listed in `ROUTES` (a test
//! fails if one is missing). For each route, in a freshly seeded world where
//! user A owns one of everything:
//!   - an anonymous request gets 401,
//!   - user B, aimed at A's ids, never gets A's data back and leaves A's
//!     entire state byte-for-byte unchanged,
//!   - A gets a success status, which proves the request itself is well formed
//!     (so B's rejection means something).

mod common;

use actix_web::body::MessageBody;
use common::*;
use serde_json::{Value, json};

struct World {
    a: TestUser,
    b: TestUser,
    room: String,
    component: String,
    device: String,
    command: String,
    integration: String,
    ext: String,
    integration_device: String,
    build: String,
    automation: String,
    person: String,
    /// Someone A invited into A's home, and an invite still pending.
    member: String,
    invite: String,
}

impl World {
    fn fill(&self, s: &str) -> String {
        s.replace("{room}", &self.room)
            .replace("{component}", &self.component)
            .replace("{device}", &self.device)
            .replace("{command}", &self.command)
            .replace("{integration}", &self.integration)
            .replace("{ext}", &self.ext)
            .replace("{integration_device}", &self.integration_device)
            .replace("{build}", &self.build)
            .replace("{automation}", &self.automation)
            .replace("{person}", &self.person)
            .replace("{member}", &self.member)
            .replace("{invite}", &self.invite)
    }

    /// Strings that must never appear in a response to B.
    fn markers(&self) -> Vec<&str> {
        vec![
            &self.a.id,
            &self.room,
            &self.component,
            &self.device,
            &self.command,
            &self.integration,
            &self.integration_device,
            &self.build,
            &self.automation,
            &self.person,
            &self.member,
            &self.invite,
            "A-room",
            "A-lamp",
            "A-device",
            "A-scene",
            "A-hue",
            "A-timer",
            "A-phone",
            "aa:bb:cc:00:00:0a",
        ]
    }
}

async fn ok<S: Svc<B>, B: MessageBody>(
    app: &S,
    m: &str,
    uri: &str,
    who: As<'_>,
    body: Value,
) -> Value {
    let (status, json) = send(app, m, uri, who, Some(&body)).await;
    assert!(
        (200..300).contains(&status),
        "seed {m} {uri} -> {status} {json}"
    );
    json
}

async fn seed<S: Svc<B>, B: MessageBody>(ctx: &Ctx, app: &S) -> World {
    let a = ctx.user("alice");
    let b = ctx.user("bob");
    let room = ok(
        app,
        "POST",
        "/templates",
        As::Bearer(&a),
        json!({"name": "A-room"}),
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let component = ok(
        app,
        "POST",
        &format!("/templates/{room}/components"),
        As::Bearer(&a),
        json!({"component_type": "toggle", "label": "A-lamp", "topic_suffix": "lamp", "cmd_suffix": "lamp/cmd"}),
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let device = ok(
        app,
        "POST",
        "/devices",
        As::Bearer(&a),
        json!({"name": "A-device", "template_id": room}),
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let command = ok(
        app,
        "POST",
        "/commands",
        As::Bearer(&a),
        json!({"name": "A-scene", "icon": "moon", "color": "#a78bfa", "actions": {}}),
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();

    let integration = uuid::Uuid::new_v4().to_string();
    let ext = "bulb-1".to_string();
    let integration_device = {
        let conn = &mut ctx.conn();
        nexora::integrations::db::create_integration(
            conn,
            &integration,
            &a.id,
            "hue",
            "A-hue",
            "{}",
        )
        .unwrap();
        let id = nexora::integrations::db::upsert_integration_device(
            conn,
            &integration,
            &ext,
            "A-bulb",
            "light",
        )
        .unwrap();
        nexora::devices::db::insert_sensor_reading(conn, &a.id, &device, "temp", 21.5).unwrap();
        id
    };
    ok(
        app,
        "PUT",
        &format!("/integrations/{integration}/devices/{ext}/room"),
        As::Bearer(&a),
        json!({"room_id": room}),
    )
    .await;

    let (status, upload) = send(
        app,
        "POST",
        &format!("/devices/{device}/ota/upload?version=1.0.0"),
        As::Bearer(&a),
        Some(&json!("esp32-image:seed")),
    )
    .await;
    assert_eq!(status, 200, "seed upload: {upload}");
    let build = upload["build_id"].as_str().unwrap().to_string();

    let automation = ok(
        app,
        "POST",
        "/automations",
        As::Bearer(&a),
        json!({"name": "A-timer", "trigger": {"type": "weekly", "time": "07:00", "days": [0, 1]},
               "actions": [{"target": {"kind": "component", "id": component}, "state": "on"}]}),
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let person = ok(
        app,
        "POST",
        "/presence/people",
        As::Bearer(&a),
        json!({"name": "A-phone", "mac": "AA:BB:CC:00:00:0A"}),
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();

    let carol = ctx.user("carol");
    let sent = ok(app, "POST", "/home/invites", As::Bearer(&a), json!({"role": "member", "email": "carol@example.com"})).await;
    let token = match sent["token"].as_str() {
        Some(t) => t.to_string(),
        None => ctx.invite_token("carol@example.com").expect("invite emailed"),
    };
    ok(app, "POST", &format!("/invites/{token}/accept"), As::Bearer(&carol), Value::Null).await;
    let invite = ok(app, "POST", "/home/invites", As::Bearer(&a), json!({"role": "guest", "email": "pending@example.com"})).await["id"]
        .as_str()
        .unwrap()
        .to_string();

    World {
        member: carol.id,
        invite,
        a,
        b,
        room,
        component,
        device,
        command,
        integration,
        ext,
        integration_device,
        build,
        automation,
        person,
    }
}

/// Everything A can observe about their own account. B's requests must not
/// change any of it.
async fn fingerprint<S: Svc<B>, B: MessageBody>(app: &S, w: &World) -> String {
    let who = As::Bearer(&w.a);
    let mut out = Vec::new();
    for uri in [
        "/sync/snapshot".to_string(),
        "/integrations".to_string(),
        format!("/integrations/{}/devices", w.integration),
        format!("/devices/{}/readings?topic=temp", w.device),
        format!("/devices/{}/ota", w.device),
        format!("/devices/{}/board", w.device),
        "/automations".to_string(),
        "/automations/settings".to_string(),
        "/presence/people".to_string(),
        "/home/members".to_string(),
        "/home/invites".to_string(),
        "/home/wifi".to_string(),
    ] {
        let (status, mut json) = send(app, "GET", &uri, who, None).await;
        if let Some(obj) = json.as_object_mut() {
            obj.remove("server_time");
        }
        out.push(format!("{uri} {status} {json}"));
    }
    out.join("\n")
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    /// Requires a session; isolation checked as described at the top.
    Authed,
    /// Requires a session; the owner's success isn't asserted because it
    /// needs something outside the test (the reason is given).
    AuthedOwnerSkipped(&'static str),
    /// Intentionally reachable without a session; covered elsewhere.
    Unauthed(&'static str),
}

struct Route {
    method: &'static str,
    /// Path as registered in web.rs.
    pattern: &'static str,
    /// Concrete URI with `{placeholders}` from `World`.
    uri: &'static str,
    body: fn() -> Value,
    kind: Kind,
}

fn none() -> Value {
    Value::Null
}

macro_rules! r {
    ($m:literal, $pat:literal, $uri:literal, $kind:expr) => {
        Route {
            method: $m,
            pattern: $pat,
            uri: $uri,
            body: none,
            kind: $kind,
        }
    };
    ($m:literal, $pat:literal, $uri:literal, $kind:expr, $body:expr) => {
        Route {
            method: $m,
            pattern: $pat,
            uri: $uri,
            body: $body,
            kind: $kind,
        }
    };
}

use Kind::*;

fn component_body() -> Value {
    json!({"component_type": "toggle", "label": "renamed", "topic_suffix": "x", "cmd_suffix": "x/cmd",
           "grid_x": 0, "grid_y": 0, "grid_w": 2, "grid_h": 2})
}
fn command_body() -> Value {
    json!({"name": "renamed", "icon": "sun", "color": "#fff", "actions": {}})
}

/// A push that tries to overwrite and delete every one of A's rows.
fn hostile_push() -> Value {
    json!({
        "templates": [{"id": "{room}", "name": "pwned", "position": 9}],
        "components": [{"id": "{component}", "template_id": "{room}", "component_type": "toggle",
                        "label": "pwned", "topic_suffix": "p", "cmd_suffix": null, "config": "{}",
                        "grid_x": 0, "grid_y": 0, "grid_w": 1, "grid_h": 1}],
        "devices": [{"id": "{device}", "name": "pwned", "template_id": null}],
        "commands": [{"id": "{command}", "name": "pwned", "icon": "x", "color": "x", "actions": "{}",
                      "show_on_home": true}],
        "deletes": [{"kind": "templates", "id": "{room}"}, {"kind": "components", "id": "{component}"},
                    {"kind": "devices", "id": "{device}"}, {"kind": "commands", "id": "{command}"}]
    })
}

fn automation_body() -> Value {
    json!({"name": "renamed", "trigger": {"type": "weekly", "time": "08:00", "days": [2]},
           "actions": [{"target": {"kind": "component", "id": "{component}"}, "state": "off"}]})
}
fn person_body() -> Value {
    json!({"name": "renamed", "mac": "aa:bb:cc:00:00:0b"})
}

fn ip_body() -> Value {
    json!({"ip": "192.168.1.23"})
}

const SIDECAR: &str = "calls the integration runner";

static ROUTES: &[Route] = &[
    r!("GET", "/health", "/health", Unauthed("health check")),
    r!(
        "GET",
        "/exchange",
        "/exchange?code=nope",
        Unauthed("single-use code; see auth.rs")
    ),
    r!("GET", "/users/me", "/users/me", Authed),
    r!(
        "PUT",
        "/users/me",
        "/users/me",
        Authed,
        || json!({"name": "renamed"})
    ),
    r!(
        "POST",
        "/users/me/password",
        "/users/me/password",
        Authed,
        || json!({"new_password": "correct horse battery"})
    ),
    r!(
        "POST",
        "/users/me/sessions/revoke",
        "/users/me/sessions/revoke",
        Authed
    ),
    r!("GET", "/users/me/deletion", "/users/me/deletion", Authed),
    r!(
        "POST",
        "/users/me/delete",
        "/users/me/delete",
        AuthedOwnerSkipped("would delete the owner every later route needs; see tests/account_deletion.rs"),
        || json!({})
    ),
    r!(
        "POST",
        "/users/me/google/link",
        "/users/me/google/link",
        AuthedOwnerSkipped("test users already have Google; see email_auth.rs")
    ),
    r!(
        "POST",
        "/users/me/google/link/complete",
        "/users/me/google/link/complete",
        AuthedOwnerSkipped("needs a completion from the Google callback; see email_auth.rs"),
        || json!({"code": "link-nope"})
    ),
    r!("GET", "/templates", "/templates", Authed),
    r!(
        "POST",
        "/templates",
        "/templates",
        Authed,
        || json!({"name": "new"})
    ),
    r!(
        "PUT",
        "/templates/reorder",
        "/templates/reorder",
        Authed,
        || json!({"ids": ["{room}"]})
    ),
    r!("GET", "/templates/{id}", "/templates/{room}", Authed),
    r!(
        "PUT",
        "/templates/{id}",
        "/templates/{room}",
        Authed,
        || json!({"name": "renamed"})
    ),
    r!("DELETE", "/templates/{id}", "/templates/{room}", Authed),
    r!(
        "PUT",
        "/templates/{id}/hidden",
        "/templates/{room}/hidden",
        Authed,
        || json!({"hidden": true})
    ),
    r!(
        "POST",
        "/templates/{id}/components",
        "/templates/{room}/components",
        Authed,
        component_body
    ),
    r!(
        "PUT",
        "/components/{id}",
        "/components/{component}",
        Authed,
        component_body
    ),
    r!(
        "DELETE",
        "/components/{id}",
        "/components/{component}",
        Authed
    ),
    r!("GET", "/devices", "/devices", Authed),
    r!(
        "POST",
        "/devices",
        "/devices",
        Authed,
        || json!({"name": "new", "template_id": "{room}"})
    ),
    r!("GET", "/devices/{id}", "/devices/{device}", Authed),
    r!(
        "PUT",
        "/devices/{id}",
        "/devices/{device}",
        Authed,
        || json!({"name": "renamed", "template_id": "{room}"})
    ),
    r!("DELETE", "/devices/{id}", "/devices/{device}", Authed),
    r!("POST", "/devices/{id}/login", "/devices/{device}/login", Authed),
    r!(
        "POST",
        "/devices/{id}/decommission",
        "/devices/{device}/decommission",
        Authed
    ),
    r!(
        "GET",
        "/devices/{id}/readings",
        "/devices/{device}/readings?topic=temp",
        Authed
    ),
    r!(
        "POST",
        "/devices/{id}/restart",
        "/devices/{device}/restart",
        Authed
    ),
    r!("GET", "/home-health", "/home-health", Authed),
    r!(
        "POST",
        "/home-health/issues/{id}/dismiss",
        "/home-health/issues/none/dismiss",
        AuthedOwnerSkipped("needs an open issue; covered in home_health.rs")
    ),
    r!(
        "POST",
        "/devices/{id}/ota/build",
        "/devices/{device}/ota/build",
        AuthedOwnerSkipped("compiles firmware"),
        || json!({})
    ),
    r!(
        "POST",
        "/devices/{id}/ota/upload",
        "/devices/{device}/ota/upload?version=2.0.0",
        Authed,
        || json!("esp32-image:v2")
    ),
    r!(
        "POST",
        "/devices/{id}/ota",
        "/devices/{device}/ota",
        Authed,
        || json!({"build_id": "{build}"})
    ),
    r!("GET", "/devices/{id}/ota", "/devices/{device}/ota", Authed),
    r!(
        "GET",
        "/firmware/{build_id}/binary",
        "/firmware/{build}/binary",
        Unauthed("download token; see auth.rs")
    ),
    r!(
        "GET",
        "/devices/{id}/board",
        "/devices/{device}/board",
        Authed
    ),
    r!(
        "PUT",
        "/devices/{id}/board",
        "/devices/{device}/board",
        Authed,
        || json!({"board": "c3_supermini"})
    ),
    r!(
        "GET",
        "/boards",
        "/boards",
        Unauthed("static board registry")
    ),
    r!("GET", "/commands", "/commands", Authed),
    r!("POST", "/commands", "/commands", Authed, command_body),
    r!(
        "PUT",
        "/commands/{id}",
        "/commands/{command}",
        Authed,
        command_body
    ),
    r!("DELETE", "/commands/{id}", "/commands/{command}", Authed),
    r!("GET", "/automations", "/automations", Authed),
    r!(
        "POST",
        "/automations",
        "/automations",
        Authed,
        automation_body
    ),
    r!(
        "GET",
        "/automations/settings",
        "/automations/settings",
        Authed
    ),
    r!(
        "PUT",
        "/automations/settings",
        "/automations/settings",
        Authed,
        || json!({"timezone": "Europe/London", "away_after_minutes": 15, "scanner_device_ids": ["{device}"]})
    ),
    r!(
        "PUT",
        "/automations/{id}",
        "/automations/{automation}",
        Authed,
        automation_body
    ),
    r!(
        "DELETE",
        "/automations/{id}",
        "/automations/{automation}",
        Authed
    ),
    r!(
        "PUT",
        "/automations/{id}/enabled",
        "/automations/{automation}/enabled",
        Authed,
        || json!({"enabled": false})
    ),
    r!(
        "POST",
        "/automations/{id}/run",
        "/automations/{automation}/run",
        Authed
    ),
    r!("GET", "/widget/lights", "/widget/lights?ids={component}&commands={command}", Authed),
    r!("POST", "/widget/commands/{id}", "/widget/commands/{command}", Authed),
    r!(
        "POST",
        "/widget/lights/{id}",
        "/widget/lights/{component}",
        Authed,
        || json!({"on": true})
    ),
    r!("GET", "/home/members", "/home/members", Authed),
    r!(
        "PUT",
        "/home/members/{user_id}",
        "/home/members/{member}",
        Authed,
        || json!({"role": "guest"})
    ),
    r!("DELETE", "/home/members/{user_id}", "/home/members/{member}", Authed),
    r!("GET", "/home/wifi", "/home/wifi", Authed),
    r!(
        "PUT",
        "/home/wifi",
        "/home/wifi",
        AuthedOwnerSkipped("needs NEXORA_ENCRYPTION_KEY (tests/home_wifi.rs)"),
        || json!({"ssid": "Net", "pass": "password1"})
    ),
    r!("DELETE", "/home/wifi", "/home/wifi", Authed),
    r!("GET", "/home/invites", "/home/invites", Authed),
    r!("POST", "/home/invites", "/home/invites", Authed, || json!({"role": "member", "email": "new@example.com"})),
    r!("DELETE", "/home/invites/{id}", "/home/invites/{invite}", Authed),
    r!(
        "POST",
        "/home/invites/{id}/resend",
        "/home/invites/{invite}/resend",
        AuthedOwnerSkipped("only after the invite is a minute old (tests/invites.rs)")
    ),
    r!(
        "GET",
        "/invites/{token}",
        "/invites/x",
        Unauthed("public preview; the token is the secret (tests/shared_homes.rs)")
    ),
    r!(
        "POST",
        "/invites/{token}/accept",
        "/invites/x/accept",
        Unauthed("holding the link is the invitation (tests/shared_homes.rs)")
    ),
    r!(
        "POST",
        "/units/lookup",
        "/units/lookup",
        Unauthed("public: the setup code on the label is the secret (tests/products.rs)"),
        || json!({"code": "0000-0000-0000"})
    ),
    r!(
        "POST",
        "/units/claim",
        "/units/claim",
        AuthedOwnerSkipped("needs a unit registered at the factory (tests/products.rs)"),
        || json!({"code": "0000-0000-0000", "room_id": "{room}"})
    ),
    r!("GET", "/admin/products", "/admin/products", Unauthed("app admins only; 404 for everyone else (tests/products.rs)")),
    r!("GET", "/admin/ota-keys", "/admin/ota-keys", Unauthed("app admins only; 404 for everyone else (tests/ota_signing.rs)")),
    r!("POST", "/admin/units", "/admin/units", Unauthed("app admins only; 404 for everyone else (tests/products.rs)")),
    r!("POST", "/admin/firmware", "/admin/firmware", Unauthed("app admins only; 404 for everyone else (tests/products.rs)")),
    r!("GET", "/admin/firmware/{id}", "/admin/firmware/x", Unauthed("app admins only; 404 for everyone else (tests/products.rs)")),
    r!("GET", "/admin/firmware/{id}/{part}", "/admin/firmware/x/firmware", Unauthed("app admins only; 404 for everyone else (tests/products.rs)")),
    r!("GET", "/admin/accounts", "/admin/accounts", Unauthed("app admins only; 404 for everyone else (tests/admin_accounts.rs)")),
    r!("GET", "/admin/accounts/{id}", "/admin/accounts/x", Unauthed("app admins only; 404 for everyone else (tests/admin_accounts.rs)")),
    r!("DELETE", "/admin/accounts/{id}", "/admin/accounts/x", Unauthed("app admins only; 404 for everyone else (tests/admin_accounts.rs)")),
    r!("DELETE", "/admin/devices/{id}", "/admin/devices/x", Unauthed("app admins only; 404 for everyone else (tests/admin_accounts.rs)")),
    r!("GET", "/admin/rollouts", "/admin/rollouts", Unauthed("app admins only; 404 for everyone else (tests/rollouts.rs)")),
    r!("POST", "/admin/rollouts", "/admin/rollouts", Unauthed("app admins only; 404 for everyone else (tests/rollouts.rs)")),
    r!("GET", "/admin/rollouts/preview", "/admin/rollouts/preview", Unauthed("app admins only; 404 for everyone else (tests/rollouts.rs)")),
    r!("PUT", "/admin/rollouts/{id}", "/admin/rollouts/x", Unauthed("app admins only; 404 for everyone else (tests/rollouts.rs)")),
    r!("GET", "/admin/rollouts/{id}/devices", "/admin/rollouts/x/devices", Unauthed("app admins only; 404 for everyone else (tests/rollouts.rs)")),
    r!("GET", "/admin/monitoring", "/admin/monitoring", Unauthed("app admins only; 404 for everyone else (tests/monitoring.rs)")),
    r!("GET", "/admin/monitoring/devices/{id}", "/admin/monitoring/devices/x", Unauthed("app admins only; 404 for everyone else (tests/monitoring.rs)")),
    r!("GET", "/admin/monitoring/devices/{id}/logs", "/admin/monitoring/devices/x/logs", Unauthed("app admins only; 404 for everyone else (tests/monitoring.rs)")),
    r!("POST", "/admin/monitoring/devices/{id}/logs/request", "/admin/monitoring/devices/x/logs/request", Unauthed("app admins only; 404 for everyone else (tests/monitoring.rs)")),
    r!("POST", "/admin/monitoring/devices/{id}/restart", "/admin/monitoring/devices/x/restart", Unauthed("app admins only; 404 for everyone else (tests/monitoring.rs)")),
    r!("POST", "/admin/monitoring/devices/{id}/update", "/admin/monitoring/devices/x/update", Unauthed("app admins only; 404 for everyone else (tests/monitoring.rs)")),
    r!(
        "POST",
        "/invites/{token}/signup",
        "/invites/x/signup",
        Unauthed("the emailed link proves the address (tests/invites.rs)")
    ),
    r!(
        "POST",
        "/invites/{token}/decline",
        "/invites/x/decline",
        Unauthed("holding the link is the invitation (tests/invites.rs)")
    ),
    r!("GET", "/presence/people", "/presence/people", Authed),
    r!(
        "POST",
        "/presence/people",
        "/presence/people",
        Authed,
        person_body
    ),
    r!(
        "PUT",
        "/presence/people/{id}",
        "/presence/people/{person}",
        Authed,
        person_body
    ),
    r!(
        "DELETE",
        "/presence/people/{id}",
        "/presence/people/{person}",
        Authed
    ),
    r!("GET", "/presence/neighbors", "/presence/neighbors", Authed),
    r!("POST", "/presence/locate", "/presence/locate", Authed, ip_body),
    r!(
        "POST",
        "/presence/people/{id}/this-phone",
        "/presence/people/{person}/this-phone",
        Authed,
        ip_body
    ),
    r!(
        "GET",
        "/integrations/plugins",
        "/integrations/plugins",
        AuthedOwnerSkipped(SIDECAR)
    ),
    r!(
        "GET",
        "/integrations/all-devices",
        "/integrations/all-devices",
        Authed
    ),
    r!("GET", "/integrations", "/integrations", Authed),
    r!(
        "POST",
        "/integrations",
        "/integrations",
        AuthedOwnerSkipped(SIDECAR),
        || json!({"kind": "hue", "name": "x", "config": {}})
    ),
    r!(
        "DELETE",
        "/integrations/{id}",
        "/integrations/{integration}",
        Authed
    ),
    r!(
        "GET",
        "/integrations/{id}/devices",
        "/integrations/{integration}/devices",
        Authed
    ),
    r!(
        "POST",
        "/integrations/{id}/sync",
        "/integrations/{integration}/sync",
        AuthedOwnerSkipped(SIDECAR)
    ),
    r!(
        "PUT",
        "/integrations/{id}/devices/{device_id}/room",
        "/integrations/{integration}/devices/{ext}/room",
        Authed,
        || json!({"room_id": null})
    ),
    r!(
        "POST",
        "/integrations/{id}/devices/{device_id}/command",
        "/integrations/{integration}/devices/{ext}/command",
        AuthedOwnerSkipped(SIDECAR),
        || json!({"command": "on"})
    ),
    r!(
        "GET",
        "/rooms/{room_id}/integration-devices",
        "/rooms/{room}/integration-devices",
        Authed
    ),
    r!(
        "PUT",
        "/rooms/{room_id}/integration-devices/order",
        "/rooms/{room}/integration-devices/order",
        Authed,
        || json!({"ids": ["{integration_device}"]})
    ),
    r!("GET", "/sync/snapshot", "/sync/snapshot", Authed),
    r!(
        "GET",
        "/sync/changes",
        "/sync/changes?since=2000-01-01T00:00:00Z",
        Authed
    ),
    r!("POST", "/sync/push", "/sync/push", Authed, hostile_push),
    r!(
        "POST",
        "/mqtt/auth",
        "/mqtt/auth",
        Unauthed("broker hook; see mqtt_hooks.rs")
    ),
    r!(
        "POST",
        "/mqtt/superuser",
        "/mqtt/superuser",
        Unauthed("broker hook; see mqtt_hooks.rs")
    ),
    r!(
        "POST",
        "/mqtt/acl",
        "/mqtt/acl",
        Unauthed("broker hook; see mqtt_hooks.rs")
    ),
];

fn fill_body(w: &World, v: Value) -> Option<Value> {
    if v.is_null() {
        return None;
    }
    Some(serde_json::from_str(&w.fill(&v.to_string())).unwrap())
}

#[actix_web::test]
async fn every_route_isolates_tenants() {
    let mut failures = Vec::new();
    for route in ROUTES.iter().filter(|r| !matches!(r.kind, Unauthed(_))) {
        let ctx = Ctx::new();
        let app = app!(ctx);
        let w = seed(&ctx, &app).await;
        let uri = w.fill(route.uri);
        let body = fill_body(&w, (route.body)());
        let label = format!("{} {}", route.method, route.pattern);

        let before = fingerprint(&app, &w).await;

        let (status, _) = send(&app, route.method, &uri, As::Anonymous, body.as_ref()).await;
        if status != 401 {
            failures.push(format!("{label}: anonymous got {status}, want 401"));
        }

        let (status, json) = send(&app, route.method, &uri, As::Bearer(&w.b), body.as_ref()).await;
        let text = json.to_string();
        if let Some(m) = w.markers().into_iter().find(|m| text.contains(m)) {
            failures.push(format!(
                "{label}: other user got A's data ({m}) with {status}: {text}"
            ));
        }
        if fingerprint(&app, &w).await != before {
            failures.push(format!(
                "{label}: other user's request ({status}) changed A's data"
            ));
        }

        if route.kind == Authed {
            let (status, json) =
                send(&app, route.method, &uri, As::Bearer(&w.a), body.as_ref()).await;
            if !(200..300).contains(&status) {
                failures.push(format!(
                    "{label}: owner got {status} {json}; the request is malformed"
                ));
            }
        }
    }
    assert!(failures.is_empty(), "\n{}\n", failures.join("\n"));
}

/// Cookie and bearer sessions must authorize the same user.
#[actix_web::test]
async fn cookie_and_bearer_sessions_are_equivalent() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let (s1, by_bearer) = send(&app, "GET", "/users/me", As::Bearer(&a), None).await;
    let (s2, by_cookie) = send(&app, "GET", "/users/me", As::Cookie(&a), None).await;
    assert_eq!((s1, s2), (200, 200));
    assert_eq!(by_bearer, by_cookie);
    assert_eq!(by_bearer["id"], json!(a.id));
}

/// A device can't be attached to someone else's room. Before the fix this
/// let B render A's room into B's own firmware, and left a foreign
/// key that stopped A from ever deleting the room.
#[actix_web::test]
async fn a_device_cannot_join_another_users_room() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let w = seed(&ctx, &app).await;

    let (status, _) = send(
        &app,
        "POST",
        "/devices",
        As::Bearer(&w.b),
        Some(&json!({"name": "spy", "template_id": w.room})),
    )
    .await;
    assert_eq!(status, 404);

    let (_, mine) = send(
        &app,
        "POST",
        "/devices",
        As::Bearer(&w.b),
        Some(&json!({"name": "spy"})),
    )
    .await;
    let spy = mine["id"].as_str().unwrap();
    let (status, _) = send(
        &app,
        "PUT",
        &format!("/devices/{spy}"),
        As::Bearer(&w.b),
        Some(&json!({"name": "spy", "template_id": w.room})),
    )
    .await;
    assert_eq!(status, 404);

    // What B's device would be sent: none of A's components.
    let settings = nexora::ota::web::device_settings(&mut ctx.conn(), &w.b.id, spy).unwrap();
    assert_eq!(settings["components"], json!([]), "B's device gets A's components: {settings}");

    let (status, _) = send(
        &app,
        "DELETE",
        &format!("/templates/{}", w.room),
        As::Bearer(&w.a),
        None,
    )
    .await;
    assert!(
        (200..300).contains(&status),
        "A could not delete their own room: {status}"
    );
}

/// Collects (METHOD, path) for every `.route(...)` inside `configure_api`.
fn registered_routes() -> Vec<(String, String)> {
    let src = include_str!("../src/web.rs");
    let body = &src[src
        .find("pub fn configure_api")
        .expect("configure_api in web.rs")..];
    let mut out = Vec::new();
    let mut rest = body;
    while let Some(i) = rest.find(".route(") {
        rest = &rest[i + ".route(".len()..];
        let q1 = rest.find('"').unwrap();
        let q2 = q1 + 1 + rest[q1 + 1..].find('"').unwrap();
        let path = rest[q1 + 1..q2].to_string();
        let m = rest.find("web::").unwrap() + "web::".len();
        let method = rest[m..m + rest[m..].find('(').unwrap()].to_uppercase();
        out.push((method, path));
    }
    out
}

#[test]
fn every_registered_route_is_in_the_matrix() {
    let registered = registered_routes();
    assert!(
        registered.len() > 40,
        "route parser found only {} routes",
        registered.len()
    );
    let missing: Vec<_> = registered
        .iter()
        .filter(|(m, p)| !ROUTES.iter().any(|r| r.method == m && r.pattern == p))
        .collect();
    assert!(
        missing.is_empty(),
        "routes missing from tests/authz.rs ROUTES: {missing:?}"
    );
    let stale: Vec<_> = ROUTES
        .iter()
        .filter(|r| {
            !registered
                .iter()
                .any(|(m, p)| r.method == m && r.pattern == p)
        })
        .map(|r| format!("{} {}", r.method, r.pattern))
        .collect();
    assert!(
        stale.is_empty(),
        "ROUTES lists routes that no longer exist: {stale:?}"
    );
}
