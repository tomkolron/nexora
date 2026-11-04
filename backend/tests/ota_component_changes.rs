//! A change made in the component editor (a new pin, active-low) reaches the
//! device on the next build, unless the user edited that part of the sketch
//! by hand. A fake `pio` stands in for the compiler and keeps the source it
//! was given.

mod common;

use std::os::unix::fs::PermissionsExt;
use std::time::{Duration, Instant};

use common::*;
use diesel::prelude::*;
use serde_json::json;

fn fake_toolchain() -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!("nexora-fake-pio-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(root.join("sketch")).unwrap();
    let pio = root.join("pio");
    // Invoked as `pio run -e <env>`: keep the sketch, produce the image.
    std::fs::write(
        &pio,
        "#!/bin/sh\ncp sketch/nexora_device.ino \"$NEXORA_FIRMWARE_SRC_DIR/compiled.ino\"\n\
         mkdir -p \"$PLATFORMIO_BUILD_DIR/$3\" && echo firmware > \"$PLATFORMIO_BUILD_DIR/$3/firmware.bin\"\n",
    )
    .unwrap();
    std::fs::set_permissions(&pio, std::fs::Permissions::from_mode(0o755)).unwrap();
    root
}

/// Builds the device and returns the source the compiler got.
async fn build<S: Svc<B>, B: actix_web::body::MessageBody>(
    app: &S,
    ctx: &Ctx,
    root: &std::path::Path,
    who: &TestUser,
    device: &str,
) -> String {
    use nexora::schema::firmware_builds;
    let (s, body) = send(app, "POST", &format!("/devices/{device}/ota/build"), As::Bearer(who), Some(&json!({}))).await;
    assert_eq!(s, 200, "{body}");
    let build = body["build_id"].as_str().unwrap().to_string();
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let status: String = firmware_builds::table
            .filter(firmware_builds::id.eq(&build))
            .select(firmware_builds::status)
            .first(&mut ctx.conn())
            .unwrap();
        if status != "building" {
            assert_eq!(status, "success");
            break;
        }
        assert!(Instant::now() < deadline, "build never finished");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    std::fs::read_to_string(root.join("compiled.ino")).unwrap()
}

async fn set_pin<S: Svc<B>, B: actix_web::body::MessageBody>(app: &S, who: &TestUser, component: &str, config: &str) {
    let body = json!({
        "component_type": "toggle", "label": "relay", "topic_suffix": "relay", "cmd_suffix": "relay_cmd",
        "config": config, "grid_x": 0, "grid_y": 0, "grid_w": 1, "grid_h": 1,
    });
    let (s, r) = send(app, "PUT", &format!("/components/{component}"), As::Bearer(who), Some(&body)).await;
    assert!((200..300).contains(&s), "{s} {r}");
}

#[actix_web::test]
async fn pin_changes_reach_the_device_unless_edited_by_hand() {
    init_env();
    let root = fake_toolchain();
    // SAFETY: this binary's only test; set before any handler reads them.
    unsafe {
        std::env::set_var("NEXORA_PIO", root.join("pio"));
        std::env::set_var("NEXORA_FIRMWARE_SRC_DIR", &root);
        std::env::set_var("PLATFORMIO_BUILD_DIR", root.join("build"));
        // Per-board PlatformIO homes (ota/workspace.rs): not in the real ~/.platformio.
        std::env::set_var("PLATFORMIO_CORE_DIR", root.join("core"));
        std::env::set_var("NEXORA_FIRMWARE_DIR", root.join("out"));
    }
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

    // First build seeds the sketch.
    assert!(build(&app, &ctx, &root, &u, &device).await.contains("dev.addToggle(\"relay\", 4, false);"));

    // Edited in the component editor, then Build & Update: the new pin ships.
    set_pin(&app, &u, &relay, "{\"pin\":7,\"activeLow\":true}").await;
    let compiled = build(&app, &ctx, &root, &u, &device).await;
    assert!(compiled.contains("dev.addToggle(\"relay\", 7, true);"), "{compiled}");
    assert!(!compiled.contains("dev.addToggle(\"relay\", 4"));
    // The compiled copy, and only that, gets the device's real secrets.
    let (_, login) = send(&app, "POST", &format!("/devices/{device}/login"), As::Bearer(&u), None).await;
    let (secret, lan_key) = (login["secret"].as_str().unwrap(), login["lan_key"].as_str().unwrap());
    assert!(compiled.contains(&format!(".mqttSecret = \"{secret}\"")), "{compiled}");
    assert!(compiled.contains(&format!(".lanKey     = \"{lan_key}\"")), "{compiled}");
    // And the editor shows what was built, secrets masked.
    let (_, sketch) = send(&app, "GET", &format!("/devices/{device}/sketch"), As::Bearer(&u), None).await;
    assert!(sketch["source"].as_str().unwrap().contains("dev.addToggle(\"relay\", 7, true);"));
    assert!(!sketch.to_string().contains(secret) && !sketch.to_string().contains(lan_key));

    // Hand-edited in the sketch editor: that line is the user's from now on.
    let source = sketch["source"].as_str().unwrap().replace(
        "dev.addToggle(\"relay\", 7, true);",
        "dev.addToggle(\"relay\", 7, true);  // mine",
    );
    let (s, _) = send(&app, "PUT", &format!("/devices/{device}/sketch"), As::Bearer(&u), Some(&json!({"source": source}))).await;
    assert_eq!(s, 200);
    set_pin(&app, &u, &relay, "{\"pin\":9}").await;
    let (_, preview) = send(&app, "POST", &format!("/devices/{device}/sketch/merge-preview"), As::Bearer(&u), None).await;
    assert_eq!(preview["kept"].as_array().unwrap().len(), 1, "{preview}");
    let compiled = build(&app, &ctx, &root, &u, &device).await;
    assert!(compiled.contains("dev.addToggle(\"relay\", 7, true);  // mine"), "{compiled}");
}
