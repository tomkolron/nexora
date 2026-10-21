//! Each device's OTA progress as one retained MQTT message, so every client —
//! not just the one that pressed "Build & Update" — shows the device as
//! building or updating and won't start a second build over it.
//!
//! The state is derived from the database (firmware_builds + device_firmware)
//! rather than tracked separately, so publishing it is idempotent: any change
//! re-publishes `current()`, whatever order the changes arrived in.

use chrono::{NaiveDateTime, Utc};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::{AsyncClient, QoS};
use serde::Serialize;

use crate::schema::firmware_builds;

/// How long a build row may say "building" before it's treated as abandoned.
/// Builds queue behind each other (one compile at a time, up to 15 min each),
/// so this is generous; rows a restart interrupted are failed at startup.
const BUILD_WINDOW_SECS: i64 = 60 * 60;
/// How long after an OTA is sent the device counts as updating if it never
/// reports back. A normal update takes well under a minute.
const DEPLOY_WINDOW_SECS: i64 = 5 * 60;

/// device_firmware.ota_status values that mean an update is on its way.
const IN_FLIGHT: [&str; 3] = ["pending", "downloading", "applied"];

#[derive(Serialize, Debug, PartialEq)]
pub struct OtaState {
    /// "building" | "deploying" | "idle"
    pub phase: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// Unix seconds after which clients stop trusting this state (the server
    /// may have died before it could publish "idle").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub until: Option<i64>,
    /// Where in the phase it is, for a progress display: "queued" (waiting
    /// for another build) or "compiling" while building; "sending",
    /// "downloading" or "restarting" while deploying.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<&'static str>,
    /// Unix seconds the current step began.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<i64>,
    /// While compiling: how many seconds a build like this usually takes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimate: Option<i64>,
    /// While downloading: percent, from firmware that reports it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<i32>,
}

impl OtaState {
    fn idle() -> Self {
        Self { phase: "idle", version: None, until: None, step: None, since: None, estimate: None, progress: None }
    }

    pub fn is_idle(&self) -> bool {
        self.phase == "idle"
    }
}

pub fn topic(user_id: &str, device_id: &str) -> String {
    format!("home/{user_id}/devices/{device_id}/ota/state")
}

pub fn current(conn: &mut SqliteConnection, device_id: &str) -> QueryResult<OtaState> {
    current_at(conn, device_id, Utc::now().naive_utc())
}

fn current_at(
    conn: &mut SqliteConnection,
    device_id: &str,
    now: NaiveDateTime,
) -> QueryResult<OtaState> {
    let building: Option<(String, NaiveDateTime, Option<NaiveDateTime>, Option<String>)> = firmware_builds::table
        .filter(
            firmware_builds::device_id
                .eq(device_id)
                .and(firmware_builds::status.eq("building"))
                .and(firmware_builds::created_at.gt(now - chrono::Duration::seconds(BUILD_WINDOW_SECS))),
        )
        .order(firmware_builds::created_at.desc())
        .select((
            firmware_builds::version,
            firmware_builds::created_at,
            firmware_builds::started_at,
            firmware_builds::board,
        ))
        .first(conn)
        .optional()?;
    if let Some((version, created, compiling, board)) = building {
        return Ok(OtaState {
            phase: "building",
            version: Some(version),
            until: Some(created.and_utc().timestamp() + BUILD_WINDOW_SECS),
            step: Some(if compiling.is_some() { "compiling" } else { "queued" }),
            since: Some(compiling.unwrap_or(created).and_utc().timestamp()),
            estimate: super::db::typical_build_secs(conn, board.as_deref())?,
            progress: None,
        });
    }

    if let Some(fw) = super::db::get_device_firmware(conn, device_id)? {
        let sent = fw.last_ota_at.filter(|t| *t > now - chrono::Duration::seconds(DEPLOY_WINDOW_SECS));
        if let (true, Some(sent)) = (IN_FLIGHT.contains(&fw.ota_status.as_str()), sent) {
            return Ok(OtaState {
                phase: "deploying",
                version: fw.target_version,
                until: Some(sent.and_utc().timestamp() + DEPLOY_WINDOW_SECS),
                step: Some(match fw.ota_status.as_str() {
                    "downloading" => "downloading",
                    "applied" => "restarting",
                    _ => "sending",
                }),
                since: Some(sent.and_utc().timestamp()),
                estimate: None,
                progress: (fw.ota_status == "downloading" && fw.ota_progress > 0).then_some(fw.ota_progress),
            });
        }
    }
    Ok(OtaState::idle())
}

fn payload(state: &OtaState) -> Vec<u8> {
    serde_json::to_vec(state).unwrap_or_default()
}

/// Publishes the device's current state (retained). Errors are logged, never
/// returned: a missed publish only delays what clients show.
pub async fn publish(conn: &mut SqliteConnection, mqtt: &AsyncClient, user_id: &str, device_id: &str) {
    match current(conn, device_id) {
        Ok(s) => {
            if let Err(e) = mqtt
                .publish(topic(user_id, device_id), QoS::AtLeastOnce, true, payload(&s))
                .await
            {
                log::error!("[ota] publishing state for device={device_id}: {e}");
            }
        }
        Err(e) => log::error!("[ota] reading state for device={device_id}: {e}"),
    }
}

/// `publish` for threads outside the async runtime (the MQTT ingest writer).
pub fn try_publish(conn: &mut SqliteConnection, mqtt: &AsyncClient, user_id: &str, device_id: &str) {
    match current(conn, device_id) {
        Ok(s) => {
            if let Err(e) = mqtt.try_publish(topic(user_id, device_id), QoS::AtLeastOnce, true, payload(&s)) {
                log::error!("[ota] publishing state for device={device_id}: {e}");
            }
        }
        Err(e) => log::error!("[ota] reading state for device={device_id}: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use diesel::connection::SimpleConnection;
    use diesel_migrations::MigrationHarness;

    fn setup() -> SqliteConnection {
        let mut conn = SqliteConnection::establish(":memory:").unwrap();
        conn.run_pending_migrations(crate::db::MIGRATIONS).unwrap();
        conn.batch_execute(
            "INSERT INTO users (id, name, email, mqtt_secret, created_at)
               VALUES ('u1', 'T', 't@x', 's', '2026-01-01 00:00:00');
             INSERT INTO managed_devices (id, user_id, name, created_at, updated_at)
               VALUES ('d1', 'u1', 'Board', '2026-01-01 00:00:00', '2026-01-01 00:00:00');",
        )
        .unwrap();
        conn
    }

    fn at(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").unwrap()
    }

    #[test]
    fn a_device_with_no_history_is_idle() {
        let mut conn = setup();
        assert_eq!(current(&mut conn, "d1").unwrap(), OtaState::idle());
    }

    #[test]
    fn a_running_build_is_building_until_it_finishes_or_goes_stale() {
        let mut conn = setup();
        let b = super::super::db::create_build(&mut conn, "u1", "d1", "0.0.7", None).unwrap();
        let s = current(&mut conn, "d1").unwrap();
        assert_eq!(s.phase, "building");
        assert_eq!(s.version.as_deref(), Some("0.0.7"));

        let later = b.created_at + chrono::Duration::seconds(BUILD_WINDOW_SECS + 1);
        assert!(current_at(&mut conn, "d1", later).unwrap().is_idle(), "abandoned build");

        super::super::db::finish_build(&mut conn, &b.id, "success", None, None, None, None).unwrap();
        assert!(current(&mut conn, "d1").unwrap().is_idle());
    }

    #[test]
    fn an_update_in_flight_is_deploying_until_the_device_reports_the_target() {
        let mut conn = setup();
        super::super::db::set_target(&mut conn, "d1", "0.0.8").unwrap();
        let s = current(&mut conn, "d1").unwrap();
        assert_eq!(s.phase, "deploying");
        assert_eq!(s.version.as_deref(), Some("0.0.8"));

        let now = Utc::now().naive_utc();
        let later = now + chrono::Duration::seconds(DEPLOY_WINDOW_SECS + 1);
        assert!(current_at(&mut conn, "d1", later).unwrap().is_idle(), "device never answered");

        super::super::db::record_report(&mut conn, "u1", "d1", "fw", "0.0.8").unwrap();
        assert!(current(&mut conn, "d1").unwrap().is_idle());
    }

    #[test]
    fn a_build_says_whether_it_is_queued_or_compiling_and_how_long_builds_take() {
        let mut conn = setup();
        // Two earlier builds on this board took 100 s and 140 s.
        conn.batch_execute(
            "INSERT INTO firmware_builds (id, user_id, device_id, version, status, board, created_at, started_at, finished_at) VALUES
               ('old1', 'u1', 'd1', '0.0.1', 'success', 'c3', '2026-01-01 00:00:00', '2026-01-01 00:00:00', '2026-01-01 00:01:40'),
               ('old2', 'u1', 'd1', '0.0.2', 'success', 'c3', '2026-01-02 00:00:00', '2026-01-02 00:00:00', '2026-01-02 00:02:20');",
        )
        .unwrap();
        let b = super::super::db::create_build(&mut conn, "u1", "d1", "0.0.3", Some("c3")).unwrap();
        let s = current(&mut conn, "d1").unwrap();
        assert_eq!(s.step, Some("queued"));
        assert_eq!(s.since, Some(b.created_at.and_utc().timestamp()));

        super::super::db::mark_build_started(&mut conn, &b.id).unwrap();
        let s = current(&mut conn, "d1").unwrap();
        assert_eq!(s.step, Some("compiling"));
        assert_eq!(s.estimate, Some(140), "median of the board's recent builds");
        assert!(s.since.unwrap() >= b.created_at.and_utc().timestamp());
    }

    #[test]
    fn download_progress_moves_the_number_without_flooding_the_event_log() {
        let mut conn = setup();
        let events = |conn: &mut SqliteConnection| -> i64 {
            crate::schema::ota_events::table.count().get_result(conn).unwrap()
        };
        super::super::db::set_target(&mut conn, "d1", "0.0.8").unwrap();
        let report = |conn: &mut SqliteConnection, body: &str| {
            super::super::db::record_report(conn, "u1", "d1", "ota/status", body).unwrap();
        };
        report(&mut conn, r#"{"phase":"downloading","version":"0.0.7"}"#);
        let before = events(&mut conn);
        let s = current(&mut conn, "d1").unwrap();
        assert_eq!((s.step, s.progress), (Some("downloading"), None));

        report(&mut conn, r#"{"phase":"downloading","version":"0.0.7","progress":40}"#);
        report(&mut conn, r#"{"phase":"downloading","version":"0.0.7","progress":50}"#);
        assert_eq!(events(&mut conn), before, "ticks are not events");
        assert_eq!(current(&mut conn, "d1").unwrap().progress, Some(50));

        report(&mut conn, r#"{"phase":"applied","version":"0.0.7"}"#);
        let s = current(&mut conn, "d1").unwrap();
        assert_eq!((s.step, s.progress), (Some("restarting"), None));
    }

    #[test]
    fn a_failed_update_is_not_in_flight() {
        let mut conn = setup();
        super::super::db::set_target(&mut conn, "d1", "0.0.8").unwrap();
        super::super::db::record_report(
            &mut conn,
            "u1",
            "d1",
            "ota/status",
            r#"{"phase":"failed","version":"0.0.8","detail":"sha mismatch"}"#,
        )
        .unwrap();
        assert!(current(&mut conn, "d1").unwrap().is_idle());
    }

    #[test]
    fn the_payload_carries_phase_version_and_expiry() {
        let mut conn = setup();
        conn.batch_execute(
            "INSERT INTO firmware_builds (id, user_id, device_id, version, status, created_at)
               VALUES ('b1', 'u1', 'd1', '0.0.9', 'building', '2026-01-01 00:00:00');",
        )
        .unwrap();
        let s = current_at(&mut conn, "d1", at("2026-01-01 00:01:00")).unwrap();
        let v: serde_json::Value = serde_json::from_slice(&payload(&s)).unwrap();
        assert_eq!(v["phase"], "building");
        assert_eq!(v["version"], "0.0.9");
        assert_eq!(v["until"], at("2026-01-01 00:00:00").and_utc().timestamp() + BUILD_WINDOW_SECS);
        assert_eq!(serde_json::to_value(OtaState::idle()).unwrap(), serde_json::json!({"phase": "idle"}));
    }
}
