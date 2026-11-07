//! Fleet rollouts: sending the server's firmware release to customers' devices
//! in stages, for app admins (crate::admin).
//!
//! The release ships inside the server image (ota::release), so a rollout is
//! always of the release this server has. It targets the homes an admin lists,
//! plus `percent` of the rest, picked by a stable hash of the release and the
//! home: raising 10 % to 50 % keeps the first 10 % and adds to them, and every
//! device in a home gets the release together.
//!
//! Each targeted device gets WINDOW (72 hours) from when the rollout first
//! targets it: at the start, or later, if it's added to a targeted account or
//! the rollout is widened. Whenever it's online in that time, it's sent the
//! release (the owner's Update, ota::web::update_device). A try that fails or
//! goes unanswered for ATTEMPT_TIMEOUT is retried after RETRY_AFTER, up to
//! MAX_ATTEMPTS; a rollback is final (the release didn't boot there). Out of
//! time, a device never online is `expired`, one tried is `failed`; either
//! still counts as updated if it installs the release later.
//!
//! A worker (`start`) runs `tick` every minute: it settles each device, pauses
//! the rollout once `max_failures` devices have reported a failure or rolled
//! back (being offline doesn't count), reaches newly targeted devices, and
//! sends to up to `per_minute` due devices that are online. A device running
//! the release already is left alone. When the server is deployed with a
//! newer release, the rollout of the old one ends.

use std::collections::{HashMap, HashSet};
use std::time::Duration as StdDuration;

use actix_web::{HttpRequest, HttpResponse, web};
use chrono::{Duration, NaiveDateTime, Utc};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::AsyncClient;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

use super::web::{UpdateError, update_device};
use crate::admin::require_app_admin;
use crate::db::{DbPool, db_conn};
use crate::schema::{device_firmware, device_health, firmware_rollouts, managed_devices, rollout_devices, users};

const TICK: StdDuration = StdDuration::from_secs(60);
/// How long a device has, from when the rollout first targets it, to get the
/// release: it's sent whenever it's online in that time.
pub const WINDOW: Duration = Duration::hours(72);
/// A device sent the release that hasn't installed it or reported a failure
/// after this long is tried again.
pub const ATTEMPT_TIMEOUT: Duration = Duration::minutes(30);
/// The wait after a try that didn't take, before the next.
pub const RETRY_AFTER: Duration = Duration::minutes(15);
/// Tries per device before it's given up on.
pub const MAX_ATTEMPTS: i32 = 5;

pub const ACTIVE: &str = "active";
pub const PAUSED: &str = "paused";
pub const DONE: &str = "done";
pub const CANCELLED: &str = "cancelled";

pub const WAITING: &str = "waiting";
pub const SENT: &str = "sent";
pub const UPDATED: &str = "updated";
pub const FAILED: &str = "failed";
pub const EXPIRED: &str = "expired";
pub const SKIPPED: &str = "skipped";

pub const DEFAULT_PER_MINUTE: i32 = 20;
pub const DEFAULT_MAX_FAILURES: i32 = 5;

#[derive(Queryable, Selectable, Clone, Debug)]
#[diesel(table_name = firmware_rollouts)]
pub struct Rollout {
    pub id: String,
    pub version: String,
    pub status: String,
    pub percent: i32,
    pub home_ids: String,
    pub per_minute: i32,
    pub max_failures: i32,
    pub status_reason: Option<String>,
    pub created_by: String,
    pub created_at: NaiveDateTime,
    pub updated_at: NaiveDateTime,
}

impl Rollout {
    fn listed(&self) -> HashSet<String> {
        serde_json::from_str::<Vec<String>>(&self.home_ids).unwrap_or_default().into_iter().collect()
    }
}

/// Where a home falls, 0–99, for `version`. Stable, so a bigger percentage
/// keeps everyone a smaller one had.
pub fn bucket(version: &str, home_id: &str) -> i32 {
    let h = Sha256::digest(format!("{version}:{home_id}").as_bytes());
    (u16::from_be_bytes([h[0], h[1]]) % 100) as i32
}

fn targets(version: &str, percent: i32, listed: &HashSet<String>, home_id: &str) -> bool {
    listed.contains(home_id) || bucket(version, home_id) < percent
}

// ── Fleet facts ──────────────────────────────────────────────────────────────

struct Fleet {
    /// (device, home)
    devices: Vec<(String, String)>,
    /// device → the version it runs
    versions: HashMap<String, String>,
    online: HashSet<String>,
}

fn fleet(conn: &mut SqliteConnection) -> QueryResult<Fleet> {
    let devices = managed_devices::table
        .select((managed_devices::id, managed_devices::user_id))
        .order(managed_devices::created_at.asc())
        .load::<(String, String)>(conn)?;
    let versions = device_firmware::table
        .filter(device_firmware::current_version.is_not_null())
        .select((device_firmware::device_id, device_firmware::current_version))
        .load::<(String, Option<String>)>(conn)?
        .into_iter()
        .filter_map(|(d, v)| Some((d, v?)))
        .collect();
    let online = device_health::table
        .filter(device_health::status.eq("online"))
        .select(device_health::device_id)
        .load::<String>(conn)?
        .into_iter()
        .collect();
    Ok(Fleet { devices, versions, online })
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Reach {
    pub homes: usize,
    pub devices: usize,
    /// Of those, already running the release.
    pub on_release: usize,
}

fn reach(f: &Fleet, version: &str, percent: i32, listed: &HashSet<String>) -> Reach {
    let mut homes = HashSet::new();
    let mut r = Reach::default();
    for (device, home) in &f.devices {
        if targets(version, percent, listed, home) {
            homes.insert(home.as_str());
            r.devices += 1;
            if f.versions.get(device).map(String::as_str) == Some(version) {
                r.on_release += 1;
            }
        }
    }
    r.homes = homes.len();
    r
}

// ── The worker ───────────────────────────────────────────────────────────────

fn set_status(conn: &mut SqliteConnection, id: &str, status: &str, reason: Option<&str>, now: NaiveDateTime) -> QueryResult<()> {
    diesel::update(firmware_rollouts::table.find(id))
        .set((
            firmware_rollouts::status.eq(status),
            firmware_rollouts::status_reason.eq(reason),
            firmware_rollouts::updated_at.eq(now),
        ))
        .execute(conn)?;
    Ok(())
}

fn set_device(conn: &mut SqliteConnection, rollout: &str, device: &str, state: &str, detail: Option<&str>, now: NaiveDateTime) -> QueryResult<()> {
    diesel::update(rollout_devices::table.find((rollout, device)))
        .set((
            rollout_devices::state.eq(state),
            rollout_devices::detail.eq(detail),
            rollout_devices::updated_at.eq(now),
        ))
        .execute(conn)?;
    Ok(())
}

/// One send that didn't take: try again later, or give up after
/// MAX_ATTEMPTS. `reported` (the device said it failed) counts toward the
/// rollout's failure limit; silence doesn't.
fn attempt_failed(
    conn: &mut SqliteConnection,
    rollout: &str,
    device: &str,
    attempts: i32,
    reported: bool,
    why: &str,
    now: NaiveDateTime,
) -> QueryResult<()> {
    let (state, detail) = if attempts >= MAX_ATTEMPTS {
        (FAILED, format!("{why} (after {attempts} tries)"))
    } else {
        (WAITING, format!("try {attempts} of {MAX_ATTEMPTS}: {why}"))
    };
    diesel::update(rollout_devices::table.find((rollout, device)))
        .set((
            rollout_devices::state.eq(state),
            rollout_devices::detail.eq(detail),
            rollout_devices::errors.eq(rollout_devices::errors + i32::from(reported)),
            rollout_devices::updated_at.eq(now),
        ))
        .execute(conn)?;
    Ok(())
}

#[derive(Queryable)]
struct Row {
    device_id: String,
    state: String,
    since: NaiveDateTime,
    attempts: i32,
    last_sent_at: Option<NaiveDateTime>,
}

/// Moves each device on: installed (also late, after it was given up on),
/// failed and retried, rolled back (final), or out of its WINDOW.
fn settle(conn: &mut SqliteConnection, r: &Rollout, now: NaiveDateTime) -> QueryResult<()> {
    // A paused rollout's devices don't run out of time (resuming gives the
    // waiting ones a fresh WINDOW).
    let expire = r.status == ACTIVE;
    let rows: Vec<Row> = rollout_devices::table
        .filter(rollout_devices::rollout_id.eq(&r.id))
        .filter(rollout_devices::state.eq_any([WAITING, SENT, FAILED, EXPIRED]))
        .select((
            rollout_devices::device_id,
            rollout_devices::state,
            rollout_devices::since,
            rollout_devices::attempts,
            rollout_devices::last_sent_at,
        ))
        .load(conn)?;
    if rows.is_empty() {
        return Ok(());
    }
    let ids: Vec<&str> = rows.iter().map(|p| p.device_id.as_str()).collect();
    let fw: HashMap<String, (Option<String>, Option<String>, String, Option<String>)> = device_firmware::table
        .filter(device_firmware::device_id.eq_any(&ids))
        .select((
            device_firmware::device_id,
            device_firmware::current_version,
            device_firmware::target_version,
            device_firmware::ota_status,
            device_firmware::last_error,
        ))
        .load::<(String, Option<String>, Option<String>, String, Option<String>)>(conn)?
        .into_iter()
        .map(|(d, c, t, s, e)| (d, (c, t, s, e)))
        .collect();
    for row in rows {
        let f = fw.get(&row.device_id);
        if f.and_then(|f| f.0.as_deref()) == Some(r.version.as_str()) {
            set_device(conn, &r.id, &row.device_id, UPDATED, None, now)?;
            continue;
        }
        if row.state == SENT {
            let ours = f.is_some_and(|f| f.1.as_deref() == Some(r.version.as_str()));
            match f.map(|f| f.2.as_str()) {
                // It didn't start, and the bootloader went back: the release
                // itself is the problem on this device. Not retried.
                Some(super::auto::ROLLED_BACK) if ours => {
                    let why = f.and_then(|f| f.3.clone()).unwrap_or_else(|| "rolled back".into());
                    diesel::update(rollout_devices::table.find((&r.id, &row.device_id)))
                        .set((
                            rollout_devices::state.eq(FAILED),
                            rollout_devices::detail.eq(why),
                            rollout_devices::errors.eq(rollout_devices::errors + 1),
                            rollout_devices::updated_at.eq(now),
                        ))
                        .execute(conn)?;
                    continue;
                }
                Some("failed") if ours => {
                    let why = f.and_then(|f| f.3.clone()).unwrap_or_else(|| "the update failed".into());
                    attempt_failed(conn, &r.id, &row.device_id, row.attempts, true, &why, now)?;
                    continue;
                }
                _ => {}
            }
            if row.last_sent_at.is_some_and(|t| now - t > ATTEMPT_TIMEOUT) {
                attempt_failed(conn, &r.id, &row.device_id, row.attempts, false, "no answer within 30 minutes", now)?;
                continue;
            }
        }
        if expire && row.state == WAITING && now - row.since > WINDOW {
            if row.attempts == 0 {
                set_device(conn, &r.id, &row.device_id, EXPIRED, Some("not online in its 72 hours"), now)?;
            } else {
                set_device(conn, &r.id, &row.device_id, FAILED, Some("not updated within 72 hours"), now)?;
            }
        }
    }
    Ok(())
}

fn count_state(conn: &mut SqliteConnection, rollout: &str, states: &[&str]) -> QueryResult<i64> {
    rollout_devices::table
        .filter(rollout_devices::rollout_id.eq(rollout))
        .filter(rollout_devices::state.eq_any(states))
        .count()
        .get_result(conn)
}

/// Devices that reported a failure or rolled back (even if a retry is still
/// to come), or that were given up on after trying: what the failure limit
/// counts. Devices that were just offline don't.
fn failures(conn: &mut SqliteConnection, rollout: &str) -> QueryResult<i64> {
    rollout_devices::table
        .filter(rollout_devices::rollout_id.eq(rollout))
        .filter(rollout_devices::state.ne(UPDATED))
        .filter(rollout_devices::errors.gt(0).or(rollout_devices::state.eq(FAILED)))
        .count()
        .get_result(conn)
}

/// Starts the 72 hours of every targeted device the rollout hasn't reached
/// yet: new since it started, offline then, or in an account it was widened
/// to. Devices already on the release aren't added.
fn reach_new(conn: &mut SqliteConnection, r: &Rollout, f: &Fleet, now: NaiveDateTime) -> QueryResult<usize> {
    let known: HashSet<String> = rollout_devices::table
        .filter(rollout_devices::rollout_id.eq(&r.id))
        .select(rollout_devices::device_id)
        .load::<String>(conn)?
        .into_iter()
        .collect();
    let listed = r.listed();
    let mut added = 0;
    for (device, home) in &f.devices {
        if known.contains(device)
            || !targets(&r.version, r.percent, &listed, home)
            || f.versions.get(device).map(String::as_str) == Some(r.version.as_str())
        {
            continue;
        }
        let (state, detail) = match super::web::unsupported(conn, device) {
            Some(e) => (SKIPPED, Some(e.to_string())),
            None => (WAITING, None),
        };
        diesel::insert_into(rollout_devices::table)
            .values((
                rollout_devices::rollout_id.eq(&r.id),
                rollout_devices::device_id.eq(device),
                rollout_devices::home_id.eq(home),
                rollout_devices::state.eq(state),
                rollout_devices::detail.eq(detail),
                rollout_devices::since.eq(now),
                rollout_devices::updated_at.eq(now),
            ))
            .execute(conn)?;
        added += 1;
    }
    Ok(added)
}

/// Sends the release to up to `per_minute` waiting devices that are online
/// and due (never tried, or RETRY_AFTER since their last try failed).
async fn send_batch(conn: &mut SqliteConnection, mqtt: &AsyncClient, r: &Rollout, f: &Fleet, now: NaiveDateTime) -> QueryResult<()> {
    let mut due: Vec<(String, String, i32, NaiveDateTime)> = rollout_devices::table
        .filter(rollout_devices::rollout_id.eq(&r.id))
        .filter(rollout_devices::state.eq(WAITING))
        // Never tried, or RETRY_AFTER since the try failed (when the row
        // last changed: attempt_failed).
        .filter(rollout_devices::last_sent_at.is_null().or(rollout_devices::updated_at.le(now - RETRY_AFTER)))
        .select((rollout_devices::device_id, rollout_devices::home_id, rollout_devices::attempts, rollout_devices::since))
        .load::<(String, String, i32, NaiveDateTime)>(conn)?
        .into_iter()
        .filter(|d| f.online.contains(&d.0))
        .collect();
    // Retries before first tries, so a flaky device isn't left behind; then
    // the longest-waiting first.
    due.sort_by_key(|d| (std::cmp::Reverse(d.2), d.3));
    let mut sent = 0;
    for (device, home, attempts, _) in due.into_iter().take(r.per_minute.max(0) as usize) {
        let attempts = attempts + 1;
        match update_device(conn, mqtt, &home, &device, true).await {
            Ok(d) if d.settings_only => set_device(conn, &r.id, &device, UPDATED, None, now)?,
            Ok(_) => {
                diesel::update(rollout_devices::table.find((&r.id, &device)))
                    .set((
                        rollout_devices::state.eq(SENT),
                        rollout_devices::attempts.eq(attempts),
                        rollout_devices::last_sent_at.eq(Some(now)),
                        rollout_devices::updated_at.eq(now),
                    ))
                    .execute(conn)?;
                sent += 1;
            }
            // Already updating (the owner pressed Update): next minute.
            Err(UpdateError::Busy(_)) => {}
            Err(UpdateError::NotFound) => set_device(conn, &r.id, &device, SKIPPED, Some("device deleted"), now)?,
            Err(e @ (UpdateError::Unsupported { .. } | UpdateError::WrongBroker)) => {
                set_device(conn, &r.id, &device, SKIPPED, Some(&e.to_string()), now)?
            }
            // The server couldn't send it (settings, database): a try that
            // failed on our side, not the device's.
            Err(e) => {
                diesel::update(rollout_devices::table.find((&r.id, &device)))
                    .set((rollout_devices::attempts.eq(attempts), rollout_devices::last_sent_at.eq(Some(now))))
                    .execute(conn)?;
                attempt_failed(conn, &r.id, &device, attempts, false, &e.to_string(), now)?;
            }
        }
    }
    if sent > 0 {
        log::info!("[rollout] {} v{}: sent to {sent} devices", r.id, r.version);
    }
    Ok(())
}

/// One pass over every active or paused rollout. `release` is the server's
/// release version (ota::release::current).
pub async fn tick(conn: &mut SqliteConnection, mqtt: &AsyncClient, release: Option<&str>, now: NaiveDateTime) -> QueryResult<()> {
    let open: Vec<Rollout> = firmware_rollouts::table
        .filter(firmware_rollouts::status.eq_any([ACTIVE, PAUSED]))
        .select(Rollout::as_select())
        .load(conn)?;
    for r in open {
        if release != Some(r.version.as_str()) {
            let reason = match release {
                Some(v) => format!("the server now has release {v}"),
                None => "the server no longer has this release".to_string(),
            };
            log::info!("[rollout] {} v{} ended: {reason}", r.id, r.version);
            set_status(conn, &r.id, DONE, Some(&reason), now)?;
            continue;
        }
        settle(conn, &r, now)?;
        if r.status != ACTIVE {
            continue;
        }
        let failed = failures(conn, &r.id)?;
        if failed >= i64::from(r.max_failures) {
            let reason = format!("paused automatically: {failed} devices failed to update");
            log::warn!("[rollout] {} v{} {reason}", r.id, r.version);
            set_status(conn, &r.id, PAUSED, Some(&reason), now)?;
            continue;
        }
        let f = fleet(conn)?;
        reach_new(conn, &r, &f, now)?;
        send_batch(conn, mqtt, &r, &f, now).await?;
        // Everyone reached and settled: finished. A partial rollout stays
        // open, to widen.
        if r.percent == 100 && count_state(conn, &r.id, &[WAITING, SENT])? == 0 {
            set_status(conn, &r.id, DONE, Some("every device has had its chance"), now)?;
        }
    }
    Ok(())
}

/// Runs `tick` every minute, on its own thread.
pub fn start(pool: DbPool, mqtt: AsyncClient) {
    std::thread::Builder::new()
        .name("firmware-rollouts".into())
        .spawn(move || {
            let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
                Ok(rt) => rt,
                Err(e) => {
                    log::error!("[rollout] no runtime: {e}");
                    return;
                }
            };
            loop {
                std::thread::sleep(TICK);
                let Ok(mut conn) = pool.get() else { continue };
                let release = super::release::current().map(|(v, _)| v);
                let now = Utc::now().naive_utc();
                if let Err(e) = rt.block_on(tick(&mut conn, &mqtt, release.as_deref(), now)) {
                    log::error!("[rollout] tick failed: {e}");
                }
            }
        })
        .expect("spawn firmware-rollouts thread");
}

// ── API ──────────────────────────────────────────────────────────────────────

#[derive(Serialize, Default, Debug)]
pub struct Counts {
    pub waiting: i64,
    pub sent: i64,
    pub updated: i64,
    pub failed: i64,
    pub expired: i64,
    pub skipped: i64,
}

#[derive(Serialize)]
pub struct HomeRef {
    pub home_id: String,
    pub email: String,
    pub name: String,
}

#[derive(Serialize)]
pub struct RolloutView {
    pub id: String,
    pub version: String,
    pub status: String,
    pub status_reason: Option<String>,
    pub percent: i32,
    pub homes: Vec<HomeRef>,
    pub per_minute: i32,
    pub max_failures: i32,
    pub created_by: String,
    pub created_at: NaiveDateTime,
    pub updated_at: NaiveDateTime,
    pub counts: Counts,
    /// Who it reaches now (for an open rollout).
    pub reach: Reach,
}

fn homes(conn: &mut SqliteConnection, ids: &HashSet<String>) -> QueryResult<Vec<HomeRef>> {
    let mut h: Vec<HomeRef> = users::table
        .filter(users::id.eq_any(ids))
        .select((users::id, users::email, users::name))
        .load::<(String, String, String)>(conn)?
        .into_iter()
        .map(|(home_id, email, name)| HomeRef { home_id, email, name })
        .collect();
    h.sort_by(|a, b| a.email.cmp(&b.email));
    Ok(h)
}

fn view(conn: &mut SqliteConnection, r: Rollout, f: &Fleet) -> QueryResult<RolloutView> {
    let mut counts = Counts::default();
    for (state, n) in rollout_devices::table
        .filter(rollout_devices::rollout_id.eq(&r.id))
        .group_by(rollout_devices::state)
        .select((rollout_devices::state, diesel::dsl::count_star()))
        .load::<(String, i64)>(conn)?
    {
        match state.as_str() {
            WAITING => counts.waiting = n,
            SENT => counts.sent = n,
            UPDATED => counts.updated = n,
            FAILED => counts.failed = n,
            EXPIRED => counts.expired = n,
            _ => counts.skipped = n,
        }
    }
    let listed = r.listed();
    Ok(RolloutView {
        homes: homes(conn, &listed)?,
        reach: reach(f, &r.version, r.percent, &listed),
        counts,
        id: r.id,
        version: r.version,
        status: r.status,
        status_reason: r.status_reason,
        percent: r.percent,
        per_minute: r.per_minute,
        max_failures: r.max_failures,
        created_by: r.created_by,
        created_at: r.created_at,
        updated_at: r.updated_at,
    })
}

macro_rules! admin {
    ($req:expr, $conn:expr) => {
        match require_app_admin(&$req, $conn) {
            Ok(u) => u,
            Err(r) => return r,
        }
    };
}

fn bad_request(message: &str) -> HttpResponse {
    HttpResponse::BadRequest().json(json!({ "error": message }))
}

fn internal(e: impl std::fmt::Display) -> HttpResponse {
    log::error!("[rollout] {e}");
    HttpResponse::InternalServerError().finish()
}

/// `GET /admin/rollouts`: the server's release, how much of the fleet runs
/// it, and every rollout (newest first).
pub async fn list_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    admin!(req, conn);
    let result = (|| -> QueryResult<serde_json::Value> {
        let f = fleet(conn)?;
        let release = super::release::current();
        let rollouts: Vec<Rollout> = firmware_rollouts::table
            .order(firmware_rollouts::created_at.desc())
            .limit(50)
            .select(Rollout::as_select())
            .load(conn)?;
        let views = rollouts.into_iter().map(|r| view(conn, r, &f)).collect::<QueryResult<Vec<_>>>()?;
        let on_release = release
            .as_ref()
            .map_or(0, |(v, _)| f.devices.iter().filter(|(d, _)| f.versions.get(d) == Some(v)).count());
        Ok(json!({
            "release": release.map(|(version, boards)| json!({ "version": version, "boards": boards })),
            "fleet": { "devices": f.devices.len(), "on_release": on_release },
            "rollouts": views,
        }))
    })();
    match result {
        Ok(v) => HttpResponse::Ok().json(v),
        Err(e) => internal(e),
    }
}

#[derive(Deserialize)]
pub struct PreviewQuery {
    #[serde(default)]
    pub percent: i32,
    /// Comma-separated home ids.
    #[serde(default)]
    pub home_ids: String,
}

/// `GET /admin/rollouts/preview?percent=10&home_ids=a,b`: who a rollout of the
/// server's release with these targets would reach.
pub async fn preview_api(pool: web::Data<DbPool>, req: HttpRequest, q: web::Query<PreviewQuery>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    admin!(req, conn);
    let Some((version, _)) = super::release::current() else {
        return HttpResponse::Conflict().json(json!({"error": "this server has no firmware release"}));
    };
    let listed: HashSet<String> = q.home_ids.split(',').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect();
    match fleet(conn) {
        Ok(f) => HttpResponse::Ok().json(reach(&f, &version, q.percent.clamp(0, 100), &listed)),
        Err(e) => internal(e),
    }
}

#[derive(Deserialize)]
pub struct CreateBody {
    #[serde(default)]
    pub percent: i32,
    #[serde(default)]
    pub home_ids: Vec<String>,
    pub per_minute: Option<i32>,
    pub max_failures: Option<i32>,
}

fn check(percent: i32, per_minute: i32, max_failures: i32) -> Result<(), &'static str> {
    if !(0..=100).contains(&percent) {
        return Err("percent must be 0–100");
    }
    if !(1..=500).contains(&per_minute) {
        return Err("devices per minute must be 1–500");
    }
    if !(1..=10_000).contains(&max_failures) {
        return Err("the failure limit must be 1–10000");
    }
    Ok(())
}

/// The listed homes, all of which must exist.
fn known_homes(conn: &mut SqliteConnection, ids: &[String]) -> Result<Vec<String>, HttpResponse> {
    let ids: Vec<String> = ids.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect::<HashSet<_>>().into_iter().collect();
    let found: i64 = users::table
        .filter(users::id.eq_any(&ids))
        .count()
        .get_result(conn)
        .map_err(internal)?;
    if found as usize != ids.len() {
        return Err(bad_request("one of the accounts doesn't exist"));
    }
    Ok(ids)
}

/// `POST /admin/rollouts`: starts rolling out the server's release. One open
/// (active or paused) rollout at a time: change that one instead.
pub async fn create_api(pool: web::Data<DbPool>, req: HttpRequest, body: web::Json<CreateBody>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let admin = admin!(req, conn);
    let Some((version, _)) = super::release::current() else {
        return HttpResponse::Conflict().json(json!({"error": "this server has no firmware release"}));
    };
    let per_minute = body.per_minute.unwrap_or(DEFAULT_PER_MINUTE);
    let max_failures = body.max_failures.unwrap_or(DEFAULT_MAX_FAILURES);
    if let Err(e) = check(body.percent, per_minute, max_failures) {
        return bad_request(e);
    }
    let listed = match known_homes(conn, &body.home_ids) {
        Ok(l) => l,
        Err(r) => return r,
    };
    if listed.is_empty() && body.percent == 0 {
        return bad_request("pick some accounts or a percentage");
    }
    let now = Utc::now().naive_utc();
    let id = uuid::Uuid::new_v4().to_string();
    let created = conn.immediate_transaction(|conn| {
        let open: i64 = firmware_rollouts::table
            .filter(firmware_rollouts::status.eq_any([ACTIVE, PAUSED]))
            .count()
            .get_result(conn)?;
        if open > 0 {
            return Ok(false);
        }
        diesel::insert_into(firmware_rollouts::table)
            .values((
                firmware_rollouts::id.eq(&id),
                firmware_rollouts::version.eq(&version),
                firmware_rollouts::status.eq(ACTIVE),
                firmware_rollouts::percent.eq(body.percent),
                firmware_rollouts::home_ids.eq(serde_json::to_string(&listed).unwrap_or_else(|_| "[]".into())),
                firmware_rollouts::per_minute.eq(per_minute),
                firmware_rollouts::max_failures.eq(max_failures),
                firmware_rollouts::created_by.eq(&admin.email),
                firmware_rollouts::created_at.eq(now),
                firmware_rollouts::updated_at.eq(now),
            ))
            .execute(conn)?;
        Ok::<_, diesel::result::Error>(true)
    });
    match created {
        Ok(false) => HttpResponse::Conflict().json(json!({"error": "a rollout is already open: change or cancel it first"})),
        Ok(true) => {
            log::info!(
                "[rollout] {} started v{version}: {}% + {} accounts, {per_minute}/min, pause after {max_failures} failures",
                admin.email,
                body.percent,
                listed.len()
            );
            one(conn, &id, StatusCode::CREATED)
        }
        Err(e) => internal(e),
    }
}

use actix_web::http::StatusCode;

fn one(conn: &mut SqliteConnection, id: &str, status: StatusCode) -> HttpResponse {
    let r = firmware_rollouts::table.find(id).select(Rollout::as_select()).first(conn).optional();
    match r {
        Ok(Some(r)) => match fleet(conn).and_then(|f| view(conn, r, &f)) {
            Ok(v) => HttpResponse::build(status).json(v),
            Err(e) => internal(e),
        },
        Ok(None) => HttpResponse::NotFound().finish(),
        Err(e) => internal(e),
    }
}

#[derive(Deserialize)]
pub struct UpdateBody {
    pub percent: Option<i32>,
    pub home_ids: Option<Vec<String>>,
    pub per_minute: Option<i32>,
    pub max_failures: Option<i32>,
    /// "active" (start or resume), "paused" or "cancelled".
    pub status: Option<String>,
}

/// `PUT /admin/rollouts/{id}` (only the fields given change): widen or narrow it, change its pace, pause,
/// resume or cancel it. A finished or cancelled rollout can't change.
pub async fn update_api(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>, body: web::Json<UpdateBody>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let admin = admin!(req, conn);
    let r = match firmware_rollouts::table.find(path.as_str()).select(Rollout::as_select()).first(conn).optional() {
        Ok(Some(r)) => r,
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => return internal(e),
    };
    if r.status != ACTIVE && r.status != PAUSED {
        return HttpResponse::Conflict().json(json!({"error": "this rollout has ended"}));
    }
    let percent = body.percent.unwrap_or(r.percent);
    let per_minute = body.per_minute.unwrap_or(r.per_minute);
    let max_failures = body.max_failures.unwrap_or(r.max_failures);
    if let Err(e) = check(percent, per_minute, max_failures) {
        return bad_request(e);
    }
    let home_ids = match &body.home_ids {
        Some(ids) => match known_homes(conn, ids) {
            Ok(l) => serde_json::to_string(&l).unwrap_or_else(|_| "[]".into()),
            Err(r) => return r,
        },
        None => r.home_ids.clone(),
    };
    let status = match body.status.as_deref() {
        None => r.status.clone(),
        Some(s @ (ACTIVE | PAUSED | CANCELLED)) => s.to_string(),
        Some(_) => return bad_request("status must be active, paused or cancelled"),
    };
    // A status the admin set clears the reason the worker gave.
    let reason = if body.status.is_some() { None } else { r.status_reason.clone() };
    let now = Utc::now().naive_utc();
    if r.status == PAUSED && status == ACTIVE {
        // Resuming: the devices still waiting get a fresh WINDOW from now.
        let fresh = diesel::update(
            rollout_devices::table
                .filter(rollout_devices::rollout_id.eq(&r.id))
                .filter(rollout_devices::state.eq(WAITING)),
        )
        .set(rollout_devices::since.eq(now))
        .execute(conn);
        if let Err(e) = fresh {
            return internal(e);
        }
    }
    let updated = diesel::update(firmware_rollouts::table.find(&r.id))
        .set((
            firmware_rollouts::percent.eq(percent),
            firmware_rollouts::home_ids.eq(&home_ids),
            firmware_rollouts::per_minute.eq(per_minute),
            firmware_rollouts::max_failures.eq(max_failures),
            firmware_rollouts::status.eq(&status),
            firmware_rollouts::status_reason.eq(reason),
            firmware_rollouts::updated_at.eq(now),
        ))
        .execute(conn);
    if let Err(e) = updated {
        return internal(e);
    }
    log::info!(
        "[rollout] {} changed {} v{}: {status}, {percent}%, {per_minute}/min, pause after {max_failures}",
        admin.email,
        r.id,
        r.version
    );
    one(conn, &r.id, StatusCode::OK)
}

type DeviceRow = (
    String, Option<String>, String, Option<String>, String, Option<String>,
    NaiveDateTime, i32, Option<NaiveDateTime>, NaiveDateTime,
);

#[derive(Serialize)]
pub struct DeviceView {
    pub device_id: String,
    pub device_name: Option<String>,
    pub home_id: String,
    pub owner_email: Option<String>,
    pub state: String,
    pub detail: Option<String>,
    /// When its WINDOW started and ends.
    pub since: NaiveDateTime,
    pub until: NaiveDateTime,
    pub attempts: i32,
    pub last_sent_at: Option<NaiveDateTime>,
    pub updated_at: NaiveDateTime,
}

/// `GET /admin/rollouts/{id}/devices`: every device it has sent to, failed
/// ones first.
pub async fn devices_api(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    admin!(req, conn);
    let result = (|| -> QueryResult<Option<Vec<DeviceView>>> {
        let exists: i64 = firmware_rollouts::table.find(path.as_str()).count().get_result(conn)?;
        if exists == 0 {
            return Ok(None);
        }
        let rows = rollout_devices::table
            .filter(rollout_devices::rollout_id.eq(path.as_str()))
            .left_join(managed_devices::table.on(managed_devices::id.eq(rollout_devices::device_id)))
            .left_join(users::table.on(users::id.eq(rollout_devices::home_id)))
            .select((
                rollout_devices::device_id,
                managed_devices::name.nullable(),
                rollout_devices::home_id,
                users::email.nullable(),
                rollout_devices::state,
                rollout_devices::detail,
                rollout_devices::since,
                rollout_devices::attempts,
                rollout_devices::last_sent_at,
                rollout_devices::updated_at,
            ))
            .load::<DeviceRow>(conn)?;
        let mut v: Vec<DeviceView> = rows
            .into_iter()
            .map(|(device_id, device_name, home_id, owner_email, state, detail, since, attempts, last_sent_at, updated_at)| DeviceView {
                device_id, device_name, home_id, owner_email, state, detail, since, until: since + WINDOW, attempts, last_sent_at, updated_at,
            })
            .collect();
        let rank = |s: &str| match s {
            FAILED => 0,
            SENT => 1,
            WAITING => 2,
            EXPIRED => 3,
            SKIPPED => 4,
            _ => 5,
        };
        v.sort_by(|a, b| rank(&a.state).cmp(&rank(&b.state)).then(b.updated_at.cmp(&a.updated_at)));
        Ok(Some(v))
    })();
    match result {
        Ok(Some(v)) => HttpResponse::Ok().json(v),
        Ok(None) => HttpResponse::NotFound().finish(),
        Err(e) => internal(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bigger_percentage_keeps_everyone_a_smaller_one_had() {
        let homes: Vec<String> = (0..2000).map(|i| format!("home-{i}")).collect();
        let none = HashSet::new();
        let at = |p| homes.iter().filter(|h| targets("1.0", p, &none, h)).cloned().collect::<HashSet<_>>();
        let (ten, fifty) = (at(10), at(50));
        assert!(ten.is_subset(&fifty));
        // Roughly the share asked for.
        assert!((150..250).contains(&ten.len()), "{}", ten.len());
        assert!((900..1100).contains(&fifty.len()), "{}", fifty.len());
        assert!(at(0).is_empty());
        assert_eq!(at(100).len(), homes.len());
    }

    #[test]
    fn listed_homes_are_in_whatever_the_percentage() {
        let listed: HashSet<String> = ["vip".to_string()].into();
        assert!(targets("1.0", 0, &listed, "vip"));
        assert!(!targets("1.0", 0, &listed, "other"));
    }

    #[test]
    fn each_release_picks_its_own_homes() {
        let homes: Vec<String> = (0..500).map(|i| format!("home-{i}")).collect();
        let none = HashSet::new();
        let a: HashSet<_> = homes.iter().filter(|h| targets("1.0", 10, &none, h)).collect();
        let b: HashSet<_> = homes.iter().filter(|h| targets("1.1", 10, &none, h)).collect();
        assert_ne!(a, b, "the same homes shouldn't always go first");
    }
}
