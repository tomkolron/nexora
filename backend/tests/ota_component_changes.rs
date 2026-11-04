//! A change made in the component editor (a new pin, active-low) reaches the
//! device with its next update, as settings: no firmware is built for it.

mod common;

use common::*;
use serde_json::json;

async fn set_pin<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, who: &TestUser, component: &str, config: &str) {
    let body = json!({
        "component_type": "toggle", "label": "relay", "topic_suffix": "relay", "cmd_suffix": "relay_cmd",
        "config": config, "grid_x": 0, "grid_y": 0, "grid_w": 1, "grid_h": 1,
    });
    let (s, r) = send(app, "PUT", &format!("/components/{component}"), As::Bearer(who), Some(&body)).await;
    assert!((200..300).contains(&s), "{s} {r}");
}

#[actix_web::test]
async fn pin_changes_reach_the_device_as_settings() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let u = ctx.user("olivia");
    let (_, room) = send(&app, "POST", "/templates", As::Bearer(&u), Some(&json!({"name": "Living"}))).await;
    let room = room["id"].as_str().unwrap().to_string();
    let (_, dev) = send(&app, "POST", "/devices", As::Bearer(&u), Some(&json!({"name": "Socket", "template_id": room}))).await;
    let device = dev["id"].as_str().unwrap().to_string();
    let (s, c) = send(
        &app,
        "POST",
        &format!("/templates/{room}/components"),
        As::Bearer(&u),
        Some(&json!({"component_type": "toggle", "label": "relay", "topic_suffix": "relay", "cmd_suffix": "relay_cmd", "config": "{\"pin\":4}"})),
    )
    .await;
    assert_eq!(s, 201, "{c}");
    let relay = c["id"].as_str().unwrap().to_string();

    let settings = || nexora::ota::web::device_settings(&mut ctx.conn(), &u.id, &device).unwrap();
    let before = settings();
    assert_eq!(before["components"], json!([{ "type": "toggle", "key": "relay", "pin": 4, "activeLow": false }]));

    set_pin(&app, &u, &relay, "{\"pin\":7,\"activeLow\":true}").await;
    let after = settings();
    assert_eq!(after["components"], json!([{ "type": "toggle", "key": "relay", "pin": 7, "activeLow": true }]));
    assert_ne!(
        nexora::ota::settings::rev(&before),
        nexora::ota::settings::rev(&after),
        "a new rev, so the device applies it"
    );
    // Nothing secret goes with them.
    let (_, login) = send(&app, "POST", &format!("/devices/{device}/login"), As::Bearer(&u), None).await;
    let text = after.to_string();
    assert!(!text.contains(login["secret"].as_str().unwrap()) && !text.contains(login["lan_key"].as_str().unwrap()));
}
