use chrono::Utc;
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use uuid::Uuid;

use super::models::{
    DeviceFirmware, DeviceSketch, FirmwareBuild, NewDeviceFirmware, NewDeviceSketch,
    NewFirmwareBuild, NewOtaEvent, OtaEvent,
};
use crate::schema::{device_firmware, device_sketch, firmware_builds, ota_events};

// ── Builds ────────────────────────────────────────────────────────────────────

pub fn create_build(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    version: &str,
    board: Option<&str>,
) -> QueryResult<FirmwareBuild> {
    let new = NewFirmwareBuild {
        id: Uuid::new_v4().to_string(),
        user_id: user_id.to_string(),
        device_id: device_id.to_string(),
        version: version.to_string(),
        status: "building".to_string(),
        board: board.map(str::to_string),
    };
    diesel::insert_into(firmware_builds::table)
        .values(&new)
        .execute(conn)?;
    firmware_builds::table.find(&new.id).first(conn)
}

#[allow(clippy::too_many_arguments)]
pub fn finish_build(
    conn: &mut SqliteConnection,
    id: &str,
    status: &str,
    sha256: Option<&str>,
    size: Option<i32>,
    artifact_path: Option<&str>,
    log: Option<&str>,
) -> QueryResult<usize> {
    diesel::update(firmware_builds::table.find(id))
        .set((
            firmware_builds::status.eq(status),
            firmware_builds::sha256.eq(sha256),
            firmware_builds::size.eq(size),
            firmware_builds::artifact_path.eq(artifact_path),
            firmware_builds::log.eq(log),
        ))
        .execute(conn)
}

/// Fails every build still marked "building". Called at startup: the task that
/// would have finished them died with the previous process. Returns the
/// (user_id, device_id) of each so their OTA state can be re-published.
pub fn fail_interrupted_builds(conn: &mut SqliteConnection) -> QueryResult<Vec<(String, String)>> {
    let stuck = firmware_builds::table.filter(firmware_builds::status.eq("building"));
    let devices = stuck
        .select((firmware_builds::user_id, firmware_builds::device_id))
        .distinct()
        .load(conn)?;
    diesel::update(stuck)
        .set((
            firmware_builds::status.eq("failed"),
            firmware_builds::log.eq("interrupted by a server restart"),
        ))
        .execute(conn)?;
    Ok(devices)
}

pub fn get_build(conn: &mut SqliteConnection, id: &str) -> QueryResult<Option<FirmwareBuild>> {
    firmware_builds::table.find(id).first(conn).optional()
}

pub fn latest_success_build(
    conn: &mut SqliteConnection,
    device_id: &str,
) -> QueryResult<Option<FirmwareBuild>> {
    firmware_builds::table
        .filter(
            firmware_builds::device_id
                .eq(device_id)
                .and(firmware_builds::status.eq("success")),
        )
        .order(firmware_builds::created_at.desc())
        .first(conn)
        .optional()
}

// ── Per-device firmware state ──────────────────────────────────────────────────

fn ensure_row(conn: &mut SqliteConnection, device_id: &str) -> QueryResult<()> {
    diesel::insert_or_ignore_into(device_firmware::table)
        .values(NewDeviceFirmware {
            device_id: device_id.to_string(),
        })
        .execute(conn)?;
    Ok(())
}

pub fn get_device_firmware(
    conn: &mut SqliteConnection,
    device_id: &str,
) -> QueryResult<Option<DeviceFirmware>> {
    device_firmware::table
        .find(device_id)
        .first(conn)
        .optional()
}

/// Mark a device as targeted for an OTA (called on trigger).
pub fn set_target(conn: &mut SqliteConnection, device_id: &str, version: &str) -> QueryResult<()> {
    ensure_row(conn, device_id)?;
    diesel::update(device_firmware::table.find(device_id))
        .set((
            device_firmware::target_version.eq(version),
            device_firmware::ota_status.eq("pending"),
            device_firmware::ota_progress.eq(0),
            device_firmware::last_error.eq::<Option<String>>(None),
            device_firmware::last_ota_at.eq(Utc::now().naive_utc()),
            device_firmware::updated_at.eq(Utc::now().naive_utc()),
        ))
        .execute(conn)?;
    Ok(())
}

pub fn recent_events(
    conn: &mut SqliteConnection,
    device_id: &str,
    limit: i64,
) -> QueryResult<Vec<OtaEvent>> {
    ota_events::table
        .filter(ota_events::device_id.eq(device_id))
        .order(ota_events::created_at.desc())
        .limit(limit)
        .load(conn)
}

pub fn insert_event(
    conn: &mut SqliteConnection,
    device_id: &str,
    user_id: &str,
    version: &str,
    phase: &str,
    detail: Option<&str>,
) -> QueryResult<()> {
    diesel::insert_into(ota_events::table)
        .values(NewOtaEvent {
            id: Uuid::new_v4().to_string(),
            device_id: device_id.to_string(),
            user_id: user_id.to_string(),
            version: version.to_string(),
            phase: phase.to_string(),
            detail: detail.map(str::to_string),
        })
        .execute(conn)
        .map(|_| ())
}

/// Record an inbound MQTT report (`fw` or `ota/status`) into device_firmware +
/// ota_events. Returns Ok(true) if the message was an OTA report (and handled).
pub fn record_report(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    suffix: &str,
    payload: &str,
) -> QueryResult<bool> {
    if suffix == "fw" {
        ensure_row(conn, device_id)?;
        // A device that applied an update and then comes back on the version it
        // had before was rolled back by the bootloader (the new image didn't
        // confirm itself healthy). Builds stamp their version into the image
        // (sketch::stamp_version), so a good update reports the target instead.
        // Record the rollback so the build isn't pushed again automatically.
        let before = get_device_firmware(conn, device_id)?;
        let rolled_back_from = before.as_ref().and_then(|f| {
            let back_on_previous = f.current_version.as_deref() == Some(payload);
            (f.ota_status == "applied" && back_on_previous)
                .then(|| f.target_version.clone())
                .flatten()
                .filter(|target| target != payload)
        });
        diesel::update(device_firmware::table.find(device_id))
            .set((
                device_firmware::current_version.eq(payload),
                device_firmware::updated_at.eq(Utc::now().naive_utc()),
            ))
            .execute(conn)?;
        // Reaching the targeted version means the OTA is complete → settle to idle.
        diesel::update(
            device_firmware::table
                .find(device_id)
                .filter(device_firmware::target_version.eq(payload)),
        )
        .set((
            device_firmware::ota_status.eq("idle"),
            device_firmware::ota_progress.eq(100),
            device_firmware::last_error.eq::<Option<String>>(None),
        ))
        .execute(conn)?;
        insert_event(conn, device_id, user_id, payload, "rebooted", None)?;
        if let Some(target) = rolled_back_from {
            let msg = format!("v{target} did not start; device rolled back to v{payload}");
            diesel::update(device_firmware::table.find(device_id))
                .set((
                    device_firmware::ota_status.eq(super::auto::ROLLED_BACK),
                    device_firmware::ota_progress.eq(0),
                    device_firmware::last_error.eq(Some(&msg)),
                ))
                .execute(conn)?;
            insert_event(
                conn,
                device_id,
                user_id,
                &target,
                super::auto::ROLLED_BACK,
                Some(&msg),
            )?;
            log::warn!("[ota] device={device_id}: {msg}");
        }
        return Ok(true);
    }

    // (device_sketch helpers live at the bottom of this file)
    if suffix == "ota/status" {
        // payload: {"phase":"downloading","version":"0.3.0","detail":"..."}
        let v: serde_json::Value = serde_json::from_str(payload).unwrap_or_default();
        let phase = v.get("phase").and_then(|p| p.as_str()).unwrap_or("unknown");
        let version = v.get("version").and_then(|p| p.as_str()).unwrap_or("");
        let detail = v.get("detail").and_then(|p| p.as_str());
        let progress = match phase {
            "downloading" => 25,
            "applied" => 90,
            "rebooted" => 100,
            "failed" => 0,
            _ => 0,
        };
        ensure_row(conn, device_id)?;
        diesel::update(device_firmware::table.find(device_id))
            .set((
                device_firmware::ota_status.eq(phase),
                device_firmware::ota_progress.eq(progress),
                device_firmware::last_error.eq(if phase == "failed" { detail } else { None }),
                device_firmware::updated_at.eq(Utc::now().naive_utc()),
            ))
            .execute(conn)?;
        insert_event(conn, device_id, user_id, version, phase, detail)?;
        return Ok(true);
    }

    Ok(false)
}

// ── Editable per-device sketch ─────────────────────────────────────────────────

pub fn get_sketch(
    conn: &mut SqliteConnection,
    device_id: &str,
) -> QueryResult<Option<DeviceSketch>> {
    device_sketch::table.find(device_id).first(conn).optional()
}

/// Insert or replace the stored sketch for a device.
pub fn upsert_sketch(
    conn: &mut SqliteConnection,
    device_id: &str,
    board: &str,
    source: &str,
    mode: &str,
) -> QueryResult<DeviceSketch> {
    diesel::replace_into(device_sketch::table)
        .values(NewDeviceSketch {
            device_id: device_id.to_string(),
            board: board.to_string(),
            source: source.to_string(),
            mode: mode.to_string(),
        })
        .execute(conn)?;
    device_sketch::table.find(device_id).first(conn)
}

/// Update only the source (used when merging component regions / saving edits).
pub fn set_sketch_source(
    conn: &mut SqliteConnection,
    device_id: &str,
    source: &str,
) -> QueryResult<usize> {
    diesel::update(device_sketch::table.find(device_id))
        .set((
            device_sketch::source.eq(source),
            device_sketch::updated_at.eq(Utc::now().naive_utc()),
        ))
        .execute(conn)
}

pub fn set_sketch_board(
    conn: &mut SqliteConnection,
    device_id: &str,
    board: &str,
) -> QueryResult<usize> {
    diesel::update(device_sketch::table.find(device_id))
        .set((
            device_sketch::board.eq(board),
            device_sketch::updated_at.eq(Utc::now().naive_utc()),
        ))
        .execute(conn)
}

pub fn set_sketch_mode(
    conn: &mut SqliteConnection,
    device_id: &str,
    mode: &str,
) -> QueryResult<usize> {
    diesel::update(device_sketch::table.find(device_id))
        .set((
            device_sketch::mode.eq(mode),
            device_sketch::updated_at.eq(Utc::now().naive_utc()),
        ))
        .execute(conn)
}

pub fn set_sketch_base_hash(
    conn: &mut SqliteConnection,
    device_id: &str,
    base_hash: &str,
) -> QueryResult<usize> {
    diesel::update(device_sketch::table.find(device_id))
        .set(device_sketch::base_hash.eq(base_hash))
        .execute(conn)
}
