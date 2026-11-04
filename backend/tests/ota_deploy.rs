//! "Build & Update" asks the backend to deploy the build itself once it
//! compiles, so the update isn't lost when the page that asked for it is closed
//! (or its tab switched) mid-build. A fake `pio` stands in for the compiler.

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
    // Invoked as `pio run -e <env>`: produce the image where run_build looks.
    std::fs::write(
        &pio,
        "#!/bin/sh\nmkdir -p \"$PLATFORMIO_BUILD_DIR/$3\" && echo firmware > \"$PLATFORMIO_BUILD_DIR/$3/firmware.bin\"\n",
    )
    .unwrap();
    std::fs::set_permissions(&pio, std::fs::Permissions::from_mode(0o755)).unwrap();
    root
}

fn count_events(ctx: &Ctx, device: &str, phase: &str) -> i64 {
    use nexora::schema::ota_events;
    ota_events::table
        .filter(
            ota_events::device_id
                .eq(device)
                .and(ota_events::phase.eq(phase)),
        )
        .count()
        .get_result(&mut ctx.conn())
        .unwrap()
}

fn build_status(ctx: &Ctx, build: &str) -> String {
    use nexora::schema::firmware_builds;
    firmware_builds::table
        .filter(firmware_builds::id.eq(build))
        .select(firmware_builds::status)
        .first(&mut ctx.conn())
        .unwrap()
}

async fn build_and_wait(deploy: bool) -> (i64, String) {
    let ctx = Ctx::new();
    let app = app!(ctx);
    let u = ctx.user(if deploy { "deployer" } else { "builder" });
    let (s, body) = send(
        &app,
        "POST",
        "/devices",
        As::Bearer(&u),
        Some(&json!({"name": "Board"})),
    )
    .await;
    assert_eq!(s, 201, "{body}");
    let device = body["id"].as_str().unwrap().to_string();

    let (s, body) = send(
        &app,
        "POST",
        &format!("/devices/{device}/ota/build"),
        As::Bearer(&u),
        Some(&json!({ "deploy": deploy })),
    )
    .await;
    assert_eq!(s, 200, "{body}");
    let build = body["build_id"].as_str().unwrap().to_string();

    // Deliberately no further requests from "the page": the backend finishes alone.
    let deadline = Instant::now() + Duration::from_secs(20);
    while build_status(&ctx, &build) == "building" {
        assert!(Instant::now() < deadline, "build never finished");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // The deploy is recorded right after the build row is finished.
    tokio::time::sleep(Duration::from_millis(200)).await;
    (
        count_events(&ctx, &device, "triggered"),
        build_status(&ctx, &build),
    )
}

#[actix_web::test]
async fn a_build_with_deploy_is_pushed_without_the_client() {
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

    let (triggered, status) = build_and_wait(true).await;
    assert_eq!(status, "success");
    assert_eq!(
        triggered, 1,
        "a successful build with deploy should be sent to the device"
    );

    let (triggered, status) = build_and_wait(false).await;
    assert_eq!(status, "success");
    assert_eq!(
        triggered, 0,
        "without deploy the build only waits (for the device or a manual update)"
    );

    std::fs::remove_dir_all(root).ok();
}
