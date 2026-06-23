use chrono::Utc;
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use uuid::Uuid;

use super::models::{
    DeviceFirmware, FirmwareBuild, NewDeviceFirmware, NewFirmwareBuild, NewOtaEvent, OtaEvent,
};
use crate::schema::{device_firmware, firmware_builds, ota_events};

// ── Builds ────────────────────────────────────────────────────────────────────

pub fn create_build(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    version: &str,
) -> QueryResult<FirmwareBuild> {
    let new = NewFirmwareBuild {
        id: Uuid::new_v4().to_string(),
        user_id: user_id.to_string(),
        device_id: device_id.to_string(),
        version: version.to_string(),
        status: "building".to_string(),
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
        return Ok(true);
    }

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
