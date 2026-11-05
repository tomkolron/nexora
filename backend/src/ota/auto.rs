//! Automatic OTA when a device comes online.
//!
//! The app builds firmware for offline devices without pushing it (the push
//! would be lost), so the newest successful build is delivered the next time
//! the device reports "online". That must not turn into a loop: a build that
//! fails to download, or that boots and gets rolled back by the bootloader,
//! would otherwise be re-sent on every reconnect forever.

use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;

use super::db;
use super::models::FirmwareBuild;
use crate::schema::ota_events;

/// Automatic deliveries of one build to one device before giving up. A manual
/// "Update" in the app is not limited by this.
pub const MAX_AUTO_ATTEMPTS: i64 = 3;

pub const AUTO_TRIGGERED: &str = "auto-triggered";
pub const ROLLED_BACK: &str = "rolled_back";

/// The build to push to a device that just came online, if any.
pub fn plan(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
) -> QueryResult<Option<FirmwareBuild>> {
    let Some(build) = db::latest_success_build(conn, device_id)? else {
        return Ok(None);
    };
    if build.user_id != user_id {
        return Ok(None);
    }
    let artifact_ok = build
        .artifact_path
        .as_deref()
        .map(|p| std::path::Path::new(p).exists())
        .unwrap_or(false);
    if !artifact_ok {
        log::warn!(
            "[ota] auto-trigger skipped: artifact missing on disk for build={} device={device_id}",
            build.id
        );
        return Ok(None);
    }

    let fw = db::get_device_firmware(conn, device_id)?;
    if fw.as_ref().and_then(|f| f.current_version.as_deref()) == Some(build.version.as_str()) {
        return Ok(None);
    }
    if let Some(f) = &fw {
        if f.ota_status == ROLLED_BACK && f.target_version.as_deref() == Some(build.version.as_str())
        {
            return Ok(None);
        }
    }

    let attempts: i64 = ota_events::table
        .filter(
            ota_events::device_id
                .eq(device_id)
                .and(ota_events::version.eq(&build.version))
                .and(ota_events::phase.eq(AUTO_TRIGGERED)),
        )
        .count()
        .get_result(conn)?;
    if attempts >= MAX_AUTO_ATTEMPTS {
        log::warn!(
            "[ota] auto-trigger skipped: v{} already sent to device={device_id} {attempts} times",
            build.version
        );
        return Ok(None);
    }
    Ok(Some(build))
}

/// Record that `build` was pushed automatically (counts toward the limit).
pub fn record(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    build: &FirmwareBuild,
) -> QueryResult<()> {
    db::set_target(conn, device_id, &build.version)?;
    db::insert_event(conn, device_id, user_id, &build.version, AUTO_TRIGGERED, None)
}

/// The OTA command for `build`: (topic, payload).
pub fn manifest(user_id: &str, device_id: &str, build: &FirmwareBuild) -> (String, Vec<u8>) {
    let base_url = std::env::var("NEXORA_FIRMWARE_BASE_URL")
        .unwrap_or_else(|_| "https://127.0.0.1:8443".to_string());
    let url = format!(
        "{}/firmware/{}/binary?token={}",
        base_url.trim_end_matches('/'),
        build.id,
        crate::tokens::create_download_token(&build.id)
    );
    let expires = chrono::Utc::now().timestamp() + 3600;
    let signatures = super::signing::sign_manifest(
        &build.version,
        &url,
        build.sha256.as_deref().unwrap_or_default(),
        i64::from(build.size.unwrap_or_default()),
        expires,
    );
    let manifest = serde_json::json!({
        "build_id": build.id, "version": build.version, "url": url,
        "sha256": build.sha256, "size": build.size, "expires": expires,
        // The first key's for single-key firmware, and every key's.
        "signature": signatures.first().cloned().unwrap_or_default(), "signatures": signatures,
    });
    (
        format!("home/{user_id}/devices/{device_id}/ota/cmd"),
        manifest.to_string().into_bytes(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use diesel::connection::SimpleConnection;
    use diesel_migrations::MigrationHarness;

    fn setup() -> (SqliteConnection, std::path::PathBuf) {
        let mut conn = SqliteConnection::establish(":memory:").unwrap();
        conn.run_pending_migrations(crate::db::MIGRATIONS).unwrap();
        let artifact =
            std::env::temp_dir().join(format!("nexora-auto-{}.bin", uuid::Uuid::new_v4()));
        std::fs::write(&artifact, b"img").unwrap();
        conn.batch_execute(&format!(
            "INSERT INTO users (id, name, email, mqtt_secret, created_at)
               VALUES ('u1', 'T', 't@x', 's', '2026-01-01 00:00:00');
             INSERT INTO managed_devices (id, user_id, name, created_at, updated_at)
               VALUES ('d1', 'u1', 'Board', '2026-01-01 00:00:00', '2026-01-01 00:00:00');
             INSERT INTO firmware_builds (id, user_id, device_id, version, status, sha256, size, artifact_path, created_at)
               VALUES ('b2', 'u1', 'd1', '0.0.2', 'success', 'abc', 3, '{}', '2026-01-02 00:00:00');",
            artifact.display()
        ))
        .unwrap();
        (conn, artifact)
    }

    /// Simulates a device reconnecting: plan, and if planned, record the push.
    fn reconnect(conn: &mut SqliteConnection) -> bool {
        match plan(conn, "u1", "d1").unwrap() {
            Some(b) => {
                record(conn, "u1", "d1", &b).unwrap();
                true
            }
            None => false,
        }
    }

    #[test]
    fn a_new_build_is_delivered_when_the_device_comes_online() {
        let (mut conn, a) = setup();
        db::record_report(&mut conn, "u1", "d1", "fw", "0.0.1").unwrap();
        assert!(reconnect(&mut conn));
        std::fs::remove_file(a).ok();
    }

    #[test]
    fn nothing_is_sent_once_the_device_runs_the_build() {
        let (mut conn, a) = setup();
        db::record_report(&mut conn, "u1", "d1", "fw", "0.0.2").unwrap();
        assert!(!reconnect(&mut conn));
        std::fs::remove_file(a).ok();
    }

    #[test]
    fn a_build_that_keeps_failing_stops_after_the_limit() {
        let (mut conn, a) = setup();
        db::record_report(&mut conn, "u1", "d1", "fw", "0.0.1").unwrap();
        let mut sent = 0;
        for _ in 0..10 {
            if reconnect(&mut conn) {
                sent += 1;
                let failed = r#"{"phase":"failed","version":"0.0.1","detail":"HTTP -1"}"#;
                db::record_report(&mut conn, "u1", "d1", "ota/status", failed).unwrap();
            }
        }
        assert_eq!(sent, MAX_AUTO_ATTEMPTS);
        std::fs::remove_file(a).ok();
    }

    #[test]
    fn a_rolled_back_build_is_not_resent() {
        let (mut conn, a) = setup();
        db::record_report(&mut conn, "u1", "d1", "fw", "0.0.1").unwrap();
        assert!(reconnect(&mut conn));
        // The image downloads and applies, then the bootloader rolls back and
        // the device comes back on the old version.
        let applied = r#"{"phase":"applied","version":"0.0.1","detail":"0.0.2"}"#;
        db::record_report(&mut conn, "u1", "d1", "ota/status", applied).unwrap();
        db::record_report(&mut conn, "u1", "d1", "fw", "0.0.1").unwrap();

        let fw = db::get_device_firmware(&mut conn, "d1").unwrap().unwrap();
        assert_eq!(fw.ota_status, ROLLED_BACK);
        assert!(fw.last_error.unwrap().contains("0.0.1"));
        assert!(!reconnect(&mut conn), "a rolled-back build must not be pushed again");
        std::fs::remove_file(a).ok();
    }

    #[test]
    fn a_successful_update_is_not_mistaken_for_a_rollback() {
        let (mut conn, a) = setup();
        db::record_report(&mut conn, "u1", "d1", "fw", "0.0.1").unwrap();
        assert!(reconnect(&mut conn));
        let applied = r#"{"phase":"applied","version":"0.0.1","detail":"0.0.2"}"#;
        db::record_report(&mut conn, "u1", "d1", "ota/status", applied).unwrap();
        // The stamped image reports the build's version after the reboot.
        db::record_report(&mut conn, "u1", "d1", "fw", "0.0.2").unwrap();

        let fw = db::get_device_firmware(&mut conn, "d1").unwrap().unwrap();
        assert_eq!(fw.ota_status, "idle");
        assert_eq!(fw.last_error, None);
        assert!(!reconnect(&mut conn), "the device already runs the build");
        std::fs::remove_file(a).ok();
    }

    #[test]
    fn a_different_version_after_applying_is_not_a_rollback() {
        // e.g. flashed over USB meanwhile: not the version it had before.
        let (mut conn, a) = setup();
        db::record_report(&mut conn, "u1", "d1", "fw", "0.0.1").unwrap();
        reconnect(&mut conn);
        let applied = r#"{"phase":"applied","version":"0.0.1"}"#;
        db::record_report(&mut conn, "u1", "d1", "ota/status", applied).unwrap();
        db::record_report(&mut conn, "u1", "d1", "fw", "9.9.9").unwrap();

        let fw = db::get_device_firmware(&mut conn, "d1").unwrap().unwrap();
        assert_ne!(fw.ota_status, ROLLED_BACK);
        std::fs::remove_file(a).ok();
    }

    #[test]
    fn a_newer_build_is_sent_after_a_rollback() {
        let (mut conn, a) = setup();
        db::record_report(&mut conn, "u1", "d1", "fw", "0.0.1").unwrap();
        reconnect(&mut conn);
        let applied = r#"{"phase":"applied","version":"0.0.1"}"#;
        db::record_report(&mut conn, "u1", "d1", "ota/status", applied).unwrap();
        db::record_report(&mut conn, "u1", "d1", "fw", "0.0.1").unwrap();

        conn.batch_execute(&format!(
            "INSERT INTO firmware_builds (id, user_id, device_id, version, status, sha256, size, artifact_path, created_at)
               VALUES ('b3', 'u1', 'd1', '0.0.3', 'success', 'def', 3, '{}', '2026-01-03 00:00:00');",
            a.display()
        ))
        .unwrap();
        assert!(reconnect(&mut conn), "a fixed build must still be delivered");
        std::fs::remove_file(a).ok();
    }
}
