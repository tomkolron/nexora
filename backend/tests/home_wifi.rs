//! A home's saved Wi-Fi: encrypted at rest, owners and admins only.

mod common;

use common::*;
use diesel::prelude::*;
use serde_json::{Value, json};

/// This test binary runs with an encryption key (each tests/*.rs is its own
/// process, so the others keep running without one).
fn with_key() {
    static KEY: std::sync::Once = std::sync::Once::new();
    // SAFETY: set before any handler reads it; tests here only read it.
    KEY.call_once(|| unsafe {
        std::env::set_var("NEXORA_ENCRYPTION_KEY", "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWY=");
    });
}

async fn join<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, owner: &TestUser, who: &TestUser, role: &str) {
    let email = send(app, "GET", "/users/me", As::Bearer(who), None).await.1["email"].as_str().unwrap().to_string();
    let (status, inv) =
        send(app, "POST", "/home/invites", As::Bearer(owner), Some(&json!({"role": role, "email": email}))).await;
    assert_eq!(status, 201, "{inv}");
    let token = inv["token"].as_str().unwrap();
    let (status, body) = send(app, "POST", &format!("/invites/{token}/accept"), As::Bearer(who), None).await;
    assert_eq!(status, 200, "{body}");
}

fn stored(ctx: &Ctx, home: &str) -> Option<String> {
    use nexora::schema::home_wifi;
    home_wifi::table.find(home).select(home_wifi::secret).first(&mut ctx.conn()).optional().unwrap()
}

#[actix_web::test]
async fn saved_wifi_is_encrypted_and_shared_with_admins_only() {
    with_key();
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let (owner, admin, member) = (ctx.user("olivia"), ctx.user("adam"), ctx.user("max"));
    join(&app, &owner, &admin, "admin").await;
    join(&app, &owner, &member, "member").await;

    let (status, body) = send(&app, "GET", "/home/wifi", As::Bearer(&owner), None).await;
    assert_eq!(status, 200);
    assert_eq!(body, json!({"wifi": null, "can_save": true}));

    let wifi = json!({"ssid": "Kol Ron Home", "pass": "correct horse battery"});
    let (status, body) = send(&app, "PUT", "/home/wifi", As::Bearer(&owner), Some(&wifi)).await;
    assert_eq!(status, 200, "{body}");

    // Neither the name nor the password is in the database in plaintext.
    let secret = stored(&ctx, &owner.id).expect("saved");
    assert!(secret.starts_with("enc:"), "{secret}");
    assert!(!secret.contains("Kol Ron") && !secret.contains("horse"));

    // An admin of the home reads it back; a member can't.
    let (status, body) = send(&app, "GET", "/home/wifi", As::Bearer(&admin), None).await;
    assert_eq!(status, 200);
    assert_eq!(body["wifi"], wifi);
    let (status, _) = send(&app, "GET", "/home/wifi", As::Bearer(&member), None).await;
    assert_eq!(status, 403);
    let (status, _) = send(&app, "PUT", "/home/wifi", As::Bearer(&member), Some(&wifi)).await;
    assert_eq!(status, 403);
    let (status, _) = send(&app, "DELETE", "/home/wifi", As::Bearer(&member), None).await;
    assert_eq!(status, 403);

    // Another home doesn't see it.
    let stranger = ctx.user("sam");
    let (_, body) = send(&app, "GET", "/home/wifi", As::Bearer(&stranger), None).await;
    assert_eq!(body["wifi"], Value::Null);

    // Replacing it re-encrypts; forgetting it removes the row.
    let (status, _) =
        send(&app, "PUT", "/home/wifi", As::Bearer(&admin), Some(&json!({"ssid": "Guest", "pass": ""}))).await;
    assert_eq!(status, 200);
    let (_, body) = send(&app, "GET", "/home/wifi", As::Bearer(&owner), None).await;
    assert_eq!(body["wifi"], json!({"ssid": "Guest", "pass": ""}));
    let (status, _) = send(&app, "DELETE", "/home/wifi", As::Bearer(&owner), None).await;
    assert_eq!(status, 200);
    assert_eq!(stored(&ctx, &owner.id), None);
}

#[actix_web::test]
async fn rejects_impossible_networks() {
    with_key();
    let ctx = Ctx::new().with_email_off();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    for bad in [json!({"ssid": " ", "pass": "x"}), json!({"ssid": "a".repeat(33), "pass": ""}), json!({"ssid": "ok", "pass": "p".repeat(65)})] {
        let (status, body) = send(&app, "PUT", "/home/wifi", As::Bearer(&owner), Some(&bad)).await;
        assert_eq!(status, 400, "{bad} → {body}");
    }
    assert_eq!(stored(&ctx, &owner.id), None);
}
