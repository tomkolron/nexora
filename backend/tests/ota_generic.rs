//! Updating a device without compiling: with a CI-built generic image for its
//! board, "Update" sends the device its settings and, if it isn't running it
//! yet, that image.

mod common;

use common::*;
use diesel::prelude::*;
use serde_json::json;

const VERSION: &str = "2026.1104.120000+ab12cd34";

fn setup() -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!("nexora-generic-{}", uuid::Uuid::new_v4()));
    let release = root.join("release");
    std::fs::create_dir_all(&release).unwrap();
    let image = fake_image("generic");
    std::fs::write(release.join("generic_c3_supermini.bin"), &image).unwrap();
    std::fs::write(
        release.join("manifest.json"),
        json!({ "version": VERSION, "images": { "c3_supermini": {
            "file": "generic_c3_supermini.bin", "sha256": "abc", "size": image.len(),
        }}})
        .to_string(),
    )
    .unwrap();
    root
}

fn builds(ctx: &Ctx, device: &str) -> Vec<(String, String, Option<String>)> {
    use nexora::schema::firmware_builds;
    firmware_builds::table
        .filter(firmware_builds::device_id.eq(device))
        .select((firmware_builds::version, firmware_builds::status, firmware_builds::artifact_path))
        .load(&mut ctx.conn())
        .unwrap()
}

fn triggered(ctx: &Ctx, device: &str) -> i64 {
    use nexora::schema::ota_events;
    ota_events::table
        .filter(ota_events::device_id.eq(device).and(ota_events::phase.eq("triggered")))
        .count()
        .get_result(&mut ctx.conn())
        .unwrap()
}

#[actix_web::test]
async fn devices_are_updated_from_the_generic_image_and_settings_without_compiling() {
    init_env();
    let root = setup();
    // SAFETY: this binary's only test; set before any handler reads them.
    unsafe {
        std::env::set_var("NEXORA_FIRMWARE_DIR", root.join("out"));
        std::env::set_var("NEXORA_FIRMWARE_RELEASE_DIR", root.join("release"));
    }
    let ctx = Ctx::new();
    let app = app!(ctx);
    let u = ctx.user("generic");
    let (s, body) = send(&app, "POST", "/devices", As::Bearer(&u), Some(&json!({"name": "Board"}))).await;
    assert_eq!(s, 201, "{body}");
    let device = body["id"].as_str().unwrap().to_string();

    // A device on other firmware gets the generic image, at once: no compile.
    let (s, body) = send(&app, "POST", &format!("/devices/{device}/ota/build"), As::Bearer(&u), Some(&json!({ "deploy": true }))).await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["settingsOnly"], false);
    let build_id = body["build_id"].as_str().unwrap().to_string();
    let rows = builds(&ctx, &device);
    let release_file = root.join("release/generic_c3_supermini.bin").to_string_lossy().into_owned();
    assert_eq!(rows, vec![(VERSION.to_string(), "success".to_string(), Some(release_file))]);
    assert_eq!(triggered(&ctx, &device), 1, "sent to the device");

    // The device downloads the shared release file through its build.
    let token = nexora::tokens::create_download_token(&build_id);
    let req = request("GET", &format!("/firmware/{build_id}/binary?token={token}"), As::Anonymous, None);
    let res = actix_web::test::call_service(&app, req).await;
    assert_eq!(res.status(), 200);
    assert_eq!(actix_web::test::read_body(res).await.to_vec(), fake_image("generic"));

    // Once it runs that image, an update is its settings alone.
    {
        use nexora::schema::device_firmware;
        diesel::update(device_firmware::table.find(&device))
            .set((device_firmware::current_version.eq(VERSION), device_firmware::ota_status.eq("success")))
            .execute(&mut ctx.conn())
            .unwrap();
    }
    let (s, body) = send(&app, "POST", &format!("/devices/{device}/ota/build"), As::Bearer(&u), Some(&json!({ "deploy": true }))).await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(body["settingsOnly"], true, "{body}");
    assert_eq!(builds(&ctx, &device).len(), 1, "no new build");
    assert_eq!(triggered(&ctx, &device), 1, "no new firmware sent");

    // Without deploy (the device is offline) the image waits for it: the
    // server delivers it when it next comes online (ota::auto).
    let (_, other) = send(&app, "POST", "/devices", As::Bearer(&u), Some(&json!({"name": "Offline"}))).await;
    let other = other["id"].as_str().unwrap().to_string();
    let (s, body) = send(&app, "POST", &format!("/devices/{other}/ota/build"), As::Bearer(&u), Some(&json!({ "deploy": false }))).await;
    assert_eq!(s, 200, "{body}");
    assert_eq!(builds(&ctx, &other).len(), 1);
    assert_eq!(triggered(&ctx, &other), 0);

    // A board with no generic image isn't supported (nothing is compiled).
    let (s, _) = send(&app, "PUT", &format!("/devices/{other}/board"), As::Bearer(&u), Some(&json!({"board": "esp32dev"}))).await;
    assert_eq!(s, 200);
    let (s, body) = send(&app, "POST", &format!("/devices/{other}/ota/build"), As::Bearer(&u), Some(&json!({ "deploy": true }))).await;
    assert_eq!(s, 400, "{body}");
    assert_eq!(body["unsupported_board"], "esp32dev");

    // So it isn't offered: only boards with an image are listed.
    let (_, listed) = send(&app, "GET", "/boards", As::Bearer(&u), None).await;
    let ids: Vec<&str> = listed["boards"].as_array().unwrap().iter().map(|b| b["id"].as_str().unwrap()).collect();
    assert!(ids.contains(&"c3_supermini") && !ids.contains(&"esp32dev"), "{ids:?}");

    std::fs::remove_dir_all(root).ok();
}
