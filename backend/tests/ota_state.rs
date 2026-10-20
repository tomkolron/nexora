//! One firmware build or update per device at a time, whichever client starts
//! it. Before this a second client (the website while the app was building)
//! saw nothing in progress and could start a build that raced the first one
//! to the device.

mod common;

use common::*;
use diesel::prelude::*;
use serde_json::{Value, json};

async fn device<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, who: &TestUser) -> String {
    let (s, body) = send(
        app,
        "POST",
        "/devices",
        As::Bearer(who),
        Some(&json!({"name": "Board"})),
    )
    .await;
    assert_eq!(s, 201, "create device: {body}");
    body["id"].as_str().unwrap().to_string()
}

fn start_build(ctx: &Ctx, user: &TestUser, device: &str) {
    diesel::sql_query(
        "INSERT INTO firmware_builds (id, user_id, device_id, version, status)
           VALUES ('running', ?, ?, '0.0.1', 'building')",
    )
    .bind::<diesel::sql_types::Text, _>(&user.id)
    .bind::<diesel::sql_types::Text, _>(device)
    .execute(&mut ctx.conn())
    .unwrap();
}

#[actix_web::test]
async fn a_second_build_is_refused_while_one_is_running() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let d = device(&app, &a).await;
    start_build(&ctx, &a, &d);

    let (s, body) = send(
        &app,
        "POST",
        &format!("/devices/{d}/ota/build"),
        As::Bearer(&a),
        Some(&json!({})),
    )
    .await;
    assert_eq!(s, 409, "{body}");
    assert_eq!(body["phase"], "building");
    let builds: i64 = diesel::sql_query("SELECT COUNT(*) AS n FROM firmware_builds")
        .get_result::<Count>(&mut ctx.conn())
        .unwrap()
        .n;
    assert_eq!(builds, 1, "the refused request must not queue a build");
}

#[actix_web::test]
async fn a_build_is_refused_while_the_device_is_updating() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let d = device(&app, &a).await;
    let (s, upload) = send(
        &app,
        "POST",
        &format!("/devices/{d}/ota/upload?version=1.0.0"),
        As::Bearer(&a),
        Some(&json!("bin")),
    )
    .await;
    assert_eq!(s, 200, "{upload}");
    let (s, _) = send(
        &app,
        "POST",
        &format!("/devices/{d}/ota"),
        As::Bearer(&a),
        Some(&json!({"build_id": upload["build_id"]})),
    )
    .await;
    assert_eq!(s, 200);

    let (s, body) = send(
        &app,
        "POST",
        &format!("/devices/{d}/ota/build"),
        As::Bearer(&a),
        Some(&json!({})),
    )
    .await;
    assert_eq!(s, 409, "{body}");
    assert_eq!(body["phase"], "deploying");
}

#[actix_web::test]
async fn another_users_running_build_does_not_block_or_leak() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let b = ctx.user("bob");
    let d = device(&app, &a).await;
    start_build(&ctx, &a, &d);

    let (s, body) = send(
        &app,
        "POST",
        &format!("/devices/{d}/ota/build"),
        As::Bearer(&b),
        Some(&json!({})),
    )
    .await;
    assert_eq!(
        s, 404,
        "bob must not learn alice's device is building: {body}"
    );
    assert_eq!(body.get("phase"), None::<&Value>);
}

#[derive(QueryableByName)]
struct Count {
    #[diesel(sql_type = diesel::sql_types::BigInt)]
    n: i64,
}
