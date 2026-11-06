//! Deleting an account: alone, as a member, and as the owner of a shared
//! home (hand it over, or delete it for everyone).

mod common;

use common::*;
use serde_json::{Value, json};

async fn email_of<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, who: &TestUser) -> String {
    send(app, "GET", "/users/me", As::Bearer(who), None).await.1["email"]
        .as_str()
        .unwrap()
        .to_string()
}

async fn join<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    owner: &TestUser,
    who: &TestUser,
    role: &str,
) {
    let email = email_of(app, who).await;
    let (status, inv) = send(
        app,
        "POST",
        "/home/invites",
        As::Bearer(owner),
        Some(&json!({"role": role, "email": email})),
    )
    .await;
    assert_eq!(status, 201, "{inv}");
    let token = inv["token"].as_str().unwrap();
    let (status, body) = send(
        app,
        "POST",
        &format!("/invites/{token}/accept"),
        As::Bearer(who),
        None,
    )
    .await;
    assert_eq!(status, 200, "{body}");
}

async fn room<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    who: &TestUser,
    name: &str,
) -> String {
    let (status, r) = send(
        app,
        "POST",
        "/templates",
        As::Bearer(who),
        Some(&json!({"name": name})),
    )
    .await;
    assert_eq!(status, 201, "{r}");
    r["id"].as_str().unwrap().to_string()
}

async fn device<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    who: &TestUser,
    room: &str,
) -> String {
    let (status, d) = send(
        app,
        "POST",
        "/devices",
        As::Bearer(who),
        Some(&json!({"name": "Hall ESP", "template_id": room})),
    )
    .await;
    assert_eq!(status, 201, "{d}");
    d["id"].as_str().unwrap().to_string()
}

async fn delete<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    who: &TestUser,
    body: Value,
) -> (u16, Value) {
    send(
        app,
        "POST",
        "/users/me/delete",
        As::Bearer(who),
        Some(&body),
    )
    .await
}

async fn mqtt_login<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    who: &TestUser,
    clientid: &str,
) -> u16 {
    let body = json!({"username": who.id, "password": who.mqtt_secret, "clientid": clientid});
    send(app, "POST", "/mqtt/auth", As::Anonymous, Some(&body))
        .await
        .0
}

fn count(ctx: &Ctx, sql: &str, id: &str) -> i64 {
    use diesel::prelude::*;
    #[derive(QueryableByName)]
    struct N {
        #[diesel(sql_type = diesel::sql_types::BigInt)]
        n: i64,
    }
    diesel::sql_query(sql)
        .bind::<diesel::sql_types::Text, _>(id)
        .get_result::<N>(&mut ctx.conn())
        .unwrap()
        .n
}

#[actix_web::test]
async fn deleting_an_account_alone_removes_everything() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let hall = room(&app, &ann, "Hall").await;
    let esp = device(&app, &ann, &hall).await;
    let now = chrono::Utc::now().naive_utc();
    nexora::devices::logs::record(&mut ctx.conn(), &ann.id, &esp, "boot", now).unwrap();
    let (status, _) = send(
        &app,
        "POST",
        "/commands",
        As::Bearer(&ann),
        Some(&json!({"name": "Night", "icon": "moon", "color": "#8888ff", "actions": "[]"})),
    )
    .await;
    assert!(status == 201 || status == 200, "{status}");

    let (status, plan) = send(&app, "GET", "/users/me/deletion", As::Bearer(&ann), None).await;
    assert_eq!(status, 200);
    assert_eq!(plan["homes"], json!([]), "nobody else to decide for");
    assert_eq!(plan["needs_password"], false);

    let (status, body) = delete(&app, &ann, json!({})).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(
        send(&app, "GET", "/users/me", As::Bearer(&ann), None)
            .await
            .0,
        401
    );
    assert_eq!(mqtt_login(&app, &ann, &esp).await, 401);
    for (table, col) in [
        ("users", "id"),
        ("templates", "user_id"),
        ("managed_devices", "user_id"),
        ("commands", "user_id"),
        ("device_logs", "home_id"),
    ] {
        assert_eq!(
            count(
                &ctx,
                &format!("SELECT COUNT(*) AS n FROM {table} WHERE {col} = ?"),
                &ann.id
            ),
            0,
            "{table}"
        );
    }
    // The email is free for a new account.
    let again = ctx.user("ann");
    assert_eq!(
        send(&app, "GET", "/users/me", As::Bearer(&again), None)
            .await
            .0,
        200
    );
}

#[actix_web::test]
async fn a_sold_unit_is_released_when_its_home_is_deleted() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let (status, unit) = send(
        &app,
        "POST",
        "/admin/units",
        As::Bearer(&ctx.app_admin()),
        Some(&json!({"model": "smart_socket", "mac": "AABBCCDDEE01"})),
    )
    .await;
    assert_eq!(status, 201, "{unit}");
    let code = unit["code"].as_str().unwrap();
    let (status, body) = send(
        &app,
        "POST",
        "/units/claim",
        As::Bearer(&ann),
        Some(&json!({"code": code, "room_name": "Hall"})),
    )
    .await;
    assert_eq!(status, 201, "{body}");

    assert_eq!(delete(&app, &ann, json!({})).await.0, 200);
    let (_, info) = send(
        &app,
        "POST",
        "/units/lookup",
        As::Anonymous,
        Some(&json!({"code": code})),
    )
    .await;
    assert_eq!(info["claimed"], false, "free for its next owner");
    assert_eq!(
        count(
            &ctx,
            "SELECT COUNT(*) AS n FROM device_logins WHERE home_id = ?",
            &ann.id
        ),
        0
    );
}

#[actix_web::test]
async fn an_owner_of_a_shared_home_must_choose_what_happens_to_it() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let olivia = ctx.user("olivia");
    let dana = ctx.user("dana");
    join(&app, &olivia, &dana, "member").await;

    let (_, plan) = send(&app, "GET", "/users/me/deletion", As::Bearer(&olivia), None).await;
    assert_eq!(plan["homes"][0]["home_id"], olivia.id);
    assert_eq!(plan["homes"][0]["name"], "olivia's Home");
    assert_eq!(plan["homes"][0]["members"][0]["user_id"], dana.id);

    let (status, body) = delete(&app, &olivia, json!({})).await;
    assert_eq!(
        (status, body["error"].as_str()),
        (400, Some("choice_needed"))
    );
    let eve = ctx.user("eve");
    let (status, _) = delete(
        &app,
        &olivia,
        json!({"homes": {olivia.id.clone(): {"action": "transfer", "to": eve.id}}}),
    )
    .await;
    assert_eq!(status, 400, "only to someone in the home");
    assert_eq!(
        send(&app, "GET", "/users/me", As::Bearer(&olivia), None)
            .await
            .0,
        200,
        "nothing changed"
    );
}

#[actix_web::test]
async fn handing_the_home_over_keeps_it_working_for_the_new_owner() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let olivia = ctx.user("olivia");
    let dana = ctx.user("dana");
    let sam = ctx.user("sam");
    let hall = room(&app, &olivia, "Hall").await;
    let esp = device(&app, &olivia, &hall).await;
    join(&app, &olivia, &dana, "guest").await;
    join(&app, &olivia, &sam, "admin").await;

    let choice = json!({"homes": {olivia.id.clone(): {"action": "transfer", "to": dana.id}}});
    let (status, body) = delete(&app, &olivia, choice).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(
        send(&app, "GET", "/users/me", As::Bearer(&olivia), None)
            .await
            .0,
        401
    );

    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&dana), None).await;
    assert_eq!(me["home"]["id"], olivia.id, "same home, same topics");
    assert_eq!(me["home"]["role"], "owner");
    assert_eq!(me["home"]["owner_name"], "dana");
    assert_eq!(
        me["home"]["restricted"], false,
        "a guest's limits don't follow them"
    );
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&dana), None).await;
    assert_eq!(rooms[0]["id"], hall);
    assert_eq!(
        room(&app, &dana, "Porch").await.len(),
        36,
        "can manage the home"
    );

    let (_, people) = send(&app, "GET", "/home/members", As::Bearer(&sam), None).await;
    let members = people["members"].as_array().unwrap();
    assert_eq!(people["name"], "dana's Home");
    assert_eq!(members.len(), 2, "the old owner is gone: {people}");
    assert_eq!(
        (members[0]["user_id"].as_str(), members[0]["role"].as_str()),
        (Some(dana.id.as_str()), Some("owner"))
    );

    // An admin can't demote or remove the new owner; the owner can't leave.
    let (status, _) = send(
        &app,
        "PUT",
        &format!("/home/members/{}", dana.id),
        As::Bearer(&sam),
        Some(&json!({"role": "guest"})),
    )
    .await;
    assert_eq!(status, 403);
    assert_eq!(
        send(
            &app,
            "DELETE",
            &format!("/home/members/{}", dana.id),
            As::Bearer(&sam),
            None
        )
        .await
        .0,
        403
    );
    assert_eq!(
        send(&app, "DELETE", "/home/members/me", As::Bearer(&dana), None)
            .await
            .0,
        403
    );

    // The old owner's login now only works for the home's own devices.
    assert_eq!(mqtt_login(&app, &olivia, "olivias-phone").await, 401);
    assert_eq!(mqtt_login(&app, &olivia, &esp).await, 200);

    // The old owner's details are gone; their email is free.
    assert_eq!(
        count(
            &ctx,
            "SELECT COUNT(*) AS n FROM users WHERE id = ? AND email LIKE '%@example.com'",
            &olivia.id
        ),
        0
    );
    let again = ctx.user("olivia");
    assert_ne!(again.id, olivia.id);
}

#[actix_web::test]
async fn deleting_a_shared_home_sends_its_members_back_to_their_own() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let olivia = ctx.user("olivia");
    let dana = ctx.user("dana");
    let hall = room(&app, &olivia, "Hall").await;
    device(&app, &olivia, &hall).await;
    join(&app, &olivia, &dana, "admin").await;

    let (status, body) = delete(
        &app,
        &olivia,
        json!({"homes": {olivia.id.clone(): {"action": "delete"}}}),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&dana), None).await;
    assert_eq!(
        (me["home"]["id"].as_str(), me["home"]["role"].as_str()),
        (Some(dana.id.as_str()), Some("owner"))
    );
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&dana), None).await;
    assert_eq!(rooms, json!([]));
    assert_eq!(
        count(
            &ctx,
            "SELECT COUNT(*) AS n FROM templates WHERE user_id = ?",
            &olivia.id
        ),
        0
    );
}

#[actix_web::test]
async fn a_member_deleting_their_account_just_leaves_the_home() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let olivia = ctx.user("olivia");
    let dana = ctx.user("dana");
    let hall = room(&app, &olivia, "Hall").await;
    join(&app, &olivia, &dana, "member").await;

    let (_, plan) = send(&app, "GET", "/users/me/deletion", As::Bearer(&dana), None).await;
    assert_eq!(plan["homes"], json!([]));
    assert_eq!(delete(&app, &dana, json!({})).await.0, 200);

    let (_, people) = send(&app, "GET", "/home/members", As::Bearer(&olivia), None).await;
    assert_eq!(people["members"].as_array().unwrap().len(), 1);
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&olivia), None).await;
    assert_eq!(rooms[0]["id"], hall, "the home is untouched");
}

#[actix_web::test]
async fn a_home_handed_over_can_be_handed_on_or_deleted_by_its_new_owner() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let olivia = ctx.user("olivia");
    let dana = ctx.user("dana");
    let sam = ctx.user("sam");
    room(&app, &olivia, "Hall").await;
    join(&app, &olivia, &dana, "admin").await;
    join(&app, &olivia, &sam, "member").await;
    let to_dana = json!({"homes": {olivia.id.clone(): {"action": "transfer", "to": dana.id}}});
    assert_eq!(delete(&app, &olivia, to_dana).await.0, 200);

    // Dana now owns it and is asked about it like any owner.
    let (_, plan) = send(&app, "GET", "/users/me/deletion", As::Bearer(&dana), None).await;
    assert_eq!(plan["homes"][0]["home_id"], olivia.id);
    assert_eq!(plan["homes"][0]["members"][0]["user_id"], sam.id);

    let (status, body) = delete(
        &app,
        &dana,
        json!({"homes": {olivia.id.clone(): {"action": "delete"}}}),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(
        count(
            &ctx,
            "SELECT COUNT(*) AS n FROM users WHERE id = ?",
            &olivia.id
        ),
        0,
        "the anchor goes too"
    );
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&sam), None).await;
    assert_eq!(me["home"]["id"], sam.id);
}

#[actix_web::test]
async fn a_password_account_must_enter_its_password() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let ann = ctx.user("ann");
    let pw = "a long enough passphrase";
    let (status, body) = send(
        &app,
        "POST",
        "/users/me/password",
        As::Bearer(&ann),
        Some(&json!({"new_password": pw})),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    let ann = TestUser {
        token: body["token"].as_str().unwrap().to_string(),
        ..ann
    };

    let (_, plan) = send(&app, "GET", "/users/me/deletion", As::Bearer(&ann), None).await;
    assert_eq!(plan["needs_password"], true);
    for given in [json!({}), json!({"password": "not it at all"})] {
        let (status, body) = delete(&app, &ann, given).await;
        assert_eq!(
            (status, body["error"].as_str()),
            (403, Some("invalid_current_password"))
        );
    }
    assert_eq!(delete(&app, &ann, json!({"password": pw})).await.0, 200);
}
