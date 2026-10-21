//! Hiding rooms from the home page: a per-account list on /users/me.

mod common;

use common::*;
use serde_json::json;

#[actix_web::test]
async fn a_hidden_room_is_listed_on_the_account_until_shown_again() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let who = As::Bearer(&a);
    let (_, room) = send(&app, "POST", "/templates", who, Some(&json!({"name": "Workshop"}))).await;
    let room = room["id"].as_str().unwrap().to_string();
    let uri = format!("/templates/{room}/hidden");

    let (_, me) = send(&app, "GET", "/users/me", who, None).await;
    assert_eq!(me["hidden_room_ids"], json!([]));

    let (status, r) = send(&app, "PUT", &uri, who, Some(&json!({"hidden": true}))).await;
    assert_eq!(status, 200, "{r}");
    // Hiding twice keeps one entry.
    send(&app, "PUT", &uri, who, Some(&json!({"hidden": true}))).await;
    let (_, me) = send(&app, "GET", "/users/me", who, None).await;
    assert_eq!(me["hidden_room_ids"], json!([room]));

    send(&app, "PUT", &uri, who, Some(&json!({"hidden": false}))).await;
    let (_, me) = send(&app, "GET", "/users/me", who, None).await;
    assert_eq!(me["hidden_room_ids"], json!([]));

    // Someone else's room can't be hidden (or probed).
    let b = ctx.user("bob");
    let (status, _) = send(&app, "PUT", &uri, As::Bearer(&b), Some(&json!({"hidden": true}))).await;
    assert_eq!(status, 404);
}
