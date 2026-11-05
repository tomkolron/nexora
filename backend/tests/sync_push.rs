//! `/sync/push` from local-first clients: round trips, cross-user writes, and
//! the foreign-key cases that used to fail the whole push transaction (which
//! the client then retries forever, so nothing it changes reaches the server).

mod common;

use actix_web::body::MessageBody;
use common::*;
use serde_json::{Value, json};

fn room(id: &str, name: &str) -> Value {
    json!({"id": id, "name": name, "position": 0})
}

fn component(id: &str, room: &str, label: &str) -> Value {
    json!({"id": id, "template_id": room, "component_type": "toggle", "label": label,
           "topic_suffix": "lamp", "cmd_suffix": "lamp/cmd", "config": "{}",
           "grid_x": 0, "grid_y": 0, "grid_w": 2, "grid_h": 2})
}

async fn push<S: Svc<B>, B: MessageBody>(app: &S, who: &TestUser, body: Value) -> u16 {
    send(app, "POST", "/sync/push", As::Bearer(who), Some(&body))
        .await
        .0
}

async fn snapshot<S: Svc<B>, B: MessageBody>(app: &S, who: &TestUser) -> Value {
    let (status, json) = send(app, "GET", "/sync/snapshot", As::Bearer(who), None).await;
    assert_eq!(status, 200);
    json
}

fn ids(snapshot: &Value, key: &str) -> Vec<String> {
    snapshot[key]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap().to_string())
        .collect()
}

#[actix_web::test]
async fn pushed_rows_come_back_in_snapshot_and_changes() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");

    let status = push(&app, &a, json!({
        "templates": [room("r1", "Kitchen")],
        "components": [component("c1", "r1", "Lamp")],
        "devices": [{"id": "d1", "name": "ESP", "template_id": "r1"}],
        "commands": [{"id": "k1", "name": "Night", "icon": "moon", "color": "#000", "actions": "{}", "show_on_home": true}],
    })).await;
    assert_eq!(status, 200);

    let snap = snapshot(&app, &a).await;
    assert_eq!(ids(&snap, "templates"), ["r1"]);
    assert_eq!(ids(&snap, "components"), ["c1"]);
    assert_eq!(ids(&snap, "devices"), ["d1"]);
    assert_eq!(ids(&snap, "commands"), ["k1"]);

    let (status, changes) = send(
        &app,
        "GET",
        "/sync/changes?since=2000-01-01T00:00:00Z",
        As::Bearer(&a),
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(ids(&changes, "templates"), ["r1"]);
    assert_eq!(ids(&changes, "devices"), ["d1"]);
}

#[actix_web::test]
async fn a_push_cannot_add_components_to_another_users_room() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let b = ctx.user("bob");
    assert_eq!(
        push(&app, &a, json!({"templates": [room("ra", "A")]})).await,
        200
    );

    // B uses a brand-new component id but points it at A's room.
    assert_eq!(
        push(
            &app,
            &b,
            json!({"components": [component("evil", "ra", "injected")]})
        )
        .await,
        200
    );

    assert!(ids(&snapshot(&app, &a).await, "components").is_empty());
    assert!(ids(&snapshot(&app, &b).await, "components").is_empty());
}

#[actix_web::test]
async fn a_push_cannot_move_its_device_into_another_users_room() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let b = ctx.user("bob");
    assert_eq!(
        push(&app, &a, json!({"templates": [room("ra", "A")]})).await,
        200
    );
    assert_eq!(
        push(
            &app,
            &b,
            json!({"devices": [{"id": "db", "name": "B", "template_id": "ra"}]})
        )
        .await,
        200
    );

    let devices = &snapshot(&app, &b).await["devices"];
    assert_eq!(
        devices[0]["template_id"],
        Value::Null,
        "B's device was placed in A's room"
    );

    // And A can still delete the room afterwards.
    assert_eq!(
        push(
            &app,
            &a,
            json!({"deletes": [{"kind": "templates", "id": "ra"}]})
        )
        .await,
        200
    );
    assert!(ids(&snapshot(&app, &a).await, "templates").is_empty());
}

/// Regression: a device that ever had an OTA build or a chosen board has
/// rows in firmware_builds / device_sketch that reference it without ON
/// DELETE. Deleting it must still work, over HTTP and over sync.
#[actix_web::test]
async fn devices_with_ota_history_can_be_deleted() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    assert_eq!(
        push(
            &app,
            &a,
            json!({"templates": [room("r1", "Kitchen")],
        "devices": [{"id": "d1", "name": "one", "template_id": "r1"},
                    {"id": "d2", "name": "two", "template_id": "r1"}]})
        )
        .await,
        200
    );

    for d in ["d1", "d2"] {
        let (s, _) = send(
            &app,
            "PUT",
            &format!("/devices/{d}/board"),
            As::Bearer(&a),
            Some(&json!({"board": "c3_supermini"})),
        )
        .await;
        assert_eq!(s, 200);
        let (s, _) = send(
            &app,
            "POST",
            &format!("/devices/{d}/ota/upload?version=1.0.0"),
            As::Bearer(&a),
            Some(&json!("esp32-image:bin")),
        )
        .await;
        assert_eq!(s, 200);
    }

    let (status, _) = send(&app, "DELETE", "/devices/d1", As::Bearer(&a), None).await;
    assert_eq!(status, 204);
    assert_eq!(
        push(
            &app,
            &a,
            json!({"deletes": [{"kind": "devices", "id": "d2"}]})
        )
        .await,
        200
    );
    assert!(ids(&snapshot(&app, &a).await, "devices").is_empty());
}

/// Regression: a device naming a room that no longer exists (deleted on
/// another client) is kept, unassigned, instead of failing the push.
#[actix_web::test]
async fn a_device_naming_a_missing_room_is_kept_unassigned() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    assert_eq!(
        push(
            &app,
            &a,
            json!({"devices": [{"id": "d1", "name": "x", "template_id": "gone"}]})
        )
        .await,
        200
    );
    let snap = snapshot(&app, &a).await;
    assert_eq!(ids(&snap, "devices"), ["d1"]);
    assert_eq!(snap["devices"][0]["template_id"], Value::Null);
}

/// Regression: deleting a room that still has devices and integration
/// devices in it unassigns them instead of failing on the foreign key.
#[actix_web::test]
async fn deleting_an_occupied_room_unassigns_its_devices() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    assert_eq!(
        push(
            &app,
            &a,
            json!({"templates": [room("r1", "Kitchen")],
        "devices": [{"id": "d1", "name": "x", "template_id": "r1"}]})
        )
        .await,
        200
    );
    {
        let conn = &mut ctx.conn();
        nexora::integrations::db::create_integration(conn, "i1", &a.id, "hue", "Hue", "{}")
            .unwrap();
        nexora::integrations::db::upsert_integration_device(conn, "i1", "bulb", "Bulb", "light")
            .unwrap();
        nexora::integrations::db::assign_device_room(conn, "i1", "bulb", Some("r1")).unwrap();
    }

    assert_eq!(
        push(
            &app,
            &a,
            json!({"deletes": [{"kind": "templates", "id": "r1"}]})
        )
        .await,
        200
    );

    let snap = snapshot(&app, &a).await;
    assert!(ids(&snap, "templates").is_empty());
    assert_eq!(snap["devices"][0]["template_id"], Value::Null);
    let (_, devices) = send(
        &app,
        "GET",
        "/integrations/i1/devices",
        As::Bearer(&a),
        None,
    )
    .await;
    assert_eq!(devices[0]["room_id"], Value::Null);
}

/// A rejected row in one batch must not take the rest of the batch down.
#[actix_web::test]
async fn foreign_rows_in_a_batch_do_not_block_the_users_own_rows() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let b = ctx.user("bob");
    assert_eq!(
        push(&app, &a, json!({"templates": [room("ra", "A")]})).await,
        200
    );

    let status = push(
        &app,
        &b,
        json!({
            "templates": [room("ra", "stolen"), room("rb", "B")],
            "components": [component("cb", "rb", "B lamp")],
        }),
    )
    .await;
    assert_eq!(status, 200);

    let b_snap = snapshot(&app, &b).await;
    assert_eq!(ids(&b_snap, "templates"), ["rb"]);
    assert_eq!(ids(&b_snap, "components"), ["cb"]);
    assert_eq!(snapshot(&app, &a).await["templates"][0]["name"], "A");
}
