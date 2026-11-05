//! The automation runner: one background task that
//!   - every few seconds claims due timers and runs them,
//!   - consumes LAN scan reports and turns them into arrivals,
//!   - checks for departures once the grace period has passed.
//!
//! The deciding half of each step (`claim_due`, `apply_scan`,
//! `apply_departures`) is synchronous database work that returns the runs to
//! perform; only sending the commands is async, and it is spawned so a slow
//! integration can't delay the next tick. Every state change that leads to a
//! run is a compare-and-set in SQLite, so two overlapping backend processes
//! never both fire the same timer or report the same arrival.

use std::collections::{HashMap, HashSet};
use std::time::Duration as StdDuration;

use chrono::{DateTime, Duration, Utc};
use chrono_tz::Tz;
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::{AsyncClient, QoS};
use tokio::sync::mpsc;

use super::db;
use super::execute::run_actions;
use super::models::{Action, Automation, Power, Trigger};
use super::presence::{self, SCAN_INTERVAL_SECS, Transition};
use super::schedule::{self, MISFIRE_GRACE, MISSED_OFF_CATCHUP};
use super::sun::Geo;
use crate::db::DbPool;
use crate::devices::ingest::Incoming;

/// Topic suffix a scanner publishes its sweep results on.
pub const SCAN_SUFFIX: &str = "presence/scan";
/// Retained per-device topic telling a scanner how often to sweep ("" = off).
pub const CFG_SUFFIX: &str = "presence/cfg";

const TICK: StdDuration = StdDuration::from_secs(10);
/// Most hosts taken from one report (a /24 has at most 254).
const MAX_HOSTS: usize = 256;
/// LAN neighbors not seen for this long are forgotten.
const NEIGHBOR_TTL: Duration = Duration::days(7);

/// One scanner's sweep: every (MAC, IP) that answered.
#[derive(Debug, Clone, PartialEq)]
pub struct ScanReport {
    pub user_id: String,
    pub reporter_id: String,
    pub hosts: Vec<(String, String)>,
}

impl ScanReport {
    /// Parses `{"hosts":[["aa:bb:cc:dd:ee:ff","192.168.1.20"], …]}` from a
    /// `home/{uid}/devices/{did}/presence/scan` message. Malformed entries are
    /// dropped; the report itself still counts as a completed sweep.
    pub fn parse(m: &Incoming) -> Option<Self> {
        if m.suffix != SCAN_SUFFIX {
            return None;
        }
        let v: serde_json::Value = serde_json::from_str(&m.payload).ok()?;
        let hosts = v
            .get("hosts")?
            .as_array()?
            .iter()
            .filter_map(|h| {
                let mac = presence::normalize_mac(h.get(0)?.as_str()?)?;
                let ip = h.get(1).and_then(|ip| ip.as_str()).unwrap_or("").chars().take(45).collect();
                Some((mac, ip))
            })
            .take(MAX_HOSTS)
            .collect();
        Some(ScanReport {
            user_id: m.user_id.clone(),
            reporter_id: m.device_id.clone(),
            hosts,
        })
    }
}

/// Handle the MQTT event loop feeds scan reports into. Never blocks.
#[derive(Clone)]
pub struct PresenceQueue(mpsc::Sender<ScanReport>);

impl PresenceQueue {
    pub fn push(&self, r: ScanReport) {
        if let Err(e) = self.0.try_send(r) {
            log::warn!("[presence] dropped a scan report: {e}");
        }
    }
}

/// Something to switch, decided by the engine.
#[derive(Debug, Clone)]
pub struct Run {
    pub automation_id: String,
    pub user_id: String,
    pub actions: Vec<Action>,
}

pub fn start(pool: DbPool, mqtt: AsyncClient) -> PresenceQueue {
    let (tx, mut rx) = mpsc::channel::<ScanReport>(256);
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(TICK);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut last_prune = Utc::now() - Duration::hours(2);
        loop {
            tokio::select! {
                Some(report) = rx.recv() => {
                    let runs = with_conn(&pool, |c| apply_scan(c, &report, Utc::now()));
                    spawn_runs(&pool, &mqtt, runs);
                }
                _ = tick.tick() => {
                    let now = Utc::now();
                    let mut runs = with_conn(&pool, |c| claim_due(c, now));
                    runs.extend(with_conn(&pool, |c| apply_departures(c, now)));
                    spawn_runs(&pool, &mqtt, runs);
                    if now - last_prune > Duration::hours(1) {
                        with_conn(&pool, |c| db::prune_neighbors(c, (now - NEIGHBOR_TTL).naive_utc()).map(|_| Vec::new()));
                        last_prune = now;
                    }
                }
            }
        }
    });
    PresenceQueue(tx)
}

fn with_conn(pool: &DbPool, f: impl FnOnce(&mut SqliteConnection) -> QueryResult<Vec<Run>>) -> Vec<Run> {
    match pool.get() {
        Ok(mut c) => f(&mut c).unwrap_or_else(|e| {
            log::error!("[automations] {e}");
            Vec::new()
        }),
        Err(e) => {
            log::error!("[automations] no db connection: {e}");
            Vec::new()
        }
    }
}

fn spawn_runs(pool: &DbPool, mqtt: &AsyncClient, runs: Vec<Run>) {
    for run in runs {
        let pool = pool.clone();
        let mqtt = mqtt.clone();
        tokio::spawn(async move {
            let sent = run_actions(&pool, &mqtt, &run.user_id, &run.actions).await;
            log::info!("[automations] ran {} ({sent}/{} actions sent)", run.automation_id, run.actions.len());
        });
    }
}

/// Per-user timezone and location lookups, cached for one pass.
struct Places(HashMap<String, (Tz, Option<Geo>)>);

impl Places {
    fn new() -> Self {
        Places(HashMap::new())
    }
    fn get(&mut self, conn: &mut SqliteConnection, user_id: &str) -> QueryResult<(Tz, Option<Geo>)> {
        if let Some(p) = self.0.get(user_id) {
            return Ok(*p);
        }
        let p = db::user_place(conn, user_id)?;
        self.0.insert(user_id.to_string(), p);
        Ok(p)
    }
}

fn someone_home(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<bool> {
    Ok(db::list_people(conn, user_id)?.iter().any(|p| p.is_home))
}

// ── Timers ────────────────────────────────────────────────────────────────────

/// Claim every timer due at `now` and return the ones to run. A timer found
/// more than [`MISFIRE_GRACE`] late (the backend was down) is claimed and
/// skipped — apart from a one-shot's "off" actions, which run up to
/// [`MISSED_OFF_CATCHUP`] late; one whose "only if" doesn't hold is claimed and skipped too. In
/// every case a recurring timer moves on to its next slot and a one-shot is
/// removed.
pub fn claim_due(conn: &mut SqliteConnection, now: DateTime<Utc>) -> QueryResult<Vec<Run>> {
    let mut places = Places::new();
    let mut runs = Vec::new();
    for row in db::due_automations(conn, now.naive_utc())? {
        let Some(seen) = row.next_fire_at else { continue };
        let Some(a) = Automation::from_row(&row) else {
            log::error!("[automations] {} no longer parses; unscheduling", row.id);
            db::set_next_fire(conn, &row.id, None)?;
            continue;
        };
        let (tz, geo) = places.get(conn, &row.user_id)?;
        let once = matches!(a.trigger, Trigger::Once { .. });
        let next = if once { None } else { schedule::next_fire(&a.trigger, now, &tz, geo) };
        if !db::claim_run(conn, &row.id, seen, next.map(|t| t.naive_utc()), once)? {
            continue; // another process got it
        }
        let late = now - seen.and_utc();
        let actions = if late <= MISFIRE_GRACE {
            a.actions
        } else if once && late <= MISSED_OFF_CATCHUP {
            let offs: Vec<Action> = a.actions.into_iter().filter(|x| x.state == Power::Off).collect();
            log::warn!(
                "[automations] {} missed by {}m; running its {} \"off\" action(s) late",
                row.id, late.num_minutes(), offs.len()
            );
            offs
        } else {
            Vec::new()
        };
        if actions.is_empty() {
            log::warn!("[automations] {} missed by {}m; skipped", row.id, late.num_minutes());
            continue;
        }
        if !schedule::condition_holds(&a.condition, now, &tz, geo, someone_home(conn, &row.user_id)?) {
            log::debug!("[automations] {} due but its condition doesn't hold", row.id);
            continue;
        }
        if !once {
            db::mark_fired(conn, &row.id, now.naive_utc())?;
        }
        runs.push(Run { automation_id: row.id, user_id: row.user_id, actions });
    }
    Ok(runs)
}

/// Recompute `next_fire_at` for a user's enabled recurring timers — after
/// their timezone or location changes, say. Sun timers without a location
/// are unscheduled until one is set again.
pub fn reschedule_user(conn: &mut SqliteConnection, user_id: &str, now: DateTime<Utc>) -> QueryResult<()> {
    let (tz, geo) = db::user_place(conn, user_id)?;
    for row in db::list_automations(conn, user_id)? {
        let Some(a) = Automation::from_row(&row) else { continue };
        if a.enabled && matches!(a.trigger, Trigger::Weekly { .. } | Trigger::Sun { .. }) {
            let next = schedule::next_fire(&a.trigger, now, &tz, geo);
            db::set_next_fire(conn, &row.id, next.map(|t| t.naive_utc()))?;
        }
    }
    Ok(())
}

// ── Presence ──────────────────────────────────────────────────────────────────

/// Record a sweep: refresh the neighbor list, mark registered phones seen, flip
/// the ones that weren't home, and return the arrive rules that fire.
pub fn apply_scan(conn: &mut SqliteConnection, r: &ScanReport, now: DateTime<Utc>) -> QueryResult<Vec<Run>> {
    let ts = now.naive_utc();
    let t = conn.immediate_transaction(|conn| {
        db::touch_last_scan(conn, &r.user_id, ts)?;
        db::touch_scanner(conn, &r.user_id, &r.reporter_id, ts)?;
        for (mac, ip) in &r.hosts {
            db::upsert_neighbor(conn, &r.user_id, mac, ip, &r.reporter_id, ts)?;
        }
        let seen: HashSet<&str> = r.hosts.iter().map(|(m, _)| m.as_str()).collect();
        let people = db::list_people(conn, &r.user_id)?;
        let mut t = Transition {
            was_occupied: people.iter().any(|p| p.is_home),
            ..Default::default()
        };
        for p in people.iter().filter(|p| seen.contains(p.mac.as_str())) {
            db::mark_seen(conn, &p.id, ts)?;
            if !p.is_home && db::flip_home(conn, &p.id, true, ts)? {
                log::info!("[presence] {} arrived", p.name);
                t.arrived.push(p.id.clone());
            }
        }
        t.now_occupied = t.was_occupied || !t.arrived.is_empty();
        Ok::<_, diesel::result::Error>(t)
    })?;
    if t.arrived.is_empty() {
        return Ok(Vec::new());
    }
    fire_presence(conn, &r.user_id, &t, now)
}

/// Mark people away whose phone has been gone past the grace period (while the
/// scanner kept sweeping) and return the leave rules that fire.
pub fn apply_departures(conn: &mut SqliteConnection, now: DateTime<Utc>) -> QueryResult<Vec<Run>> {
    let mut runs = Vec::new();
    for user_id in db::users_with_someone_home(conn)? {
        let Some(settings) = db::get_settings(conn, &user_id)? else { continue };
        let away_after = Duration::minutes(presence::clamp_away_minutes(settings.away_after_minutes).into());
        let last_scan = settings.last_scan_at.map(|t| t.and_utc());
        let people = db::list_people(conn, &user_id)?;
        let mut t = Transition { was_occupied: true, ..Default::default() };
        for p in people.iter().filter(|p| p.is_home) {
            if presence::should_depart(p.last_seen_at.map(|t| t.and_utc()), last_scan, now, away_after)
                && db::flip_home(conn, &p.id, false, now.naive_utc())?
            {
                log::info!("[presence] {} left", p.name);
                t.left.push(p.id.clone());
            }
        }
        if t.left.is_empty() {
            continue;
        }
        t.now_occupied = people.iter().any(|p| p.is_home && !t.left.contains(&p.id));
        runs.extend(fire_presence(conn, &user_id, &t, now)?);
    }
    Ok(runs)
}

fn fire_presence(conn: &mut SqliteConnection, user_id: &str, t: &Transition, now: DateTime<Utc>) -> QueryResult<Vec<Run>> {
    let (tz, geo) = db::user_place(conn, user_id)?;
    let mut runs = Vec::new();
    for row in db::presence_automations(conn, user_id)? {
        let Some(a) = Automation::from_row(&row) else { continue };
        if !a.trigger.is_presence()
            || !presence::trigger_matches(&a.trigger, t)
            || !schedule::condition_holds(&a.condition, now, &tz, geo, t.now_occupied)
        {
            continue;
        }
        db::mark_fired(conn, &row.id, now.naive_utc())?;
        runs.push(Run { automation_id: row.id, user_id: user_id.to_string(), actions: a.actions });
    }
    Ok(runs)
}

/// Topic asking a watcher for a sweep right now (not retained). Firmware that
/// predates it ignores it and the next regular sweep answers instead.
pub const NOW_SUFFIX: &str = "presence/now";

/// Ask every watcher of this user for an immediate sweep, at most every few
/// seconds per user however often a client asks.
pub async fn request_sweep(mqtt: &AsyncClient, user_id: &str, scanners: &[String]) {
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::time::{Duration as StdDuration, Instant};
    static LAST: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);
    {
        let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        let map = last.get_or_insert_with(HashMap::new);
        let now = Instant::now();
        if map.get(user_id).is_some_and(|t| now.duration_since(*t) < StdDuration::from_secs(8)) {
            return;
        }
        map.retain(|_, t| now.duration_since(*t) < StdDuration::from_secs(60));
        map.insert(user_id.to_string(), now);
    }
    for d in scanners {
        let topic = format!("home/{user_id}/devices/{d}/{NOW_SUFFIX}");
        if let Err(e) = mqtt.publish(&topic, QoS::AtMostOnce, false, "1").await {
            log::error!("[presence] publish {topic}: {e}");
        }
    }
}

/// Tell a device to start (`on`) or stop sweeping. Retained, so it applies on
/// the device's next connect too.
pub async fn publish_scanner_config(mqtt: &AsyncClient, user_id: &str, device_id: &str, on: bool) {
    let topic = format!("home/{user_id}/devices/{device_id}/{CFG_SUFFIX}");
    let payload = if on { SCAN_INTERVAL_SECS.to_string() } else { String::new() };
    if let Err(e) = mqtt.publish(&topic, QoS::AtLeastOnce, true, payload).await {
        log::error!("[presence] publish {topic}: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(suffix: &str, payload: &str) -> Incoming {
        Incoming {
            user_id: "u".into(),
            device_id: "d".into(),
            suffix: suffix.into(),
            payload: payload.into(),
            retained: false,
        }
    }

    #[test]
    fn parses_scan_reports() {
        let r = ScanReport::parse(&msg(
            SCAN_SUFFIX,
            r#"{"hosts":[["AA:BB:CC:DD:EE:01","192.168.1.20"],["bad","1.2.3.4"],["aa-bb-cc-dd-ee-02"]]}"#,
        ))
        .unwrap();
        assert_eq!(r.reporter_id, "d");
        assert_eq!(
            r.hosts,
            vec![
                ("aa:bb:cc:dd:ee:01".to_string(), "192.168.1.20".to_string()),
                ("aa:bb:cc:dd:ee:02".to_string(), String::new()),
            ]
        );
        // An empty sweep is still a sweep (it proves the scanner is alive).
        assert_eq!(ScanReport::parse(&msg(SCAN_SUFFIX, r#"{"hosts":[]}"#)).unwrap().hosts, vec![]);
        assert!(ScanReport::parse(&msg(SCAN_SUFFIX, "not json")).is_none());
        assert!(ScanReport::parse(&msg("led", r#"{"hosts":[]}"#)).is_none());
    }
}
