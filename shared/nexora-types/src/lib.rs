use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use ts_rs::TS;

pub mod presence;

pub use presence::{
    ArpEntry, MacAddr, PresenceAutomation, PresenceState, PresenceSubject, ProbeCmd, ProbeReply,
};

// ── Rooms (called Templates in the backend DB) ────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Room {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub position: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RoomComponent {
    pub id: String,
    pub room_id: String,
    pub component_type: String,
    pub label: String,
    pub topic_suffix: String,
    pub cmd_suffix: Option<String>,
    pub config: String,
    pub grid_x: i32,
    pub grid_y: i32,
    pub grid_w: i32,
    pub grid_h: i32,
}

// ── Devices ───────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Device {
    pub id: String,
    pub user_id: String,
    pub room_id: Option<String>,
    pub name: String,
}

/// One key→value entry for a device's live state (stored locally per topic key).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeviceStateEntry {
    pub device_id: String,
    pub key: String,
    pub value: String,
    pub updated_at: i64,
}

// ── Commands ──────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Command {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub icon: String,
    pub color: String,
    /// Decoded actions map (device_key → "on" | "off").
    pub actions: HashMap<String, String>,
    pub show_on_home: bool,
}

// ── User (subset used by the Tauri app) ──────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UserConfig {
    pub id: String,
    pub name: String,
    pub email: String,
    pub mqtt_secret: String,
    pub home_commands_position: i32,
    pub mqtt_broker: String,
    pub mqtt_port: u16,
    pub mqtt_tls: bool,
}

// ── LAN discovery types (match NexoraLan plugin definitions) ─────────────────

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, rename_all = "camelCase")]
pub struct LanDevice {
    pub device_id: String,
    pub ip: String,
    pub port: u16,
    pub fw: String,
    pub caps: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, rename_all = "camelCase")]
pub struct StateUpdate {
    pub device_id: String,
    pub entries: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, rename_all = "camelCase")]
pub struct PingResult {
    pub rtt_ms: u32,
    pub fw: String,
    pub uptime: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, rename_all = "camelCase")]
pub struct SendCommandResult {
    pub ok: bool,
    pub rtt_ms: u32,
}

// ── MQTT ──────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MqttMessage {
    pub topic: String,
    pub payload: String,
}

// ── Sync ──────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum SyncStatus {
    Online,
    Offline,
    Syncing,
}

// ── BLE ───────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, rename_all = "camelCase")]
pub struct BleDevice {
    pub device_id: String,
    pub name: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_bindings() {
        Room::export_all().unwrap();
        RoomComponent::export_all().unwrap();
        Device::export_all().unwrap();
        DeviceStateEntry::export_all().unwrap();
        Command::export_all().unwrap();
        UserConfig::export_all().unwrap();
        LanDevice::export_all().unwrap();
        StateUpdate::export_all().unwrap();
        PingResult::export_all().unwrap();
        SendCommandResult::export_all().unwrap();
        MqttMessage::export_all().unwrap();
        SyncStatus::export_all().unwrap();
        BleDevice::export_all().unwrap();
        MacAddr::export_all().unwrap();
        ArpEntry::export_all().unwrap();
        ProbeReply::export_all().unwrap();
        PresenceState::export_all().unwrap();
        PresenceSubject::export_all().unwrap();
        PresenceAutomation::export_all().unwrap();
    }
}
