//! Home health: per-device connectivity and vitals, connection history, and
//! proactive diagnosis of problems before the user runs into them.
//!
//! Ingest feeds observations (status / heartbeat / any message from a device)
//! into `device_health` and `device_events`. A monitor thread pings devices
//! that have gone quiet, marks the ones that stopped answering offline, and
//! re-evaluates every user's home once a minute, so the open issues on the
//! devices page are current even when nobody has the app open.

pub mod db;
pub mod models;
pub mod rules;
pub mod web;

pub use web::{dismiss_issue_api, health_overview_api, restart_device_api};

use std::collections::{HashMap, HashSet};
use std::time::{Duration as StdDuration, Instant};

use chrono::{NaiveDateTime, Utc};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::{AsyncClient, QoS};

use crate::db::DbPool;
use crate::integrations::db::list_all_integration_devices_for_user;
use crate::schema::{device_states, integrations, managed_devices};
use crate::templates::db::{list_managed_devices, list_templates};
use models::{HealthDeviceRow, HealthIssueView, HealthOverview, HealthSummary};
use rules::{
    CloudFacts, DeviceFacts, Finding, FirmwareFacts, IntegrationDeviceFacts, IntegrationFacts,
    SensorFacts, Severity,
};

const EVALUATE_EVERY: StdDuration = StdDuration::from_secs(60);
const PRUNE_EVERY: StdDuration = StdDuration::from_secs(3600);
/// Devices not heard from for this long get a `ping`; the `pong` they answer
/// with proves they're alive. Firmware with the heartbeat rarely needs one.
const PING_AFTER: chrono::Duration = chrono::Duration::seconds(90);

/// Component types whose state topics are periodic sensor readings.
const SENSOR_TYPES: [&str; 2] = ["gauge", "sensor"];

// ── Evaluation ────────────────────────────────────────────────────────────────

/// Everything known about `user_id`'s home: every device with its vitals, and
/// the issues found in it. Records the issues (opening, refreshing and
/// resolving them), so this is also what the monitor runs.
pub fn evaluate(
    conn: &mut SqliteConnection,
    user_id: &str,
    now: NaiveDateTime,
) -> QueryResult<HealthOverview> {
    let since = now - rules::COUNT_WINDOW;
    let devices = list_managed_devices(conn, user_id)?;
    let rooms: HashMap<String, String> = list_templates(conn, user_id)?
        .into_iter()
        .map(|t| (t.id, t.name))
        .collect();
    let health: HashMap<String, models::DeviceHealth> = db::list_for_user(conn, user_id)?
        .into_iter()
        .map(|h| (h.device_id.clone(), h))
        .collect();
    let connects = db::connect_counts(conn, user_id, since)?;
    let reboots = db::reboot_reasons(conn, user_id, since)?;
    // key ("{device}/{suffix}") → (state, updated_at)
    let states: HashMap<String, (String, NaiveDateTime)> = device_states::table
        .filter(device_states::user_id.eq(user_id))
        .select((
            device_states::device_id,
            device_states::state,
            device_states::updated_at,
        ))
        .load::<(String, String, NaiveDateTime)>(conn)?
        .into_iter()
        .map(|(k, s, t)| (k, (s, t)))
        .collect();

    let mut findings: Vec<Finding> = Vec::new();
    let mut rows: Vec<HealthDeviceRow> = Vec::new();

    for d in &devices {
        let h = health.get(&d.id);
        let fw = crate::ota::db::get_device_firmware(conn, &d.id)?;
        let latest_build = crate::ota::db::latest_success_build(conn, &d.id)?.map(|b| b.version);
        let components = crate::ota::web::device_components(conn, d, &d.id, user_id);

        let sensors = components
            .iter()
            .filter(|c| SENSOR_TYPES.contains(&c.component_type.as_str()))
            .map(|c| SensorFacts {
                label: c.label.clone(),
                last_report: states
                    .get(&format!("{}/{}", d.id, c.topic_suffix))
                    .map(|(_, t)| *t),
            })
            .collect();
        let cloud = components
            .iter()
            .filter(|c| c.component_type == "ac")
            .filter_map(|c| {
                let (status, since) = states.get(&format!("{}/{}/cloud", d.id, c.topic_suffix))?;
                Some(CloudFacts {
                    label: c.label.clone(),
                    room_id: d.template_id.clone(),
                    status: status.clone(),
                    since: *since,
                })
            })
            .collect();

        let facts = DeviceFacts {
            id: d.id.clone(),
            name: d.name.clone(),
            created_at: d.created_at,
            status: h.map_or("unknown".into(), |h| h.status.clone()),
            status_changed_at: h.map_or(d.created_at, |h| h.status_changed_at),
            last_seen_at: h.and_then(|h| h.last_seen_at),
            rssi: h.and_then(|h| h.rssi),
            min_free_heap: h.and_then(|h| h.min_free_heap),
            has_heartbeat: h.is_some_and(|h| h.heartbeat_at.is_some()),
            connects_24h: connects.get(&d.id).copied().unwrap_or(0),
            reboots_24h: reboots.get(&d.id).cloned().unwrap_or_default(),
            firmware: FirmwareFacts {
                current_version: fw.as_ref().and_then(|f| f.current_version.clone()),
                ota_status: fw.as_ref().map_or("idle".into(), |f| f.ota_status.clone()),
                target_version: fw.as_ref().and_then(|f| f.target_version.clone()),
                last_error: fw.as_ref().and_then(|f| f.last_error.clone()),
                latest_build,
            },
            sensors,
            cloud,
        };
        findings.extend(rules::diagnose_device(&facts, now));

        rows.push(HealthDeviceRow {
            id: d.id.clone(),
            kind: "esp32",
            name: d.name.clone(),
            room_id: d.template_id.clone(),
            room_name: d.template_id.as_ref().and_then(|id| rooms.get(id).cloned()),
            integration_id: None,
            integration_name: None,
            status: facts.status.clone(),
            last_seen_at: facts.last_seen_at,
            rssi: facts.rssi,
            signal: facts.rssi.filter(|r| *r < 0).map(rules::signal_label),
            fw_version: facts.firmware.current_version.clone(),
            uptime_s: h.and_then(|h| h.uptime_s),
            free_heap: h.and_then(|h| h.free_heap),
            reconnects_24h: facts.connects_24h,
            can_restart: facts.has_heartbeat,
            worst: None,
        });
    }

    // Integrations: only the columns needed, so credentials are never decrypted here.
    let ints: Vec<(String, String, String, Option<String>, NaiveDateTime)> = integrations::table
        .filter(integrations::user_id.eq(user_id))
        .select((
            integrations::id,
            integrations::name,
            integrations::status,
            integrations::error,
            integrations::created_at,
        ))
        .load(conn)?;
    let int_by_id: HashMap<&str, &(String, String, String, Option<String>, NaiveDateTime)> =
        ints.iter().map(|i| (i.0.as_str(), i)).collect();
    for (id, name, status, error, _) in &ints {
        findings.extend(rules::diagnose_integration(&IntegrationFacts {
            id: id.clone(),
            name: name.clone(),
            status: status.clone(),
            error: error.clone(),
        }));
    }
    for d in list_all_integration_devices_for_user(conn, user_id)? {
        let Some((int_id, int_name, int_status, _, int_created)) =
            int_by_id.get(d.integration_id.as_str()).copied()
        else {
            continue;
        };
        let facts = IntegrationDeviceFacts {
            id: d.id.clone(),
            name: d.name.clone(),
            integration_id: int_id.clone(),
            integration_status: int_status.clone(),
            updated_at: d.updated_at,
            integration_created_at: *int_created,
        };
        let finding = rules::diagnose_integration_device(&facts, now);
        let status = match int_status.as_str() {
            "error" => "error",
            _ if finding.is_some() => "offline",
            _ if d.updated_at.is_some() => "online",
            _ => "unknown",
        };
        findings.extend(finding);
        rows.push(HealthDeviceRow {
            id: d.id.clone(),
            kind: "integration",
            name: d.name.clone(),
            room_id: d.room_id.clone(),
            room_name: d.room_id.as_ref().and_then(|id| rooms.get(id).cloned()),
            integration_id: Some(int_id.clone()),
            integration_name: Some(int_name.clone()),
            status: status.into(),
            last_seen_at: d.updated_at,
            rssi: None,
            signal: None,
            fw_version: None,
            uptime_s: None,
            free_heap: None,
            reconnects_24h: 0,
            can_restart: false,
            worst: None,
        });
    }

    rules::sort_findings(&mut findings);
    let stored = db::sync_issues(conn, user_id, &findings, now)?;
    // Dismissed issues stay recorded (so they stay dismissed) but are not
    // shown, counted, or allowed to colour their device.
    let findings: Vec<(Finding, (String, NaiveDateTime))> = findings
        .into_iter()
        .zip(stored)
        .filter(|(_, (_, _, dismissed))| !dismissed)
        .map(|(f, (id, first_seen, _))| (f, (id, first_seen)))
        .collect();

    let mut worst: HashMap<String, Severity> = HashMap::new();
    let mut summary = HealthSummary::default();
    for (f, _) in &findings {
        let w = worst.entry(f.subject_id.clone()).or_insert(f.severity);
        *w = (*w).max(f.severity);
        match f.severity {
            Severity::Critical => summary.critical += 1,
            Severity::Warning => summary.warning += 1,
            Severity::Info => summary.info += 1,
        }
    }
    // An integration's problem is every one of its devices' problem.
    for r in &mut rows {
        let own = worst.get(&r.id).copied();
        let via = r
            .integration_id
            .as_ref()
            .and_then(|i| worst.get(i).copied());
        r.worst = own.max(via);
    }
    // Problems first, then by name, so the list reads top-down.
    rows.sort_by(|a, b| {
        b.worst
            .cmp(&a.worst)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let issues = findings
        .into_iter()
        .map(|(f, (id, first_seen))| HealthIssueView::new(id, first_seen, f))
        .collect();
    Ok(HealthOverview {
        generated_at: now,
        summary,
        devices: rows,
        issues,
    })
}

// ── Monitor ───────────────────────────────────────────────────────────────────

/// One monitor pass. `detect_offline` is false until the monitor has been up
/// long enough for every live device to have answered a ping — otherwise a
/// backend restart would mark the whole house offline. Returns the devices to
/// ping.
pub fn run_cycle(
    conn: &mut SqliteConnection,
    now: NaiveDateTime,
    detect_offline: bool,
    prune: bool,
) -> QueryResult<Vec<(String, String)>> {
    if detect_offline {
        let n = db::mark_quiet_offline(conn, now - rules::OFFLINE_AFTER, now)?;
        if n > 0 {
            log::info!("[health] {n} device(s) stopped responding");
        }
    }

    let device_owners: Vec<(String, String)> = managed_devices::table
        .select((managed_devices::user_id, managed_devices::id))
        .load(conn)?;
    let mut users: HashSet<String> = device_owners.iter().map(|(u, _)| u.clone()).collect();
    users.extend(
        integrations::table
            .select(integrations::user_id)
            .load::<String>(conn)?,
    );
    for user_id in &users {
        if let Err(e) = evaluate(conn, user_id, now) {
            log::error!("[health] evaluating user={user_id}: {e}");
        }
    }

    if prune {
        match db::prune(conn, now) {
            Ok(n) if n > 0 => log::info!("[health] pruned {n} old events/issues/log lines"),
            Ok(_) => {}
            Err(e) => log::error!("[health] prune failed: {e}"),
        }
    }

    // Quiet devices: never seen, or not since PING_AFTER.
    let seen: HashMap<(String, String), Option<NaiveDateTime>> =
        crate::schema::device_health::table
            .select((
                crate::schema::device_health::user_id,
                crate::schema::device_health::device_id,
                crate::schema::device_health::last_seen_at,
            ))
            .load::<(String, String, Option<NaiveDateTime>)>(conn)?
            .into_iter()
            .map(|(u, d, t)| ((u, d), t))
            .collect();
    Ok(device_owners
        .into_iter()
        .filter(|key| {
            seen.get(key)
                .copied()
                .flatten()
                .is_none_or(|t| now - t >= PING_AFTER)
        })
        .collect())
}

pub fn start(pool: DbPool, mqtt: AsyncClient) {
    std::thread::Builder::new()
        .name("home-health".into())
        .spawn(move || {
            let started = Instant::now();
            let grace = rules::OFFLINE_AFTER
                .to_std()
                .unwrap_or(StdDuration::from_secs(180));
            let mut last_prune: Option<Instant> = None;
            loop {
                let prune = last_prune.is_none_or(|t| t.elapsed() >= PRUNE_EVERY);
                if let Ok(mut conn) = pool.get() {
                    let now = Utc::now().naive_utc();
                    match run_cycle(&mut conn, now, started.elapsed() >= grace, prune) {
                        Ok(quiet) => {
                            for (user_id, device_id) in quiet {
                                let topic = format!("home/{user_id}/devices/{device_id}/ping");
                                if let Err(e) = mqtt.try_publish(topic, QoS::AtMostOnce, false, "1")
                                {
                                    log::warn!("[health] ping {device_id}: {e}");
                                }
                            }
                        }
                        Err(e) => log::error!("[health] monitor cycle failed: {e}"),
                    }
                    if prune {
                        last_prune = Some(Instant::now());
                    }
                }
                std::thread::sleep(EVALUATE_EVERY);
            }
        })
        .expect("spawn home-health thread");
}

#[cfg(test)]
mod tests {
    use super::*;
    use diesel::connection::SimpleConnection;
    use diesel_migrations::MigrationHarness;

    fn t(mins: i64) -> NaiveDateTime {
        chrono::DateTime::from_timestamp(1_800_000_000, 0)
            .unwrap()
            .naive_utc()
            + chrono::Duration::minutes(mins)
    }

    fn setup() -> SqliteConnection {
        let mut c = SqliteConnection::establish(":memory:").unwrap();
        c.run_pending_migrations(crate::db::MIGRATIONS).unwrap();
        c.batch_execute(
            "INSERT INTO users (id, name, email, mqtt_secret, created_at)
               VALUES ('u1', 'T', 't@x', 's', '2026-01-01 00:00:00'),
                      ('u2', 'O', 'o@x', 's', '2026-01-01 00:00:00');
             INSERT INTO templates (id, user_id, name, position, created_at, updated_at)
               VALUES ('r1', 'u1', 'Kitchen', 0, '2026-01-01 00:00:00', '2026-01-01 00:00:00');
             INSERT INTO managed_devices (id, user_id, template_id, name, created_at, updated_at)
               VALUES ('d1', 'u1', 'r1', 'Kitchen board', '2026-01-01 00:00:00', '2026-01-01 00:00:00'),
                      ('d2', 'u1', NULL, 'Spare', '2026-01-01 00:00:00', '2026-01-01 00:00:00'),
                      ('d9', 'u2', NULL, 'Theirs', '2026-01-01 00:00:00', '2026-01-01 00:00:00');
             INSERT INTO template_components
                 (id, template_id, component_type, label, topic_suffix, config,
                  grid_x, grid_y, grid_w, grid_h, created_at, updated_at)
               VALUES ('c1', 'r1', 'gauge', 'Temp', 'temp', '{}', 0, 0, 2, 2, '2026-01-01 00:00:00', '2026-01-01 00:00:00');
             INSERT INTO integrations (id, user_id, kind, name, config, status, error, created_at)
               VALUES ('i1', 'u1', 'govee', 'Govee', '{}', 'error', '401 Unauthorized', '2026-01-01 00:00:00');
             INSERT INTO integration_devices (id, integration_id, external_id, name, device_type, position)
               VALUES ('x1', 'i1', 'e1', 'Strip', 'light', 0);",
        )
        .unwrap();
        c
    }

    #[test]
    fn the_overview_covers_every_device_and_orders_issues_by_severity() {
        let mut c = setup();
        // d1: online, weak signal, its temperature sensor silent for 20 min.
        db::touch_seen(&mut c, "u1", "d1", t(-30)).unwrap();
        db::touch_seen(&mut c, "u1", "d1", t(0)).unwrap();
        db::record_vitals(
            &mut c,
            "u1",
            "d1",
            &models::Vitals {
                rssi: Some(-80),
                uptime_s: Some(5000),
                ..Default::default()
            },
            true,
            t(0),
        )
        .unwrap();
        crate::devices::db::upsert_device_state(&mut c, "u1", "d1/temp", "21").unwrap();
        c.batch_execute(&format!(
            "UPDATE device_states SET updated_at = '{}'",
            t(-20)
        ))
        .unwrap();

        let o = evaluate(&mut c, "u1", t(0)).unwrap();
        let ids: Vec<&str> = o.devices.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(
            ids.len(),
            3,
            "both boards and the integration device; not u2's: {ids:?}"
        );
        assert!(!ids.contains(&"d9"));

        let codes: Vec<&str> = o.issues.iter().map(|i| i.code).collect();
        assert_eq!(codes[0], "integration_auth", "critical first: {codes:?}");
        assert!(codes.contains(&"weak_signal"));
        assert!(codes.contains(&"sensor_stale"));
        assert_eq!(o.summary.critical, 1);

        let d1 = o.devices.iter().find(|d| d.id == "d1").unwrap();
        assert_eq!(
            (d1.status.as_str(), d1.signal, d1.can_restart),
            ("online", Some("weak"), true)
        );
        assert_eq!(d1.room_name.as_deref(), Some("Kitchen"));
        let strip = o.devices.iter().find(|d| d.id == "x1").unwrap();
        assert_eq!(
            (strip.status.as_str(), strip.worst),
            ("error", Some(Severity::Critical))
        );

        // The stored counts match what the evaluation recorded.
        assert_eq!(db::summary(&mut c, "u1").unwrap(), o.summary);
    }

    #[test]
    fn the_monitor_pings_quiet_devices_and_waits_out_its_grace_period() {
        let mut c = setup();
        db::touch_seen(&mut c, "u1", "d1", t(0)).unwrap();

        let quiet = run_cycle(&mut c, t(1), false, false).unwrap();
        let mut quiet: Vec<&str> = quiet.iter().map(|(_, d)| d.as_str()).collect();
        quiet.sort();
        assert_eq!(quiet, vec!["d2", "d9"], "d1 was just heard from");
        assert_eq!(
            db::get(&mut c, "u1", "d1").unwrap().unwrap().status,
            "online"
        );

        // Still in the grace period: a long silence isn't acted on yet.
        run_cycle(&mut c, t(10), false, false).unwrap();
        assert_eq!(
            db::get(&mut c, "u1", "d1").unwrap().unwrap().status,
            "online"
        );

        run_cycle(&mut c, t(10), true, true).unwrap();
        assert_eq!(
            db::get(&mut c, "u1", "d1").unwrap().unwrap().status,
            "offline"
        );
        // Offline since its last sign of life → already a warning at t+10.
        let s = db::summary(&mut c, "u1").unwrap();
        assert_eq!((s.critical, s.warning), (1, 1));
    }
}
