//! Units we sell: registering them in the factory panel, and setting one up
//! from the setup code on its QR label.

mod common;

use common::*;
use serde_json::{Value, json};

/// Registers a unit in the factory panel, as the app admin.
async fn factory<S: Svc<B>, B: actix_web::body::MessageBody>(ctx: &Ctx, app: &S, body: Value) -> (u16, Value) {
    send(app, "POST", "/admin/units", As::Bearer(&ctx.app_admin()), Some(&body)).await
}

/// Registers a unit and returns its printed setup code.
async fn make_unit<S: Svc<B>, B: actix_web::body::MessageBody>(ctx: &Ctx, app: &S, model: &str, mac: &str) -> String {
    let (status, body) = factory(ctx, app, json!({"model": model, "mac": mac})).await;
    assert_eq!(status, 201, "{body}");
    body["code"].as_str().unwrap().to_string()
}

async fn claim<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, who: &TestUser, body: Value) -> (u16, Value) {
    send(app, "POST", "/units/claim", As::Bearer(who), Some(&body)).await
}

async fn lookup<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, code: &str) -> (u16, Value) {
    send(app, "POST", "/units/lookup", As::Anonymous, Some(&json!({"code": code}))).await
}

async fn components<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, who: &TestUser, room: &str) -> Vec<Value> {
    let (status, body) = send(app, "GET", &format!("/templates/{room}"), As::Bearer(who), None).await;
    assert_eq!(status, 200, "{body}");
    body["components"].as_array().cloned().unwrap_or_default()
}

/// Invites `who` into `owner`'s home with `role` and accepts with the
/// emailed link.
async fn join<S: Svc<B>, B: actix_web::body::MessageBody>(ctx: &Ctx, app: &S, owner: &TestUser, who: &TestUser, role: &str) {
    let email = send(app, "GET", "/users/me", As::Bearer(who), None).await.1["email"].as_str().unwrap().to_string();
    let (status, inv) =
        send(app, "POST", "/home/invites", As::Bearer(owner), Some(&json!({"role": role, "email": email}))).await;
    assert_eq!(status, 201, "{inv}");
    let token = ctx.invite_token(&email).expect("invite emailed");
    let (status, body) = send(app, "POST", &format!("/invites/{token}/accept"), As::Bearer(who), None).await;
    assert_eq!(status, 200, "{body}");
}

#[actix_web::test]
async fn factory_registers_units_and_prints_a_setup_link() {
    let ctx = Ctx::new();
    let app = app!(ctx);

    let (status, body) = factory(&ctx, &app, json!({"model": "smart_socket", "mac": "aa:bb:cc:dd:ee:0f"})).await;
    assert_eq!(status, 201, "{body}");
    assert_eq!(body["serial"], "AABBCCDDEE0F");
    assert_eq!(body["ble_name"], "Nexora DDEE0F");
    let code = body["code"].as_str().unwrap();
    assert_eq!(code.len(), 14, "printed as XXXX-XXXX-XXXX");
    let url = body["setup_url"].as_str().unwrap();
    assert!(url.starts_with("http://localhost:3000/setup?c="), "{url}");
    assert!(!url.contains('-'), "the link carries the bare code");

    // Anyone holding the label can see what it is, not who has it.
    let (status, info) = lookup(&app, code).await;
    assert_eq!(status, 200, "{info}");
    assert_eq!(
        info,
        json!({"model": "smart_socket", "name": "Smart Socket", "ble_name": "Nexora DDEE0F", "claimed": false, "in_your_home": false})
    );
    // Typed loosely off the label.
    let (status, _) = lookup(&app, &code.to_lowercase().replace('-', " ")).await;
    assert_eq!(status, 200);
}

#[actix_web::test]
async fn the_factory_panel_is_for_app_admins_and_known_inputs() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let unit = json!({"model": "smart_socket", "mac": "AABBCCDDEEFF"});
    // Everyone else: it isn't there.
    assert_eq!(send(&app, "POST", "/admin/units", As::Anonymous, Some(&unit)).await.0, 404);
    let ann = ctx.user("ann");
    assert_eq!(send(&app, "POST", "/admin/units", As::Bearer(&ann), Some(&unit)).await.0, 404);
    assert_eq!(send(&app, "GET", "/admin/products", As::Bearer(&ann), None).await.0, 404);
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&ann), None).await;
    assert_eq!(me["app_admin"], false);
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&ctx.app_admin()), None).await;
    assert_eq!(me["app_admin"], true);

    let (status, body) = factory(&ctx, &app, json!({"model": "toaster", "mac": "AABBCCDDEEFF"})).await;
    assert_eq!(status, 400, "{body}");
    assert_eq!(factory(&ctx, &app, json!({"model": "smart_socket", "mac": "AABBCC"})).await.0, 400);
    let (_, models) = send(&app, "GET", "/admin/products", As::Bearer(&ctx.app_admin()), None).await;
    let socket = models.as_array().unwrap().iter().find(|m| m["id"] == "smart_socket").unwrap().clone();
    assert_eq!(socket["board"]["offsets"]["app"], "0x10000");
    assert_eq!(socket["components"][0]["key"], "power");
}

#[actix_web::test]
async fn a_unit_built_with_its_own_pins_is_laid_out_with_them() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    // Pins are checked: real GPIOs for the chip, this model's parts, none shared.
    for (pins, why) in [
        (json!({"power": 30}), "no GPIO 30 on a C3"),
        (json!({"level": 5}), "the socket has no dimmer"),
        (json!({"power": 8}), "the LED is on 8"),
    ] {
        let (status, body) = factory(&ctx, &app, json!({"model": "smart_socket", "mac": "AABBCCDDEE01", "pins": pins})).await;
        assert_eq!(status, 400, "{why}: {body}");
    }
    let dimmer_low = json!({"model": "smart_dimmer", "mac": "AABBCCDDEE02", "active_low": {"level": true}});
    assert_eq!(factory(&ctx, &app, dimmer_low).await.0, 400, "a dimmer has no polarity");
    let (status, body) = factory(
        &ctx,
        &app,
        json!({"model": "smart_socket", "mac": "AABBCCDDEE01", "pins": {"power": 5, "led": 3}, "active_low": {"power": true, "led": false}}),
    )
    .await;
    assert_eq!(status, 201, "{body}");
    assert_eq!(body["pins"], json!({"power": 5, "led": 3}));
    assert_eq!(body["active_low"], json!({"power": true, "led": false}));
    let (status, added) = claim(&app, &ann, json!({"code": body["code"], "room_name": "Hall"})).await;
    assert_eq!(status, 201, "{added}");
    let room = added["room"]["id"].as_str().unwrap();
    let parts = components(&app, &ann, room).await;
    let cfg: Value = serde_json::from_str(parts[0]["config"].as_str().unwrap()).unwrap();
    assert_eq!(cfg["pin"], 5, "{cfg}");
    assert_eq!(cfg["activeLow"], true, "{cfg}");
}

#[actix_web::test]
async fn claiming_adds_the_device_and_its_tile_to_a_room() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let code = make_unit(&ctx, &app, "smart_dimmer", "AABBCCDDEE01").await;

    let (status, body) = claim(&app, &ann, json!({"code": code, "room_name": "Living room", "name": "Floor lamp"})).await;
    assert_eq!(status, 201, "{body}");
    assert_eq!(body["created"], true);
    assert_eq!(body["ble_name"], "Nexora DDEE01");
    assert_eq!(body["room"]["name"], "Living room");
    assert_eq!(body["device"]["name"], "Floor lamp");
    let device = body["device"]["id"].as_str().unwrap();
    let room = body["room"]["id"].as_str().unwrap();
    assert_eq!(body["device"]["template_id"], room);

    let comps = components(&app, &ann, room).await;
    assert_eq!(comps.len(), 1);
    let c = &comps[0];
    assert_eq!(c["component_type"], "dimmer");
    assert_eq!(c["label"], "Floor lamp");
    assert_eq!(c["topic_suffix"], "level", "the key the factory firmware uses");
    assert_eq!(c["cmd_suffix"], "level_cmd");
    let cfg: Value = serde_json::from_str(c["config"].as_str().unwrap()).unwrap();
    assert_eq!(cfg["deviceId"], device, "tied to this unit, not the room's first device");

    let (_, info) = lookup(&app, &code).await;
    assert_eq!(info["claimed"], true);

    // Running setup again (say, for new Wi-Fi) finds the same device.
    let (status, again) = claim(&app, &ann, json!({"code": code, "room_name": "Elsewhere"})).await;
    assert_eq!(status, 200, "{again}");
    assert_eq!(again["created"], false);
    assert_eq!(again["device"]["id"], device);
    assert_eq!(again["room"]["id"], room);
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&ann), None).await;
    assert_eq!(rooms.as_array().unwrap().len(), 1, "no second room made");
    // …and needs no room at all.
    let (status, again) = claim(&app, &ann, json!({"code": code})).await;
    assert_eq!(status, 200, "{again}");
    assert_eq!(again["device"]["id"], device);
}

#[actix_web::test]
async fn units_join_an_existing_room_below_whats_there() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let (_, room) = send(&app, "POST", "/templates", As::Bearer(&ann), Some(&json!({"name": "Kitchen"}))).await;
    let room = room["id"].as_str().unwrap();

    let a = make_unit(&ctx, &app, "smart_socket", "AABBCCDDEE01").await;
    let b = make_unit(&ctx, &app, "smart_socket", "AABBCCDDEE02").await;
    let (status, first) = claim(&app, &ann, json!({"code": a, "room_id": room})).await;
    assert_eq!(status, 201, "{first}");
    assert_eq!(first["device"]["name"], "Smart Socket", "named after the product by default");
    let (status, second) = claim(&app, &ann, json!({"code": b, "room_id": room, "name": "Kettle"})).await;
    assert_eq!(status, 201, "{second}");

    let comps = components(&app, &ann, room).await;
    assert_eq!(comps.len(), 2);
    let ys: Vec<i64> = comps.iter().map(|c| c["grid_y"].as_i64().unwrap()).collect();
    assert_ne!(ys[0], ys[1], "stacked, not on top of each other");
    let owners: Vec<String> = comps
        .iter()
        .map(|c| serde_json::from_str::<Value>(c["config"].as_str().unwrap()).unwrap()["deviceId"].as_str().unwrap().to_string())
        .collect();
    assert!(owners.contains(&first["device"]["id"].as_str().unwrap().to_string()));
    assert!(owners.contains(&second["device"]["id"].as_str().unwrap().to_string()));

    // A room of someone else's home isn't a choice.
    let bob = ctx.user("bob");
    let c = make_unit(&ctx, &app, "smart_socket", "AABBCCDDEE03").await;
    let (status, _) = claim(&app, &bob, json!({"code": c, "room_id": room})).await;
    assert_eq!(status, 400);
    let (status, _) = claim(&app, &bob, json!({"code": c})).await;
    assert_eq!(status, 400, "a room is required");
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&bob), None).await;
    assert!(rooms.as_array().unwrap().is_empty());
}

#[actix_web::test]
async fn a_unit_belongs_to_one_home_until_it_is_decommissioned() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let bob = ctx.user("bob");
    let code = make_unit(&ctx, &app, "smart_socket", "AABBCCDDEE01").await;

    let (_, mine) = claim(&app, &ann, json!({"code": code, "room_name": "Hall"})).await;
    let device = mine["device"]["id"].as_str().unwrap().to_string();

    let (_, theirs) = send(&app, "POST", "/units/lookup", As::Bearer(&bob), Some(&json!({"code": code}))).await;
    assert_eq!((theirs["claimed"].clone(), theirs["in_your_home"].clone()), (json!(true), json!(false)));
    let (_, ours) = send(&app, "POST", "/units/lookup", As::Bearer(&ann), Some(&json!({"code": code}))).await;
    assert_eq!(ours["in_your_home"], true);

    let (status, body) = claim(&app, &bob, json!({"code": code, "room_name": "Mine now"})).await;
    assert_eq!(status, 409, "{body}");
    assert_eq!(body["error"], "claimed_elsewhere");
    assert!(!body.to_string().contains(&device), "says nothing about the other home");
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&bob), None).await;
    assert!(rooms.as_array().unwrap().is_empty(), "nothing half-made");

    // Deleting the device doesn't free it: only Ann decommissioning it does.
    let (status, _) = send(&app, "DELETE", &format!("/devices/{device}"), As::Bearer(&ann), None).await;
    assert_eq!(status, 204);
    assert_eq!(lookup(&app, &code).await.1["claimed"], true);
    let (status, _) = claim(&app, &bob, json!({"code": code, "room_name": "Mine now"})).await;
    assert_eq!(status, 409, "a deleted device is still Ann's unit");
    // Ann can add it back to her home.
    let (status, again) = claim(&app, &ann, json!({"code": code, "room_name": "Hall"})).await;
    assert_eq!(status, 201, "{again}");
    let device = again["device"]["id"].as_str().unwrap().to_string();

    let (status, _) = send(&app, "POST", &format!("/devices/{device}/decommission"), As::Bearer(&bob), None).await;
    assert_eq!(status, 404, "only her home can decommission it");
    assert_eq!(claim(&app, &bob, json!({"code": code, "room_name": "Mine now"})).await.0, 409);

    let (status, _) = send(&app, "POST", &format!("/devices/{device}/decommission"), As::Bearer(&ann), None).await;
    assert_eq!(status, 204);
    let (_, info) = lookup(&app, &code).await;
    assert_eq!(info["claimed"], false);
    let (status, body) = claim(&app, &bob, json!({"code": code, "room_name": "Mine now"})).await;
    assert_eq!(status, 201, "{body}");
}

#[actix_web::test]
async fn admins_add_units_to_the_shared_home_and_others_cant() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let admin = ctx.user("adam");
    let member = ctx.user("max");
    join(&ctx, &app, &owner, &admin, "admin").await;
    join(&ctx, &app, &owner, &member, "member").await;
    let code = make_unit(&ctx, &app, "smart_socket", "AABBCCDDEE01").await;

    let (status, body) = claim(&app, &member, json!({"code": code, "room_name": "Den"})).await;
    assert_eq!(status, 403, "{body}");

    let (status, body) = claim(&app, &admin, json!({"code": code, "room_name": "Den"})).await;
    assert_eq!(status, 201, "{body}");
    assert_eq!(body["device"]["user_id"], owner.id, "it's the owner's home");
    let (_, devices) = send(&app, "GET", "/devices", As::Bearer(&owner), None).await;
    assert_eq!(devices.as_array().unwrap().len(), 1);
}

#[actix_web::test]
async fn wrong_codes_are_throttled() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let code = make_unit(&ctx, &app, "smart_socket", "AABBCCDDEE01").await;

    for _ in 0..10 {
        let (status, body) = lookup(&app, "ZZZZ-ZZZZ-ZZZZ").await;
        assert_eq!(status, 404);
        assert_eq!(body["error"], "unknown_code");
    }
    let (status, _) = lookup(&app, "not a code").await;
    assert_eq!(status, 429);
    let (status, _) = lookup(&app, &code).await;
    assert_eq!(status, 429, "locked out, even with a right code");
}

#[actix_web::test]
async fn a_right_code_does_not_reset_the_wrong_ones() {
    // Otherwise anyone holding one label could guess forever: 9 wrong, their
    // own code, 9 more wrong, and so on.
    let ctx = Ctx::new();
    let app = app!(ctx);
    let code = make_unit(&ctx, &app, "smart_socket", "AABBCCDDEE01").await;
    for _ in 0..9 {
        assert_eq!(lookup(&app, "ZZZZ-ZZZZ-ZZZZ").await.0, 404);
    }
    assert_eq!(lookup(&app, &code).await.0, 200);
    assert_eq!(lookup(&app, "ZZZZ-ZZZZ-ZZZY").await.0, 404, "the tenth wrong code");
    assert_eq!(lookup(&app, "ZZZZ-ZZZZ-ZZZX").await.0, 429);
}

#[actix_web::test]
async fn someone_whose_home_owns_a_unit_cannot_join_another_home() {
    // Their unit stays bound to their own home until decommissioned; in
    // someone else's home they could neither add it back nor release it.
    let ctx = Ctx::new();
    let app = app!(ctx);
    let (ann, bob) = (ctx.user("ann"), ctx.user("bob"));
    let code = make_unit(&ctx, &app, "smart_socket", "AABBCCDDEE01").await;
    let (status, body) = claim(&app, &ann, json!({"code": code, "room_name": "Hall"})).await;
    assert_eq!(status, 201, "{body}");
    let device = body["device"]["id"].as_str().unwrap().to_string();
    let room = body["device"]["template_id"].as_str().unwrap().to_string();
    send(&app, "DELETE", &format!("/devices/{device}"), As::Bearer(&ann), None).await;
    send(&app, "DELETE", &format!("/templates/{room}"), As::Bearer(&ann), None).await;

    let (status, inv) = send(&app, "POST", "/home/invites", As::Bearer(&bob), Some(&json!({"role": "admin", "email": "ann@example.com"}))).await;
    assert_eq!(status, 201, "{inv}");
    let token = ctx.invite_token("ann@example.com").unwrap();
    let (status, body) = send(&app, "POST", &format!("/invites/{token}/accept"), As::Bearer(&ann), None).await;
    assert_eq!((status, body["error"].as_str()), (409, Some("has_own_home")), "{body}");
}

#[actix_web::test]
async fn re_registering_issues_a_new_code() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let old = make_unit(&ctx, &app, "smart_socket", "AABBCCDDEE01").await;

    let (status, body) = factory(&ctx, &app, json!({"model": "smart_dimmer", "mac": "AABBCCDDEE01"})).await;
    assert_eq!(status, 200, "{body}");
    let new = body["code"].as_str().unwrap().to_string();
    assert_ne!(old, new);
    assert_eq!(lookup(&app, &old).await.0, 404, "the old label stops working");
    assert_eq!(lookup(&app, &new).await.1["model"], "smart_dimmer");

    // A unit in someone's home is only taken back on purpose.
    claim(&app, &ann, json!({"code": new, "room_name": "Hall"})).await;
    let (status, _) = factory(&ctx, &app, json!({"model": "smart_dimmer", "mac": "AABBCCDDEE01"})).await;
    assert_eq!(status, 409);
    let (_, devices) = send(&app, "GET", "/devices", As::Bearer(&ann), None).await;
    let id = devices[0]["id"].as_str().unwrap().to_string();
    send(&app, "DELETE", &format!("/devices/{id}"), As::Bearer(&ann), None).await;
    let (status, _) = factory(&ctx, &app, json!({"model": "smart_dimmer", "mac": "AABBCCDDEE01"})).await;
    assert_eq!(status, 409, "still Ann's after deleting the device");
    let (status, body) = factory(&ctx, &app, json!({"model": "smart_dimmer", "mac": "AABBCCDDEE01", "force": true})).await;
    assert_eq!(status, 200);
    assert_eq!(lookup(&app, body["code"].as_str().unwrap()).await.1["claimed"], false);
}

/// The factory firmware registers the same components the backend lays out
/// on a claim: `NEXORA_PRODUCT_*` build flags in firmware/platformio.ini.
#[test]
fn factory_firmware_matches_the_catalog() {
    let ini = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../firmware/platformio.ini")).unwrap();
    for m in nexora::products::catalog() {
        let header = format!("[env:{}]", m.pio_env);
        let start = ini.find(&header).unwrap_or_else(|| panic!("{header} missing from platformio.ini"));
        let env = &ini[start + header.len()..];
        let env = &env[..env.find("\n[").unwrap_or(env.len())];
        let flag = |name: &str| -> Option<String> {
            let needle = format!("-D{name}=");
            let at = env.find(&needle)? + needle.len();
            Some(env[at..].split_whitespace().next()?.trim_matches('"').trim_matches('\\').trim_matches('"').to_string())
        };
        assert_eq!(m.components.len(), 1, "factory firmware drives one component per product");
        let part = &m.components[0];
        assert_eq!(flag("NEXORA_PRODUCT_TYPE").as_deref(), Some(part.kind.as_str()), "{}: type", m.id);
        assert_eq!(flag("NEXORA_PRODUCT_KEY").as_deref(), Some(part.key.as_str()), "{}: key", m.id);
        assert_eq!(flag("NEXORA_PRODUCT_PIN").as_deref(), Some(part.pin.to_string().as_str()), "{}: pin", m.id);
        if part.kind == "toggle" {
            let low = if part.active_low { "1" } else { "0" };
            assert_eq!(flag("NEXORA_PRODUCT_ACTIVE_LOW").as_deref(), Some(low), "{}: activeLow", m.id);
        }
        assert_eq!(flag("NEXORA_PRODUCT_MODEL").as_deref(), Some(m.id.as_str()), "{}: model", m.id);
    }
}

#[actix_web::test]
async fn its_owner_can_build_a_units_firmware_and_it_stays_pinned() {
    // Owners extend their units (extra sensors, lights): they rebuild them
    // like any device, and the build keeps the unit's board, LED and the
    // pinned roots its factory firmware had.
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let (_, body) = factory(
        &ctx,
        &app,
        json!({"model": "smart_socket", "mac": "AABBCCDDEE01", "pins": {"led": 3}, "active_low": {"led": false}}),
    )
    .await;
    let (_, added) = claim(&app, &ann, json!({"code": body["code"], "room_name": "Hall"})).await;
    let device = added["device"]["id"].as_str().unwrap();
    let (status, sketch) = send(&app, "GET", &format!("/devices/{device}/sketch"), As::Bearer(&ann), None).await;
    assert_eq!(status, 200, "{sketch}");
    let source = sketch["source"].as_str().unwrap_or_default().to_string();
    let text = if source.is_empty() { sketch.to_string() } else { source };
    assert!(text.contains("nexora_roots.h") && text.contains("NEXORA_ROOT_CAS"), "pinned roots");
    assert!(text.contains(".statusLedPin = 3") && text.contains(".statusLedActiveLow = false"), "its LED");
    assert_eq!(sketch["board"], "c3_supermini", "its board");
}
