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

#[actix_web::test]
async fn a_device_logs_in_as_itself_and_reaches_only_its_own_topics() {
    let _env = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    set_internal(Some("backend"), Some("s3cret"));
    let ctx = Ctx::new();
    let app = app!(ctx);
    let (olivia, eve) = (ctx.user("olivia"), ctx.user("eve"));
    let room = send(&app, "POST", "/templates", As::Bearer(&olivia), Some(&json!({"name": "Hall"}))).await.1["id"].clone();
    let new_device = |name: &str| json!({"name": name, "template_id": room});
    let lamp = send(&app, "POST", "/devices", As::Bearer(&olivia), Some(&new_device("Lamp"))).await.1["id"].as_str().unwrap().to_string();
    let fan = send(&app, "POST", "/devices", As::Bearer(&olivia), Some(&new_device("Fan"))).await.1["id"].as_str().unwrap().to_string();
    let (status, login) = send(&app, "POST", &format!("/devices/{lamp}/login"), As::Bearer(&olivia), None).await;
    assert_eq!(status, 200, "{login}");
    let (user, secret) = (login["user"].as_str().unwrap().to_string(), login["secret"].as_str().unwrap().to_string());
    assert_eq!(user, format!("{}.{lamp}", olivia.id));
    assert_ne!(secret, olivia.mqtt_secret);
    assert_eq!(send(&app, "POST", &format!("/devices/{lamp}/login"), As::Bearer(&eve), None).await.0, 404, "not Eve's device");

    let auth = |u: &str, p: &str| json!({"username": u, "password": p, "clientid": lamp});
    assert_eq!(send(&app, "POST", "/mqtt/auth", As::Anonymous, Some(&auth(&user, &secret))).await.0, 200);
    let elsewhere_id = json!({"username": user, "password": secret, "clientid": "c"});
    assert_eq!(send(&app, "POST", "/mqtt/auth", As::Anonymous, Some(&elsewhere_id)).await.0, 401, "its own client id only");
    assert_eq!(send(&app, "POST", "/mqtt/auth", As::Anonymous, Some(&auth(&user, &olivia.mqtt_secret))).await.0, 401);
    let fan_as_lamp = format!("{}.{fan}", olivia.id);
    assert_eq!(send(&app, "POST", "/mqtt/auth", As::Anonymous, Some(&auth(&fan_as_lamp, &secret))).await.0, 401, "one device's secret");
    let elsewhere = format!("{}.{lamp}", eve.id);
    assert_eq!(send(&app, "POST", "/mqtt/auth", As::Anonymous, Some(&auth(&elsewhere, &secret))).await.0, 401);

    let acl = |topic: String, acc: i32| json!({"username": user, "topic": topic, "acc": acc, "clientid": lamp});
    let mine = |rest: &str| format!("home/{}/devices/{lamp}/{rest}", olivia.id);
    for (topic, acc, ok) in [
        (mine("led"), 2, true),
        (mine("led_cmd"), 1, true),
        (mine("ota/cmd"), 1, true),
        (format!("home/{}/devices/{fan}/led_cmd", olivia.id), 2, false),
        (format!("home/{}/devices/{fan}/led", olivia.id), 1, false),
        (format!("home/{}/sync", olivia.id), 1, false),
        (format!("home/{}/#", olivia.id), 4, false),
        (format!("home/{}/devices/{lamp}/led", eve.id), 2, false),
        (mine("keys"), 2, true),
        (mine("keys"), 1, false),
        (mine("keys/new"), 1, true),
    ] {
        let (status, _) = send(&app, "POST", "/mqtt/acl", As::Anonymous, Some(&acl(topic.clone(), acc))).await;
        assert_eq!(status == 200, ok, "{topic} acc={acc}");
    }

    // No person's login touches a device's key exchange, the owner's included.
    for acc in [1, 2, 4] {
        let body = json!({"username": olivia.id, "topic": mine("keys"), "acc": acc, "clientid": "app"});
        assert_eq!(send(&app, "POST", "/mqtt/acl", As::Anonymous, Some(&body)).await.0, 401);
    }

    // Decommissioned: the login may still connect, but only to read its retained
    // wipe (so a device that was offline still goes back into setup mode).
    assert_eq!(send(&app, "POST", &format!("/devices/{lamp}/decommission"), As::Bearer(&olivia), None).await.0, 204);
    assert_eq!(send(&app, "POST", "/mqtt/auth", As::Anonymous, Some(&auth(&user, &secret))).await.0, 200);
    for (topic, acc, ok) in [
        (mine("nvs_clear"), 4, true),
        (mine("nvs_clear"), 1, true),
        (mine("nvs_clear"), 2, false),
        (mine("status"), 2, false),
        (mine("led_cmd"), 4, false),
        (mine("keys/new"), 1, false),
    ] {
        let (status, _) = send(&app, "POST", "/mqtt/acl", As::Anonymous, Some(&acl(topic.clone(), acc))).await;
        assert_eq!(status == 200, ok, "retired: {topic} acc={acc}");
    }
    // A wrong secret is still refused.
    assert_eq!(send(&app, "POST", "/mqtt/auth", As::Anonymous, Some(&auth(&user, "nope"))).await.0, 401);
}

/// The apps delete locally and sync the delete. That has to take the device
/// out of the home like DELETE /devices/{id}: its login retired to reading
/// its wipe, so it goes back into setup mode instead of being locked out.
#[actix_web::test]
async fn a_device_deleted_through_sync_still_gets_its_wipe() {
    let _env = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    set_internal(Some("backend"), Some("s3cret"));
    let ctx = Ctx::new();
    let app = app!(ctx);
    let olivia = ctx.user("olivia");
    let room = send(&app, "POST", "/templates", As::Bearer(&olivia), Some(&json!({"name": "Hall"}))).await.1["id"].clone();
    let lamp = send(&app, "POST", "/devices", As::Bearer(&olivia), Some(&json!({"name": "Lamp", "template_id": room}))).await.1["id"]
        .as_str()
        .unwrap()
        .to_string();
    let login = send(&app, "POST", &format!("/devices/{lamp}/login"), As::Bearer(&olivia), None).await.1;
    let (user, secret) = (login["user"].as_str().unwrap().to_string(), login["secret"].as_str().unwrap().to_string());

    let push = json!({"deletes": [{"kind": "devices", "id": lamp}]});
    assert_eq!(send(&app, "POST", "/sync/push", As::Bearer(&olivia), Some(&push)).await.0, 200);
    assert_eq!(send(&app, "GET", "/devices", As::Bearer(&olivia), None).await.1.as_array().unwrap().len(), 0, "deleted");

    let auth = json!({"username": user, "password": secret, "clientid": lamp});
    assert_eq!(send(&app, "POST", "/mqtt/auth", As::Anonymous, Some(&auth)).await.0, 200, "it can still connect");
    let acl = |rest: &str, acc: i32| json!({"username": user, "topic": format!("home/{}/devices/{lamp}/{rest}", olivia.id), "acc": acc, "clientid": lamp});
    assert_eq!(send(&app, "POST", "/mqtt/acl", As::Anonymous, Some(&acl("nvs_clear", 1))).await.0, 200, "to read its wipe");
    assert_eq!(send(&app, "POST", "/mqtt/acl", As::Anonymous, Some(&acl("led_cmd", 4))).await.0, 401, "and nothing else");

    // Pushing the same delete again (a retry) is harmless.
    assert_eq!(send(&app, "POST", "/sync/push", As::Bearer(&olivia), Some(&push)).await.0, 200);
}
