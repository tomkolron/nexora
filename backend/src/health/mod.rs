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
pub mod schedule;
pub mod web;

pub use web::{dismiss_issue_api, health_overview_api, restart_device_api};

use std::collections::{HashMap, HashSet};
use std::time::{Duration as StdDuration, Instant};

use chrono::{NaiveDateTime, Utc};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::{AsyncClient, QoS};

use crate::db::DbPool;
use crate::schema::{
    device_firmware, device_states, integration_devices, integrations, managed_devices,
    template_components, templates,
};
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

/// A device as the evaluation needs it.
struct Device {
    id: String,
    room_id: Option<String>,
    name: String,
    created_at: NaiveDateTime,
}

/// A sensor / gauge / AC component of one of the home's rooms.
struct Component {
    room_id: String,
    component_type: String,
    label: String,
    topic_suffix: String,
    config: String,
}

/// device_firmware, as far as the rules read it.
struct Firmware {
    current_version: Option<String>,
    target_version: Option<String>,
    ota_status: String,
    last_error: Option<String>,
}

#[derive(QueryableByName)]
struct LatestBuild {
    #[diesel(sql_type = diesel::sql_types::Text)]
    device_id: String,
    #[diesel(sql_type = diesel::sql_types::Text)]
    version: String,
}

/// Everything known about `user_id`'s home: every device with its vitals, and
/// the issues found in it. Records the issues (opening, refreshing and
/// resolving them), so this is also what the monitor runs.
pub fn evaluate(
    conn: &mut SqliteConnection,
    user_id: &str,
    now: NaiveDateTime,
) -> QueryResult<HealthOverview> {
    evaluate_with_deadline(conn, user_id, now).map(|(o, _)| o)
}

/// `evaluate`, plus the earliest moment a time-based rule could change its
/// result with nothing new reported (see `rules::device_deadline`).
///
/// A fixed number of queries per home, whatever its size: each table is read
/// once for the whole home, by index, and only the columns the rules use.
fn evaluate_with_deadline(
    conn: &mut SqliteConnection,
    user_id: &str,
    now: NaiveDateTime,
) -> QueryResult<(HealthOverview, Option<NaiveDateTime>)> {
    let since = now - rules::COUNT_WINDOW;
    let mut deadlines: Vec<NaiveDateTime> = Vec::new();
    let devices: Vec<Device> = managed_devices::table
        .filter(managed_devices::user_id.eq(user_id))
        .order(managed_devices::created_at.asc())
        .select((
            managed_devices::id,
            managed_devices::template_id,
            managed_devices::name,
            managed_devices::created_at,
        ))
        .load::<(String, Option<String>, String, NaiveDateTime)>(conn)?
        .into_iter()
        .map(|(id, room_id, name, created_at)| Device { id, room_id, name, created_at })
        .collect();
    let rooms: HashMap<String, String> = templates::table
        .filter(templates::user_id.eq(user_id))
        .select((templates::id, templates::name))
        .load::<(String, String)>(conn)?
        .into_iter()
        .collect();
    let (health, connects, reboots, states, firmware, latest_builds, components) =
        if devices.is_empty() {
            Default::default()
        } else {
            device_inputs(conn, user_id, since)?
        };
    let mut findings: Vec<Finding> = Vec::new();
    let mut rows: Vec<HealthDeviceRow> = Vec::new();

    for d in &devices {
        let h = health.get(&d.id);
        let fw = firmware.get(&d.id);
        let latest_build = latest_builds.get(&d.id).cloned();
        // Devices are oldest first, so a room's first is its default target.
        let room_devices: Vec<&str> = devices
            .iter()
            .filter(|o| o.room_id.is_some() && o.room_id == d.room_id)
            .map(|o| o.id.as_str())
            .collect();
        let default_device = room_devices.first().copied().unwrap_or(d.id.as_str());
        let components: Vec<&Component> = components
            .iter()
            .filter(|c| d.room_id.as_deref() == Some(c.room_id.as_str()))
            .filter(|c| {
                crate::ota::web::component_belongs_to(&c.config, &room_devices, default_device, &d.id)
            })
            .collect();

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
                    room_id: d.room_id.clone(),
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
            connects_24h: connects.get(&d.id).map_or(0, |(n, _)| *n),
            reboots_24h: reboots.get(&d.id).map(|(r, _)| r.clone()).unwrap_or_default(),
            firmware: FirmwareFacts {
                current_version: fw.and_then(|f| f.current_version.clone()),
                ota_status: fw.map_or("idle".into(), |f| f.ota_status.clone()),
                target_version: fw.and_then(|f| f.target_version.clone()),
                last_error: fw.and_then(|f| f.last_error.clone()),
                latest_build,
            },
            sensors,
            cloud,
        };
        findings.extend(rules::diagnose_device(&facts, now));
        // The oldest counted event of either kind leaves the window first.
        let window_expiry = [
            connects.get(&d.id).map(|(_, t)| *t),
            reboots.get(&d.id).map(|(_, t)| *t),
        ]
        .into_iter()
        .flatten()
        .min()
        // Counted while `created_at >= now - COUNT_WINDOW`: gone just after.
        .map(|t| t + rules::COUNT_WINDOW + chrono::Duration::seconds(1));
        deadlines.extend(rules::device_deadline(&facts, window_expiry, now));

        rows.push(HealthDeviceRow {
            id: d.id.clone(),
            kind: "esp32",
            name: d.name.clone(),
            room_id: d.room_id.clone(),
            room_name: d.room_id.as_ref().and_then(|id| rooms.get(id).cloned()),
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
    let int_devices: Vec<IntegrationDeviceRow> = if ints.is_empty() {
        Vec::new()
    } else {
        integration_devices::table
            .filter(integration_devices::integration_id.eq_any(ints.iter().map(|i| &i.0)))
            .order(integration_devices::name.asc())
            .select((
                integration_devices::id,
                integration_devices::integration_id,
                integration_devices::name,
                integration_devices::room_id,
                integration_devices::updated_at,
            ))
            .load::<(String, String, String, Option<String>, Option<NaiveDateTime>)>(conn)?
            .into_iter()
            .map(|(id, integration_id, name, room_id, updated_at)| IntegrationDeviceRow {
                id,
                integration_id,
                name,
                room_id,
                updated_at,
            })
            .collect()
    };
    for d in int_devices {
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
        deadlines.extend(rules::integration_device_deadline(
            &facts,
            now,
            schedule::STALE_RECHECK,
        ));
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
    schedule::watch_readings(user_id, findings.iter().any(|f| f.code == "sensor_stale"));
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
    let overview = HealthOverview {
        generated_at: now,
        summary,
        devices: rows,
        issues,
    };
    Ok((overview, deadlines.into_iter().min()))
}

struct IntegrationDeviceRow {
    id: String,
    integration_id: String,
    name: String,
    room_id: Option<String>,
    updated_at: Option<NaiveDateTime>,
}

type DeviceInputs = (
    HashMap<String, models::DeviceHealth>,
    HashMap<String, (i64, NaiveDateTime)>,
    HashMap<String, (Vec<String>, NaiveDateTime)>,
    HashMap<String, (String, NaiveDateTime)>,
    HashMap<String, Firmware>,
    HashMap<String, String>,
    Vec<Component>,
);

/// What the rules need about a home's devices, one query per table.
fn device_inputs(
    conn: &mut SqliteConnection,
    user_id: &str,
    since: NaiveDateTime,
) -> QueryResult<DeviceInputs> {
    let health = db::list_for_user(conn, user_id)?
        .into_iter()
        .map(|h| (h.device_id.clone(), h))
        .collect();
    let connects = db::connect_counts(conn, user_id, since)?;
    let reboots = db::reboot_reasons(conn, user_id, since)?;
    // key ("{device}/{suffix}") → (state, updated_at)
    let states = device_states::table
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
    let firmware = device_firmware::table
        .inner_join(managed_devices::table)
        .filter(managed_devices::user_id.eq(user_id))
        .select((
            device_firmware::device_id,
            device_firmware::current_version,
            device_firmware::target_version,
            device_firmware::ota_status,
            device_firmware::last_error,
        ))
        .load::<(String, Option<String>, Option<String>, String, Option<String>)>(conn)?
        .into_iter()
        .map(|(id, current_version, target_version, ota_status, last_error)| {
            (id, Firmware { current_version, target_version, ota_status, last_error })
        })
        .collect();
    // The newest successful build per device (SQLite takes `version` from the
    // row that holds the MAX).
    let latest_builds = diesel::sql_query(
        "SELECT device_id, version, MAX(created_at) AS created_at
           FROM firmware_builds
          WHERE status = 'success'
            AND device_id IN (SELECT id FROM managed_devices WHERE user_id = ?)
          GROUP BY device_id",
    )
    .bind::<diesel::sql_types::Text, _>(user_id)
    .load::<LatestBuild>(conn)?
    .into_iter()
    .map(|b| (b.device_id, b.version))
    .collect();
    let mut types: Vec<&str> = SENSOR_TYPES.to_vec();
    types.push("ac");
    let components = template_components::table
        .inner_join(templates::table)
        .filter(templates::user_id.eq(user_id))
        .filter(template_components::component_type.eq_any(types))
        .order(template_components::created_at.asc())
        .select((
            template_components::template_id,
            template_components::component_type,
            template_components::label,
            template_components::topic_suffix,
            template_components::config,
        ))
        .load::<(String, String, String, String, String)>(conn)?
        .into_iter()
        .map(|(room_id, component_type, label, topic_suffix, config)| Component {
            room_id,
            component_type,
            label,
            topic_suffix,
            config,
        })
        .collect();
    Ok((health, connects, reboots, states, firmware, latest_builds, components))
}

// ── Monitor ───────────────────────────────────────────────────────────────────

/// One monitor pass. Evaluates the homes in `changed` (from
/// `schedule::take_changed`), the ones with a device that just went quiet, and
/// the ones whose next time-based change is due; the first pass evaluates
/// every home to learn those deadlines. `detect_offline` is false until the
/// monitor has been up long enough for every live device to have answered a
/// ping — otherwise a backend restart would mark the whole house offline.
/// Returns the devices to ping.
pub fn run_cycle(
    conn: &mut SqliteConnection,
    now: NaiveDateTime,
    detect_offline: bool,
    prune: bool,
    sched: &mut schedule::Schedule,
    mut changed: HashSet<String>,
) -> QueryResult<Vec<(String, String)>> {
    if detect_offline {
        let quiet = db::mark_quiet_offline(conn, now - rules::OFFLINE_AFTER, now)?;
        if !quiet.is_empty() {
            log::info!("[health] {} device(s) stopped responding", quiet.len());
        }
        changed.extend(quiet);
    }
    if !sched.seeded {
        changed.extend(
            managed_devices::table
                .select(managed_devices::user_id)
                .distinct()
                .load::<String>(conn)?,
        );
        changed.extend(
            integrations::table
                .select(integrations::user_id)
                .distinct()
                .load::<String>(conn)?,
        );
        sched.seeded = true;
    }
    changed.extend(sched.due(now).cloned());

    for user_id in &changed {
        match evaluate_with_deadline(conn, user_id, now) {
            Ok((_, deadline)) => sched.set(user_id, now, deadline),
            Err(e) => {
                log::error!("[health] evaluating user={user_id}: {e}");
                // Try again on the next pass.
                sched.set(user_id, now, Some(now));
            }
        }
    }

    if prune {
        match db::prune(conn, now) {
            Ok(n) if n > 0 => log::info!("[health] pruned {n} old events/issues/log lines"),
            Ok(_) => {}
            Err(e) => log::error!("[health] prune failed: {e}"),
        }
    }

    db::quiet_devices(conn, now - PING_AFTER)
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
            let mut sched = schedule::Schedule::default();
            let mut carried: HashSet<String> = HashSet::new();
            loop {
                let prune = last_prune.is_none_or(|t| t.elapsed() >= PRUNE_EVERY);
                carried.extend(schedule::take_changed());
                if let Ok(mut conn) = pool.get() {
                    let now = Utc::now().naive_utc();
                    let changed = std::mem::take(&mut carried);
                    match run_cycle(&mut conn, now, started.elapsed() >= grace, prune, &mut sched, changed) {
                        Ok(quiet) => {
                            for (user_id, device_id) in quiet {
                                let topic = format!("home/{user_id}/devices/{device_id}/ping");
                                if let Err(e) = mqtt.try_publish(topic, QoS::AtMostOnce, false, "1")
                                {
                                    log::warn!("[health] ping {device_id}: {e}");
                                }
                            }
                        }
                        Err(e) => {
                            log::error!("[health] monitor cycle failed: {e}");
                            // What it was handed is lost: start over from every home.
                            sched.seeded = false;
                        }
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

    /// One monitor pass, handed the homes in `changed`. Returns the pinged
    /// device ids, sorted.
    fn cycle(
        c: &mut SqliteConnection,
        sched: &mut schedule::Schedule,
        now: NaiveDateTime,
        detect_offline: bool,
        changed: &[&str],
    ) -> Vec<String> {
        let changed = changed.iter().map(|u| u.to_string()).collect();
        let mut quiet: Vec<String> = run_cycle(c, now, detect_offline, false, sched, changed)
            .unwrap()
            .into_iter()
            .map(|(_, d)| d)
            .collect();
        quiet.sort();
        quiet
    }

    fn open_issue(c: &mut SqliteConnection, subject: &str, code: &str) -> Option<String> {
        use crate::schema::health_issues;
        health_issues::table
            .filter(health_issues::subject_id.eq(subject))
            .filter(health_issues::code.eq(code))
            .filter(health_issues::resolved_at.is_null())
            .select(health_issues::severity)
            .first(c)
            .optional()
            .unwrap()
    }

    /// Counts the statements run on `c` while `f` runs, and returns them.
    fn queries<R>(c: &mut SqliteConnection, f: impl FnOnce(&mut SqliteConnection) -> R) -> (R, Vec<String>) {
        use diesel::connection::InstrumentationEvent;
        use std::sync::{Arc, Mutex};
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        c.set_instrumentation(move |e: InstrumentationEvent<'_>| {
            if let InstrumentationEvent::StartQuery { query, .. } = e {
                sink.lock().unwrap().push(query.to_string());
            }
        });
        let r = f(c);
        c.set_instrumentation(|_: InstrumentationEvent<'_>| {});
        let out = seen.lock().unwrap().clone();
        (r, out)
    }

    #[test]
    fn the_monitor_pings_quiet_devices_and_waits_out_its_grace_period() {
        let mut c = setup();
        let mut s = schedule::Schedule::default();
        db::touch_seen(&mut c, "u1", "d1", t(0)).unwrap();
        // d9 never sent anything at all: there is nothing listening to ping.
        c.batch_execute("INSERT INTO device_health (user_id, device_id) VALUES ('u1', 'd2')")
            .unwrap();

        assert_eq!(cycle(&mut c, &mut s, t(1), false, &[]), vec!["d2"], "d1 was just heard from");
        assert_eq!(db::get(&mut c, "u1", "d1").unwrap().unwrap().status, "online");

        // Still in the grace period: a long silence isn't acted on yet.
        assert_eq!(cycle(&mut c, &mut s, t(10), false, &[]), vec!["d1", "d2"]);
        assert_eq!(db::get(&mut c, "u1", "d1").unwrap().unwrap().status, "online");

        // Nothing reported: the sweep alone brings u1 up for evaluation.
        cycle(&mut c, &mut s, t(10), true, &[]);
        assert_eq!(db::get(&mut c, "u1", "d1").unwrap().unwrap().status, "offline");
        // Offline since its last sign of life → already a warning at t+10.
        let sm = db::summary(&mut c, "u1").unwrap();
        assert_eq!((sm.critical, sm.warning), (1, 1));
    }

    #[test]
    fn an_outage_escalates_on_time_with_nothing_reported() {
        let mut c = setup();
        let mut s = schedule::Schedule::default();
        db::touch_seen(&mut c, "u1", "d1", t(0)).unwrap();
        cycle(&mut c, &mut s, t(1), true, &[]);
        // Its last will arrives; ingest reports the home once.
        db::observe(
            &mut c,
            &crate::devices::ingest::Incoming::parse("home/u1/devices/d1/status", b"offline").unwrap(),
            t(2),
        )
        .unwrap();
        cycle(&mut c, &mut s, t(2), true, &["u1"]);
        assert_eq!(open_issue(&mut c, "d1", "offline"), None, "a short drop is routine");
        assert_eq!(s.next_due("u1"), Some(t(12)), "due when it turns into a warning");

        let mut warned_at = None;
        let mut critical_at = None;
        for m in 3..=125 {
            cycle(&mut c, &mut s, t(m), true, &[]);
            match open_issue(&mut c, "d1", "offline").as_deref() {
                Some("warning") if warned_at.is_none() => warned_at = Some(m),
                Some("critical") if critical_at.is_none() => critical_at = Some(m),
                _ => {}
            }
        }
        assert_eq!(warned_at, Some(12), "offline for OFFLINE_WARN_AFTER");
        assert_eq!(critical_at, Some(122), "offline for OFFLINE_CRITICAL_AFTER");
    }

    #[test]
    fn a_silent_sensor_is_reported_on_time_and_a_reading_clears_it() {
        let mut c = setup();
        let mut s = schedule::Schedule::default();
        db::touch_seen(&mut c, "u1", "d1", t(0)).unwrap();
        crate::devices::db::upsert_device_state(&mut c, "u1", "d1/temp", "21").unwrap();
        c.batch_execute(&format!("UPDATE device_states SET updated_at = '{}'", t(0)))
            .unwrap();
        cycle(&mut c, &mut s, t(1), false, &[]);
        assert_eq!(open_issue(&mut c, "d1", "sensor_stale"), None);
        assert_eq!(s.next_due("u1"), Some(t(15)));

        // The device keeps answering pings (last seen moves on, which is no
        // change for the rules), but the sensor stays silent.
        for m in 2..=15 {
            db::touch_seen(&mut c, "u1", "d1", t(m)).unwrap();
            cycle(&mut c, &mut s, t(m), true, &[]);
            let want = if m < 15 { None } else { Some("warning".to_string()) };
            assert_eq!(open_issue(&mut c, "d1", "sensor_stale"), want, "at t+{m}");
        }

        // A reading now matters to the rules, so ingest reports it.
        crate::devices::db::upsert_device_state(&mut c, "u1", "d1/temp", "22").unwrap();
        c.batch_execute(&format!("UPDATE device_states SET updated_at = '{}'", t(16)))
            .unwrap();
        cycle(&mut c, &mut s, t(16), true, &["u1"]);
        assert_eq!(open_issue(&mut c, "d1", "sensor_stale"), None);
    }

    #[test]
    fn reconnects_age_out_of_the_window_without_a_report() {
        let mut c = setup();
        let mut s = schedule::Schedule::default();
        // No sensor, so the reconnects are d1's only deadline.
        c.batch_execute("DELETE FROM template_components").unwrap();
        db::touch_seen(&mut c, "u1", "d1", t(0)).unwrap();
        for i in 0..rules::FLAP_WARN_CONNECTS {
            db::insert_event(&mut c, "u1", "d1", db::CONNECT, None, t(-1380 + i)).unwrap();
        }
        cycle(&mut c, &mut s, t(1), false, &[]);
        assert_eq!(open_issue(&mut c, "d1", "flapping").as_deref(), Some("warning"));
        // The first reconnect is counted until t+60 and gone right after.
        let expiry = t(60) + chrono::Duration::seconds(1);
        assert_eq!(s.next_due("u1"), Some(expiry));
        for m in 2..=60 {
            db::touch_seen(&mut c, "u1", "d1", t(m)).unwrap();
            cycle(&mut c, &mut s, t(m), true, &[]);
        }
        assert!(open_issue(&mut c, "d1", "flapping").is_some());
        db::touch_seen(&mut c, "u1", "d1", expiry).unwrap();
        cycle(&mut c, &mut s, expiry, true, &[]);
        assert_eq!(open_issue(&mut c, "d1", "flapping"), None);
    }

    #[test]
    fn an_idle_home_costs_two_queries_and_a_busy_one_a_fixed_number() {
        let mut c = setup();
        let mut s = schedule::Schedule::default();
        db::touch_seen(&mut c, "u1", "d1", t(0)).unwrap();
        db::touch_seen(&mut c, "u2", "d9", t(0)).unwrap();
        cycle(&mut c, &mut s, t(1), true, &[]);

        // Nothing changed and nothing is due: the offline sweep and the ping
        // list, both by index.
        let (_, idle) = queries(&mut c, |c| cycle(c, &mut s, t(2), true, &[]));
        assert_eq!(idle.len(), 2, "{idle:#?}");

        // u1 reported something: its home is read once, whatever its size.
        let (_, busy) = queries(&mut c, |c| cycle(c, &mut s, t(2), true, &["u1"]));
        let per_home = busy.len() - idle.len();
        c.batch_execute(
            "INSERT INTO managed_devices (id, user_id, template_id, name, created_at, updated_at)
               VALUES ('d3', 'u1', 'r1', 'Second board', '2026-01-02 00:00:00', '2026-01-02 00:00:00'),
                      ('d4', 'u1', NULL, 'Third', '2026-01-02 00:00:00', '2026-01-02 00:00:00');",
        )
        .unwrap();
        let (_, bigger) = queries(&mut c, |c| cycle(c, &mut s, t(3), true, &["u1"]));
        let reads = |q: &[String]| q.iter().filter(|q| q.starts_with("SELECT")).count();
        assert_eq!(reads(&bigger), reads(&busy), "more devices, same reads: {bigger:#?}");
        assert!(per_home <= 16, "{busy:#?}");
    }

    #[test]
    fn every_query_of_a_pass_finds_its_rows_by_index() {
        let mut c = setup();
        let mut s = schedule::Schedule::default();
        db::touch_seen(&mut c, "u1", "d1", t(0)).unwrap();
        cycle(&mut c, &mut s, t(1), true, &[]);
        let (_, run) = queries(&mut c, |c| cycle(c, &mut s, t(2), true, &["u1"]));

        #[derive(QueryableByName)]
        struct Plan {
            #[diesel(sql_type = diesel::sql_types::Text)]
            detail: String,
        }
        let mut scans = Vec::new();
        for q in run.iter().filter(|q| q.starts_with("SELECT")) {
            let sql = q.split(" -- binds:").next().unwrap();
            let plan = diesel::sql_query(format!("EXPLAIN QUERY PLAN {sql}"))
                .load::<Plan>(&mut c)
                .unwrap();
            for p in plan {
                // A full table scan; "SCAN … USING (COVERING) INDEX" is fine.
                if p.detail.starts_with("SCAN") && !p.detail.contains("INDEX") {
                    scans.push(format!("{}\n    {sql}", p.detail));
                }
            }
        }
        assert!(scans.is_empty(), "{}", scans.join("\n"));
    }
}
