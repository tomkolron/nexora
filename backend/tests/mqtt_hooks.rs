//! The three HTTP hooks mosquitto-go-auth calls for every MQTT connect,
//! subscribe and publish. They are the only thing keeping one household's
//! devices off another household's topics.

mod common;

use std::sync::Mutex;

use common::*;
use serde_json::json;

/// The hooks read MQTT_USER / MQTT_PASSWORD per request, and changing the
/// environment while another thread reads it is undefined behaviour. Every test
/// in this binary holds this lock for its whole run, including ones that never
/// change the variables, since they still read the environment (the session
/// key when minting tokens).
static ENV_LOCK: Mutex<()> = Mutex::new(());

fn set_internal(user: Option<&str>, pass: Option<&str>) {
    // SAFETY: the caller holds ENV_LOCK, and every test in this binary does, so
    // no other thread is reading the environment.
    unsafe {
        match user {
            Some(u) => std::env::set_var("MQTT_USER", u),
            None => std::env::remove_var("MQTT_USER"),
        }
        match pass {
            Some(p) => std::env::set_var("MQTT_PASSWORD", p),
            None => std::env::remove_var("MQTT_PASSWORD"),
        }
    }
}

#[actix_web::test]
async fn users_log_in_with_their_own_mqtt_secret_only() {
    let _env = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    set_internal(Some("backend"), Some("s3cret"));
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let b = ctx.user("bob");

    let login =
        |user: &str, pass: &str| json!({"username": user, "password": pass, "clientid": "c"});
    let (s, _) = send(
        &app,
        "POST",
        "/mqtt/auth",
        As::Anonymous,
        Some(&login(&a.id, &a.mqtt_secret)),
    )
    .await;
    assert_eq!(s, 200);
    let (s, _) = send(
        &app,
        "POST",
        "/mqtt/auth",
        As::Anonymous,
        Some(&login(&a.id, &b.mqtt_secret)),
    )
    .await;
    assert_eq!(s, 401, "another user's secret must not work");
    let (s, _) = send(
        &app,
        "POST",
        "/mqtt/auth",
        As::Anonymous,
        Some(&login(&a.id, "")),
    )
    .await;
    assert_eq!(s, 401);
    let (s, _) = send(
        &app,
        "POST",
        "/mqtt/auth",
        As::Anonymous,
        Some(&login("nobody", "x")),
    )
    .await;
    assert_eq!(s, 401);
}

#[actix_web::test]
async fn the_internal_user_needs_the_configured_password() {
    let _env = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let ctx = Ctx::new();
    let app = app!(ctx);
    let login = |pass: &str| json!({"username": "backend", "password": pass});

    set_internal(Some("backend"), Some("s3cret"));
    assert_eq!(
        send(
            &app,
            "POST",
            "/mqtt/auth",
            As::Anonymous,
            Some(&login("s3cret"))
        )
        .await
        .0,
        200
    );
    assert_eq!(
        send(
            &app,
            "POST",
            "/mqtt/auth",
            As::Anonymous,
            Some(&login("s3cre"))
        )
        .await
        .0,
        401
    );
    assert_eq!(
        send(
            &app,
            "POST",
            "/mqtt/auth",
            As::Anonymous,
            Some(&login("s3cretX"))
        )
        .await
        .0,
        401
    );

    // A missing MQTT_PASSWORD used to make "" the superuser's password.
    set_internal(Some("backend"), None);
    assert_eq!(
        send(&app, "POST", "/mqtt/auth", As::Anonymous, Some(&login("")))
            .await
            .0,
        401
    );
}

#[actix_web::test]
async fn only_the_internal_user_is_superuser() {
    let _env = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let ctx = Ctx::new();
    let app = app!(ctx);
    let a = ctx.user("alice");
    let su = |user: &str| json!({"username": user});

    set_internal(Some("backend"), Some("s3cret"));
    assert_eq!(
        send(
            &app,
            "POST",
            "/mqtt/superuser",
            As::Anonymous,
            Some(&su("backend"))
        )
        .await
        .0,
        200
    );
    assert_eq!(
        send(
            &app,
            "POST",
            "/mqtt/superuser",
            As::Anonymous,
            Some(&su(&a.id))
        )
        .await
        .0,
        401
    );
    assert_eq!(
        send(
            &app,
            "POST",
            "/mqtt/superuser",
            As::Anonymous,
            Some(&su(""))
        )
        .await
        .0,
        401
    );

    set_internal(None, None);
    assert_eq!(
        send(
            &app,
            "POST",
            "/mqtt/superuser",
            As::Anonymous,
            Some(&su(""))
        )
        .await
        .0,
        401
    );
}

#[actix_web::test]
async fn acl_confines_each_user_to_their_own_home_topics() {
    let _env = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let ctx = Ctx::new();
    let app = app!(ctx);
    let acl = |user: &str, topic: &str| json!({"username": user, "topic": topic, "acc": 3});
    let cases = [
        ("alice", "home/alice/devices/d1/lamp", 200),
        ("alice", "home/alice/devices/d1/ota/cmd", 200),
        ("alice", "home/alice/#", 200),
        ("alice", "home/bob/devices/d1/lamp", 401),
        ("alice", "home/alice", 401),
        // Prefix of another user's id must not match theirs.
        ("ali", "home/alice/devices/d1/lamp", 401),
        // Wildcards that span other homes.
        ("alice", "home/#", 401),
        ("alice", "home/+/devices/d1/lamp", 401),
        ("alice", "#", 401),
        ("alice", "$SYS/broker/clients", 401),
    ];
    for (user, topic, want) in cases {
        let (status, _) = send(
            &app,
            "POST",
            "/mqtt/acl",
            As::Anonymous,
            Some(&acl(user, topic)),
        )
        .await;
        assert_eq!(status, want, "{user} on {topic}");
    }
}
