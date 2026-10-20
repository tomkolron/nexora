use chrono::NaiveDateTime;
use diesel::prelude::*;
use serde::Serialize;

#[derive(Queryable, Selectable, Serialize, Debug, Clone)]
#[diesel(table_name = crate::schema::firmware_builds)]
pub struct FirmwareBuild {
    pub id: String,
    pub user_id: String,
    pub device_id: String,
    pub version: String,
    pub status: String,
    pub sha256: Option<String>,
    pub size: Option<i32>,
    pub artifact_path: Option<String>,
    pub log: Option<String>,
    pub created_at: NaiveDateTime,
    pub board: Option<String>,
    pub started_at: Option<NaiveDateTime>,
    pub finished_at: Option<NaiveDateTime>,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::firmware_builds)]
pub struct NewFirmwareBuild {
    pub id: String,
    pub user_id: String,
    pub device_id: String,
    pub version: String,
    pub status: String,
    pub board: Option<String>,
}

/// Editable per-device firmware source (canonical sketch) + board + merge mode.
#[derive(Queryable, Selectable, Serialize, Debug, Clone)]
#[diesel(table_name = crate::schema::device_sketch)]
pub struct DeviceSketch {
    pub device_id: String,
    pub board: String,
    pub source: String,
    pub mode: String,
    pub base_hash: Option<String>,
    pub updated_at: NaiveDateTime,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::device_sketch)]
pub struct NewDeviceSketch {
    pub device_id: String,
    pub board: String,
    pub source: String,
    pub mode: String,
}

#[derive(Queryable, Selectable, Serialize, Debug, Clone)]
#[diesel(table_name = crate::schema::device_firmware)]
pub struct DeviceFirmware {
    pub device_id: String,
    pub current_version: Option<String>,
    pub target_version: Option<String>,
    pub ota_status: String,
    pub ota_progress: i32,
    pub last_error: Option<String>,
    pub last_ota_at: Option<NaiveDateTime>,
    pub updated_at: NaiveDateTime,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::device_firmware)]
pub struct NewDeviceFirmware {
    pub device_id: String,
}

#[derive(Queryable, Selectable, Serialize, Debug, Clone)]
#[diesel(table_name = crate::schema::ota_events)]
pub struct OtaEvent {
    pub id: String,
    pub device_id: String,
    pub user_id: String,
    pub version: String,
    pub phase: String,
    pub detail: Option<String>,
    pub created_at: NaiveDateTime,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::ota_events)]
pub struct NewOtaEvent {
    pub id: String,
    pub device_id: String,
    pub user_id: String,
    pub version: String,
    pub phase: String,
    pub detail: Option<String>,
}
