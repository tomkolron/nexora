use chrono::NaiveDateTime;
use diesel::prelude::*;
use serde::Serialize;

use super::rules::{Action, Finding, Severity, SubjectKind};

#[derive(Queryable, Selectable, Debug, Clone)]
#[diesel(table_name = crate::schema::device_health)]
pub struct DeviceHealth {
    pub user_id: String,
    pub device_id: String,
    pub status: String,
    pub status_changed_at: NaiveDateTime,
    pub last_seen_at: Option<NaiveDateTime>,
    pub rssi: Option<i32>,
    pub uptime_s: Option<i64>,
    pub free_heap: Option<i32>,
    pub min_free_heap: Option<i32>,
    pub reset_reason: Option<String>,
    pub heartbeat_at: Option<NaiveDateTime>,
}

#[derive(Queryable, Selectable, Debug, Clone)]
#[diesel(table_name = crate::schema::health_issues)]
pub struct HealthIssue {
    pub id: String,
    pub user_id: String,
    pub subject_kind: String,
    pub subject_id: String,
    pub code: String,
    pub severity: String,
    pub title: String,
    pub detail: String,
    pub first_seen_at: NaiveDateTime,
    pub last_seen_at: NaiveDateTime,
    pub resolved_at: Option<NaiveDateTime>,
    pub dismissed_at: Option<NaiveDateTime>,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::health_issues)]
pub struct NewHealthIssue<'a> {
    pub id: String,
    pub user_id: &'a str,
    pub subject_kind: &'a str,
    pub subject_id: &'a str,
    pub code: &'a str,
    pub severity: &'a str,
    pub title: &'a str,
    pub detail: &'a str,
    pub first_seen_at: NaiveDateTime,
    pub last_seen_at: NaiveDateTime,
}

/// Vitals a device reports, from its `health` heartbeat or (older firmware)
/// the system-info line it logs on every connect.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Vitals {
    pub rssi: Option<i32>,
    pub uptime_s: Option<i64>,
    pub free_heap: Option<i32>,
    pub min_free_heap: Option<i32>,
    pub reset_reason: Option<String>,
}

// ── API ───────────────────────────────────────────────────────────────────────

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct HealthSummary {
    pub critical: i64,
    pub warning: i64,
    pub info: i64,
}

#[derive(Serialize, Debug)]
pub struct HealthDeviceRow {
    pub id: String,
    /// "esp32" | "integration"
    pub kind: &'static str,
    pub name: String,
    pub room_id: Option<String>,
    pub room_name: Option<String>,
    /// For integration devices: the integration it belongs to.
    pub integration_id: Option<String>,
    pub integration_name: Option<String>,
    /// "online" | "offline" | "unknown" | "error"
    pub status: String,
    pub last_seen_at: Option<NaiveDateTime>,
    pub rssi: Option<i32>,
    pub signal: Option<&'static str>,
    pub fw_version: Option<String>,
    pub uptime_s: Option<i64>,
    pub free_heap: Option<i32>,
    pub reconnects_24h: i64,
    /// Firmware that takes the `restart` command.
    pub can_restart: bool,
    /// Most severe open issue, if any.
    pub worst: Option<Severity>,
}

#[derive(Serialize, Debug)]
pub struct HealthIssueView {
    pub id: String,
    pub subject_kind: SubjectKind,
    pub subject_id: String,
    pub subject_name: String,
    pub code: &'static str,
    pub severity: Severity,
    pub title: String,
    pub detail: String,
    pub suggestion: &'static str,
    pub action: Option<Action>,
    pub action_target: Option<String>,
    pub first_seen_at: NaiveDateTime,
}

impl HealthIssueView {
    pub fn new(id: String, first_seen_at: NaiveDateTime, f: Finding) -> Self {
        Self {
            id,
            subject_kind: f.subject_kind,
            subject_id: f.subject_id,
            subject_name: f.subject_name,
            code: f.code,
            severity: f.severity,
            title: f.title,
            detail: f.detail,
            suggestion: f.suggestion,
            action: f.action,
            action_target: f.action_target,
            first_seen_at,
        }
    }
}

#[derive(Serialize, Debug)]
pub struct HealthOverview {
    pub generated_at: NaiveDateTime,
    pub summary: HealthSummary,
    pub devices: Vec<HealthDeviceRow>,
    pub issues: Vec<HealthIssueView>,
}
