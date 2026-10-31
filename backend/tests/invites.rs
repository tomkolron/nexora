//! Invites by email: the link goes to the invitee's inbox (never back to the
//! inviter), an existing account is asked to join, and a new person signs up
//! from the link and is in the home straight away.

mod common;

use common::*;
use diesel::RunQueryDsl;
use serde_json::{Value, json};

const PW: &str = "correct horse battery";

async fn invite<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, by: &TestUser, email: &str, role: &str) -> (u16, Value) {
    send(app, "POST", "/home/invites", As::Bearer(by), Some(&json!({"role": role, "email": email}))).await
}

async fn post<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, uri: &str, who: As<'_>, body: Value) -> (u16, Value) {
    send(app, "POST", uri, who, Some(&body)).await
}

#[actix_web::test]
async fn the_link_goes_to_the_invitee_not_the_inviter() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");

    let (status, inv) = invite(&app, &owner, "Dana@Example.com", "member").await;
    assert_eq!(status, 201, "{inv}");
    assert_eq!(inv["sent"], true);
    assert!(inv.get("token").is_none() && inv.get("url").is_none(), "the inviter never sees the link: {inv}");
    assert_eq!(inv["email"], "dana@example.com");

    let mail = ctx.sent().into_iter().last().unwrap();
    assert_eq!(mail.to, "dana@example.com");
    assert!(mail.subject.to_lowercase().contains("olivia's home"), "{}", mail.subject);
    assert!(mail.text.contains("Create your account"), "new to Nexora: {}", mail.text);
    assert!(mail.text.contains("http://localhost:3000/invite?token="));
    assert!(mail.html.contains("/invite?token="));

    let token = ctx.invite_token("dana@example.com").unwrap();
    let (status, preview) = send(&app, "GET", &format!("/invites/{token}"), As::Anonymous, None).await;
    assert_eq!(status, 200);
    assert_eq!(preview["email"], "dana@example.com");
    assert_eq!(preview["has_account"], false);
    assert!(preview.get("join_problem").is_none(), "signed out");
}

#[actix_web::test]
async fn an_existing_account_is_asked_to_join() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let dana = ctx.user("dana");
    invite(&app, &owner, "dana@example.com", "guest").await;
    assert!(ctx.sent().last().unwrap().text.contains("Sign in with this email"));
    let token = ctx.invite_token("dana@example.com").unwrap();

    let (_, preview) = send(&app, "GET", &format!("/invites/{token}"), As::Anonymous, None).await;
    assert_eq!(preview["has_account"], true);
    // Signed in as Dana: nothing in the way.
    let (_, preview) = send(&app, "GET", &format!("/invites/{token}"), As::Bearer(&dana), None).await;
    assert_eq!(preview["signed_in_as"], "dana@example.com");
    assert_eq!(preview["join_problem"], Value::Null);
    // Signed in as someone else: told up front.
    let eve = ctx.user("eve");
    let (_, preview) = send(&app, "GET", &format!("/invites/{token}"), As::Bearer(&eve), None).await;
    assert_eq!(preview["join_problem"]["error"], "wrong_account");
    assert_eq!(post(&app, &format!("/invites/{token}/accept"), As::Bearer(&eve), Value::Null).await.0, 403);

    let (status, joined) = post(&app, &format!("/invites/{token}/accept"), As::Bearer(&dana), Value::Null).await;
    assert_eq!(status, 200, "{joined}");
    assert_eq!(joined["home_id"], owner.id);
    assert_eq!(joined["role"], "guest");
}

#[actix_web::test]
async fn an_account_with_its_own_home_is_told_before_trying() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let oscar = ctx.user("oscar");
    send(&app, "POST", "/templates", As::Bearer(&oscar), Some(&json!({"name": "Den"}))).await;
    invite(&app, &owner, "oscar@example.com", "member").await;
    let token = ctx.invite_token("oscar@example.com").unwrap();
    let (_, preview) = send(&app, "GET", &format!("/invites/{token}"), As::Bearer(&oscar), None).await;
    assert_eq!(preview["join_problem"]["error"], "has_own_home");
}

#[actix_web::test]
async fn a_new_person_signs_up_from_the_link_and_is_in_the_home() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let kitchen = send(&app, "POST", "/templates", As::Bearer(&owner), Some(&json!({"name": "Kitchen"}))).await.1["id"].clone();
    invite(&app, &owner, "dana@example.com", "member").await;
    let token = ctx.invite_token("dana@example.com").unwrap();
    let before = ctx.sent().len();

    // A weak password is refused without using up the link.
    let (status, _) = post(&app, &format!("/invites/{token}/signup"), As::Anonymous, json!({"password": "short"})).await;
    assert_eq!(status, 400);

    let (status, body) =
        post(&app, &format!("/invites/{token}/signup"), As::Anonymous, json!({"name": "Dana", "password": PW})).await;
    assert_eq!(status, 201, "{body}");
    assert_eq!(ctx.sent().len(), before, "no verification code: the link proved the address");
    let session = TestUser { id: String::new(), mqtt_secret: String::new(), token: body["token"].as_str().unwrap().to_string() };
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&session), None).await;
    assert_eq!(me["email"], "dana@example.com");
    assert_eq!(me["name"], "Dana");
    assert_eq!(me["home"]["id"], owner.id);
    assert_eq!(me["home"]["role"], "member");
    let (_, rooms) = send(&app, "GET", "/templates", As::Bearer(&session), None).await;
    assert_eq!(rooms[0]["id"], kitchen);

    // Used up, and the account signs in normally from now on.
    assert_eq!(post(&app, &format!("/invites/{token}/signup"), As::Anonymous, json!({"password": PW})).await.0, 410);
    let (status, _) = post(&app, "/auth/login", As::Anonymous, json!({"email": "dana@example.com", "password": PW})).await;
    assert!(status == 200 || status == 202, "{status}");
}

#[actix_web::test]
async fn signing_up_from_a_link_is_only_for_new_addresses() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    ctx.user("dana");
    invite(&app, &owner, "dana@example.com", "member").await;
    let token = ctx.invite_token("dana@example.com").unwrap();
    let (status, body) = post(&app, &format!("/invites/{token}/signup"), As::Anonymous, json!({"password": PW})).await;
    assert_eq!((status, body["error"].as_str()), (409, Some("account_exists")));
    // Still usable by signing in.
    assert_eq!(send(&app, "GET", &format!("/invites/{token}"), As::Anonymous, None).await.0, 200);
}

#[actix_web::test]
async fn declining_ends_the_invite() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    invite(&app, &owner, "dana@example.com", "member").await;
    let token = ctx.invite_token("dana@example.com").unwrap();
    assert_eq!(post(&app, &format!("/invites/{token}/decline"), As::Anonymous, Value::Null).await.0, 200);
    assert_eq!(send(&app, "GET", &format!("/invites/{token}"), As::Anonymous, None).await.0, 410);
    let (_, pending) = send(&app, "GET", "/home/invites", As::Bearer(&owner), None).await;
    assert!(pending.as_array().unwrap().is_empty());
}

#[actix_web::test]
async fn a_new_invite_or_a_resend_replaces_the_old_link() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    invite(&app, &owner, "dana@example.com", "guest").await;
    let first = ctx.invite_token("dana@example.com").unwrap();
    let (_, inv) = invite(&app, &owner, "dana@example.com", "member").await;
    let second = ctx.invite_token("dana@example.com").unwrap();
    assert_ne!(first, second);
    assert_eq!(send(&app, "GET", &format!("/invites/{first}"), As::Anonymous, None).await.0, 410);
    let (_, pending) = send(&app, "GET", "/home/invites", As::Bearer(&owner), None).await;
    assert_eq!(pending.as_array().unwrap().len(), 1, "one live invite per person");

    let id = inv["id"].as_str().unwrap();
    let resend = format!("/home/invites/{id}/resend");
    assert_eq!(post(&app, &resend, As::Bearer(&owner), Value::Null).await.0, 429, "just sent");
    diesel::sql_query("UPDATE home_invites SET created_at = datetime(created_at, '-61 seconds')")
        .execute(&mut ctx.conn())
        .unwrap();
    let (status, again) = post(&app, &resend, As::Bearer(&owner), Value::Null).await;
    assert_eq!(status, 200, "{again}");
    assert!(again.get("token").is_none());
    let third = ctx.invite_token("dana@example.com").unwrap();
    assert_ne!(third, second);
    assert_eq!(send(&app, "GET", &format!("/invites/{second}"), As::Anonymous, None).await.0, 410);
    assert_eq!(send(&app, "GET", &format!("/invites/{third}"), As::Anonymous, None).await.1["role"], "member");

    // Not someone else's to resend.
    let bob = ctx.user("bob");
    assert_eq!(post(&app, &resend, As::Bearer(&bob), Value::Null).await.0, 404);
}

#[actix_web::test]
async fn invite_emails_are_rate_limited_per_home() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    for i in 0..20 {
        assert_eq!(invite(&app, &owner, &format!("p{i}@example.com"), "guest").await.0, 201);
    }
    let (status, body) = invite(&app, &owner, "p20@example.com", "guest").await;
    assert_eq!((status, body["error"].as_str()), (429, Some("too_many_invites")));
}

#[actix_web::test]
async fn invites_need_a_real_address_and_someone_not_already_here() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let (status, _) = send(&app, "POST", "/home/invites", As::Bearer(&owner), Some(&json!({"role": "member"}))).await;
    assert!(status == 400, "email is required: {status}");
    assert_eq!(invite(&app, &owner, "not an email", "member").await.0, 400);
    assert_eq!(invite(&app, &owner, "olivia@example.com", "member").await.1["error"], "already_in_home");
}

#[actix_web::test]
async fn without_email_the_inviter_gets_the_link_to_share() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let (status, inv) = invite(&app, &owner, "dana@example.com", "member").await;
    assert_eq!(status, 201);
    assert_eq!(inv["sent"], false);
    assert!(inv["url"].as_str().unwrap().contains("/invite?token="));
}

#[actix_web::test]
async fn an_invite_dies_when_its_homes_owner_joins_another_home() {
    // Otherwise Bob would become an admin of Alice's "home" while Alice is a
    // member of Carol's, and act there with Alice's rights.
    let ctx = Ctx::new();
    let app = app!(ctx);
    let (alice, bob, carol) = (ctx.user("alice"), ctx.user("bob"), ctx.user("carol"));
    invite(&app, &alice, "bob@example.com", "admin").await;
    let stale = ctx.invite_token("bob@example.com").unwrap();
    invite(&app, &carol, "alice@example.com", "member").await;
    let to_carol = ctx.invite_token("alice@example.com").unwrap();
    assert_eq!(post(&app, &format!("/invites/{to_carol}/accept"), As::Bearer(&alice), Value::Null).await.0, 200);

    assert_eq!(send(&app, "GET", &format!("/invites/{stale}"), As::Anonymous, None).await.0, 410);
    assert_eq!(post(&app, &format!("/invites/{stale}/accept"), As::Bearer(&bob), Value::Null).await.0, 410);
    let (_, me) = send(&app, "GET", "/users/me", As::Bearer(&bob), None).await;
    assert_eq!(me["home"]["id"], bob.id, "Bob is still in his own home");
}

#[actix_web::test]
async fn resends_count_towards_the_hourly_email_cap() {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let (_, inv) = invite(&app, &owner, "dana@example.com", "guest").await;
    let resend = format!("/home/invites/{}/resend", inv["id"].as_str().unwrap());
    for i in 1..20 {
        diesel::sql_query("UPDATE home_invites SET created_at = datetime(created_at, '-61 seconds')")
            .execute(&mut ctx.conn())
            .unwrap();
        assert_eq!(post(&app, &resend, As::Bearer(&owner), Value::Null).await.0, 200, "resend {i}");
    }
    diesel::sql_query("UPDATE home_invites SET created_at = datetime(created_at, '-61 seconds')")
        .execute(&mut ctx.conn())
        .unwrap();
    let (status, body) = post(&app, &resend, As::Bearer(&owner), Value::Null).await;
    assert_eq!((status, body["error"].as_str()), (429, Some("too_many_invites")), "20 emails in the hour");
    assert_eq!(invite(&app, &owner, "eve@example.com", "guest").await.0, 429);
}

#[actix_web::test]
async fn only_the_owner_resends_or_cancels_admin_invites_and_a_removed_admins_invites_go() {
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let ada = ctx.user("ada");
    let (_, to_ada) = invite(&app, &owner, "ada@example.com", "admin").await;
    post(&app, &format!("/invites/{}/accept", to_ada["token"].as_str().unwrap()), As::Bearer(&ada), Value::Null).await;

    let (_, admin_inv) = invite(&app, &owner, "zed@example.com", "admin").await;
    let id = admin_inv["id"].as_str().unwrap();
    diesel::sql_query("UPDATE home_invites SET created_at = datetime(created_at, '-61 seconds')")
        .execute(&mut ctx.conn())
        .unwrap();
    assert_eq!(post(&app, &format!("/home/invites/{id}/resend"), As::Bearer(&ada), Value::Null).await.0, 403);
    assert_eq!(send(&app, "DELETE", &format!("/home/invites/{id}"), As::Bearer(&ada), None).await.0, 403);

    let (status, by_ada) = invite(&app, &ada, "gus@example.com", "guest").await;
    assert_eq!(status, 201);
    let token = by_ada["token"].as_str().unwrap().to_string();
    assert_eq!(send(&app, "DELETE", &format!("/home/members/{}", ada.id), As::Bearer(&owner), None).await.0, 200);
    assert_eq!(send(&app, "GET", &format!("/invites/{token}"), As::Anonymous, None).await.0, 410, "went with Ada");
}
