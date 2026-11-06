//! The monitoring panel's API, for app admins only (see crate::admin): every
//! customer device across every home, with the firmware it runs, its vitals and
//! connection history, and the alerts each home has been shown. With settings
//! pushed to devices instead of new firmware for each change, this is where we
//! check which versions are out there and what's going wrong.
//!
//! The overview is what ingest and the health monitor already record
//! (device_health, device_events, health_issues, device_firmware). From a
//! device's page an admin can also act on it the way its owner can: update its
//! firmware, restart it, and read its log (devices::logs). Each action is
//! logged with the admin's email.

use std::collections::HashMap;

use actix_web::{HttpRequest, HttpResponse, web};
use chrono::NaiveDateTime;
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::AsyncClient;
use serde::Serialize;
use serde_json::json;

use crate::admin::require_app_admin;
use crate::db::{DbPool, db_conn};
use crate::health::models::{DeviceHealth, HealthIssue};
use crate::health::web::send_to_device;
use crate::schema::{device_events, device_firmware, device_health, device_units, health_issues, managed_devices, ota_events, users};

/// Connection events shown for one device (the table keeps up to 1000).
const EVENTS_SHOWN: i64 = 300;
/// Alerts shown for one device, open and resolved.
const ISSUES_SHOWN: i64 = 100;
/// Update attempts shown for one device.
const OTA_SHOWN: i64 = 50;

#[derive(Serialize, Default)]
pub struct Severities {
    pub critical: usize,
    pub warning: usize,
    pub info: usize,
}

impl Severities {
    fn add(&mut self, severity: &str) {
        match severity {
            "critical" => self.critical += 1,
            "warning" => self.warning += 1,
            _ => self.info += 1,
        }
    }
}

#[derive(Serialize)]
pub struct VersionCount {
    /// None: the device hasn't reported a version yet.
    pub version: Option<String>,
    pub devices: usize,
    /// The newest version out there (as version_key orders them: "1.10.0+abc"
    /// is as new as "1.10.0").
    pub newest: bool,
}

#[derive(Serialize)]
pub struct Summary {
    pub homes: usize,
    pub devices: usize,
    pub online: usize,
    pub offline: usize,
    /// Never heard from since it was added.
    pub unknown: usize,
    pub alerts: Severities,
    /// Newest first.
    pub versions: Vec<VersionCount>,
    pub newest_version: Option<String>,
}

#[derive(Serialize)]
pub struct DeviceRow {
    pub id: String,
    pub name: String,
    pub home_id: String,
    pub owner_name: String,
    pub owner_email: String,
    /// The product it was sold as, for units from the factory.
    pub model: Option<String>,
    pub serial: Option<String>,
    pub created_at: NaiveDateTime,
    /// online / offline / unknown
    pub status: String,
    pub status_changed_at: Option<NaiveDateTime>,
    pub last_seen_at: Option<NaiveDateTime>,
    pub uptime_s: Option<i64>,
    pub rssi: Option<i32>,
    pub free_heap: Option<i32>,
    pub min_free_heap: Option<i32>,
    pub reset_reason: Option<String>,
    pub version: Option<String>,
    pub target_version: Option<String>,
    pub ota_status: Option<String>,
    pub ota_error: Option<String>,
    pub open_alerts: Severities,
    /// Runs an older version than the newest any device reports.
    pub behind: bool,
}

#[derive(Serialize)]
pub struct AlertRow {
    pub id: String,
    pub home_id: String,
    pub owner_name: String,
    pub owner_email: String,
    pub subject_kind: String,
    pub subject_id: String,
    /// The device's name, for alerts about a device.
    pub subject_name: Option<String>,
    pub code: String,
    pub severity: String,
    pub title: String,
    pub detail: String,
    pub first_seen_at: NaiveDateTime,
    pub last_seen_at: NaiveDateTime,
    pub resolved_at: Option<NaiveDateTime>,
    pub dismissed_at: Option<NaiveDateTime>,
}

#[derive(Serialize)]
pub struct Overview {
    pub summary: Summary,
    pub devices: Vec<DeviceRow>,
    /// Open alerts in every home (dismissed ones included, marked), most severe
    /// first, then newest.
    pub alerts: Vec<AlertRow>,
}

#[derive(Serialize)]
pub struct EventRow {
    pub kind: String,
    pub detail: Option<String>,
    pub created_at: NaiveDateTime,
}

#[derive(Serialize)]
pub struct OtaRow {
    pub version: String,
    pub phase: String,
    pub detail: Option<String>,
    pub created_at: NaiveDateTime,
}

#[derive(Serialize)]
pub struct DeviceDetail {
    pub device: DeviceRow,
    /// connect / disconnect / reboot, newest first.
    pub events: Vec<EventRow>,
    /// Open and resolved, newest first.
    pub alerts: Vec<AlertRow>,
    pub updates: Vec<OtaRow>,
}

/// Orders versions like semver: "1.10.2" after "1.9.0" (numeric parts as
/// numbers), and a release after its pre-releases ("1.10.0" after
/// "1.10.0-rc1"). Build metadata ("+abc") is ignored.
fn version_key(v: &str) -> (Vec<u64>, bool, String) {
    let v = v.trim_start_matches('v');
    let v = v.split('+').next().unwrap_or(v);
    let (core, pre) = match v.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (v, None),
    };
    let mut nums: Vec<u64> = core.split('.').map(|p| p.parse().unwrap_or(0)).collect();
    while nums.last() == Some(&0) && nums.len() > 1 {
        nums.pop();
    }
    (nums, pre.is_none(), pre.unwrap_or_default().to_string())
}

fn mark_behind(devices: &mut [DeviceRow], newest: Option<&str>) {
    let Some(newest) = newest.map(version_key) else { return };
    for d in devices {
        d.behind = d.version.as_deref().is_some_and(|v| version_key(v) < newest);
    }
}

fn severity_rank(s: &str) -> u8 {
    match s {
        "critical" => 0,
        "warning" => 1,
        _ => 2,
    }
}

struct Owner {
    name: String,
    email: String,
}

/// Every account by id, or just `only`'s.
fn owners(conn: &mut SqliteConnection, only: Option<&str>) -> QueryResult<HashMap<String, Owner>> {
    let mut q = users::table.select((users::id, users::name, users::email)).into_boxed();
    if let Some(id) = only {
        q = q.filter(users::id.eq(id.to_string()));
    }
    Ok(q
        .load::<(String, String, String)>(conn)?
        .into_iter()
        .map(|(id, name, email)| (id, Owner { name, email }))
        .collect())
}

type Firmware = (Option<String>, Option<String>, String, Option<String>);

/// Every device row, or just `only`'s: then every query reads that device's
/// rows alone.
fn device_rows(
    conn: &mut SqliteConnection,
    owners: &HashMap<String, Owner>,
    only: Option<&str>,
) -> QueryResult<Vec<DeviceRow>> {
    let mut q = managed_devices::table
        .select((managed_devices::id, managed_devices::user_id, managed_devices::name, managed_devices::created_at))
        .into_boxed();
    if let Some(id) = only {
        q = q.filter(managed_devices::id.eq(id.to_string()));
    }
    let devices = q.load::<(String, String, String, NaiveDateTime)>(conn)?;

    let mut hq = device_health::table.select(DeviceHealth::as_select()).into_boxed();
    if let Some(id) = only {
        hq = hq.filter(device_health::device_id.eq(id.to_string()));
    }
    let health: HashMap<(String, String), DeviceHealth> = hq
        .load(conn)?
        .into_iter()
        .map(|h| ((h.user_id.clone(), h.device_id.clone()), h))
        .collect();
    let mut fq = device_firmware::table.into_boxed();
    let mut uq = device_units::table.filter(device_units::device_id.is_not_null()).into_boxed();
    let mut iq = health_issues::table
        .filter(health_issues::subject_kind.eq("device"))
        .filter(health_issues::resolved_at.is_null())
        .into_boxed();
    if let Some(id) = only {
        fq = fq.filter(device_firmware::device_id.eq(id.to_string()));
        uq = uq.filter(device_units::device_id.eq(id.to_string()));
        iq = iq.filter(health_issues::subject_id.eq(id.to_string()));
    }
    let firmware: HashMap<String, Firmware> = fq
        .select((
            device_firmware::device_id,
            device_firmware::current_version,
            device_firmware::target_version,
            device_firmware::ota_status,
            device_firmware::last_error,
        ))
        .load::<(String, Option<String>, Option<String>, String, Option<String>)>(conn)?
        .into_iter()
        .map(|(id, cur, tgt, st, err)| (id, (cur, tgt, st, err)))
        .collect();
    let units: HashMap<String, (String, String)> = uq
        .select((device_units::device_id, device_units::model, device_units::serial))
        .load::<(Option<String>, String, String)>(conn)?
        .into_iter()
        .filter_map(|(d, m, s)| Some((d?, (m, s))))
        .collect();
    let mut open: HashMap<String, Severities> = HashMap::new();
    for (subject, severity) in iq
        .select((health_issues::subject_id, health_issues::severity))
        .load::<(String, String)>(conn)?
    {
        open.entry(subject).or_default().add(&severity);
    }

    let mut rows: Vec<DeviceRow> = devices
        .into_iter()
        .map(|(id, home_id, name, created_at)| {
            let owner = owners.get(&home_id);
            let h = health.get(&(home_id.clone(), id.clone()));
            let fw = firmware.get(&id);
            let unit = units.get(&id);
            DeviceRow {
                owner_name: owner.map(|o| o.name.clone()).unwrap_or_default(),
                owner_email: owner.map(|o| o.email.clone()).unwrap_or_default(),
                model: unit.map(|u| u.0.clone()),
                serial: unit.map(|u| u.1.clone()),
                created_at,
                status: h.map(|h| h.status.clone()).unwrap_or_else(|| "unknown".into()),
                status_changed_at: h.map(|h| h.status_changed_at),
                last_seen_at: h.and_then(|h| h.last_seen_at),
                uptime_s: h.and_then(|h| h.uptime_s),
                rssi: h.and_then(|h| h.rssi),
                free_heap: h.and_then(|h| h.free_heap),
                min_free_heap: h.and_then(|h| h.min_free_heap),
                reset_reason: h.and_then(|h| h.reset_reason.clone()),
                version: fw.and_then(|f| f.0.clone()),
                target_version: fw.and_then(|f| f.1.clone()),
                ota_status: fw.map(|f| f.2.clone()),
                ota_error: fw.and_then(|f| f.3.clone()),
                open_alerts: open.remove(&id).unwrap_or_default(),
                behind: false,
                id,
                home_id,
                name,
            }
        })
        .collect();
    rows.sort_by(|a, b| {
        (a.owner_name.to_lowercase(), &a.home_id, a.name.to_lowercase())
            .cmp(&(b.owner_name.to_lowercase(), &b.home_id, b.name.to_lowercase()))
    });
    Ok(rows)
}

fn alert_rows(issues: Vec<HealthIssue>, owners: &HashMap<String, Owner>, names: &HashMap<String, String>) -> Vec<AlertRow> {
    issues
        .into_iter()
        .map(|i| {
            let owner = owners.get(&i.user_id);
            AlertRow {
                owner_name: owner.map(|o| o.name.clone()).unwrap_or_default(),
                owner_email: owner.map(|o| o.email.clone()).unwrap_or_default(),
                subject_name: (i.subject_kind == "device").then(|| names.get(&i.subject_id).cloned()).flatten(),
                id: i.id,
                home_id: i.user_id,
                subject_kind: i.subject_kind,
                subject_id: i.subject_id,
                code: i.code,
                severity: i.severity,
                title: i.title,
                detail: i.detail,
                first_seen_at: i.first_seen_at,
                last_seen_at: i.last_seen_at,
                resolved_at: i.resolved_at,
                dismissed_at: i.dismissed_at,
            }
        })
        .collect()
}

pub fn overview(conn: &mut SqliteConnection) -> QueryResult<Overview> {
    let owners = owners(conn, None)?;
    let mut devices = device_rows(conn, &owners, None)?;
    let names: HashMap<String, String> = devices.iter().map(|d| (d.id.clone(), d.name.clone())).collect();
    let mut issues: Vec<HealthIssue> = health_issues::table
        .filter(health_issues::resolved_at.is_null())
        .select(HealthIssue::as_select())
        .load(conn)?;
    issues.sort_by(|a, b| {
        severity_rank(&a.severity)
            .cmp(&severity_rank(&b.severity))
            .then(b.first_seen_at.cmp(&a.first_seen_at))
    });
    let alerts = alert_rows(issues, &owners, &names);

    let mut by_version: HashMap<Option<String>, usize> = HashMap::new();
    let mut severities = Severities::default();
    let (mut online, mut offline, mut unknown) = (0, 0, 0);
    let mut homes = std::collections::HashSet::new();
    for d in &devices {
        homes.insert(d.home_id.clone());
        *by_version.entry(d.version.clone()).or_default() += 1;
        match d.status.as_str() {
            "online" => online += 1,
            "offline" => offline += 1,
            _ => unknown += 1,
        }
    }
    // Dismissed ones too, like each device's count and the Alerts tab: the
    // user hid it, but the problem is still there.
    for a in &alerts {
        severities.add(&a.severity);
    }
    let mut versions: Vec<VersionCount> =
        by_version.into_iter().map(|(version, devices)| VersionCount { version, devices, newest: false }).collect();
    versions.sort_by(|a, b| match (&a.version, &b.version) {
        (Some(x), Some(y)) => version_key(y).cmp(&version_key(x)),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal,
    });
    let newest_version = versions.first().and_then(|v| v.version.clone());
    if let Some(newest) = newest_version.as_deref().map(version_key) {
        for v in &mut versions {
            v.newest = v.version.as_deref().map(version_key).as_ref() == Some(&newest);
        }
    }
    mark_behind(&mut devices, newest_version.as_deref());

    Ok(Overview {
        summary: Summary {
            homes: homes.len(),
            devices: devices.len(),
            online,
            offline,
            unknown,
            alerts: severities,
            versions,
            newest_version,
        },
        devices,
        alerts,
    })
}

pub fn device_detail(conn: &mut SqliteConnection, device_id: &str) -> QueryResult<Option<DeviceDetail>> {
    let Some(home) = managed_devices::table
        .find(device_id)
        .select(managed_devices::user_id)
        .first::<String>(conn)
        .optional()?
    else {
        return Ok(None);
    };
    let owners = owners(conn, Some(&home))?;
    let Some(mut device) = device_rows(conn, &owners, Some(device_id))?.into_iter().next() else {
        return Ok(None);
    };
    let newest = device_firmware::table
        .filter(device_firmware::current_version.is_not_null())
        .select(device_firmware::current_version)
        .distinct()
        .load::<Option<String>>(conn)?
        .into_iter()
        .flatten()
        .max_by_key(|v| version_key(v));
    mark_behind(std::slice::from_mut(&mut device), newest.as_deref());
    let events = device_events::table
        .filter(device_events::user_id.eq(&device.home_id))
        .filter(device_events::device_id.eq(device_id))
        .order((device_events::created_at.desc(), device_events::id.desc()))
        .limit(EVENTS_SHOWN)
        .select((device_events::kind, device_events::detail, device_events::created_at))
        .load::<(String, Option<String>, NaiveDateTime)>(conn)?
        .into_iter()
        .map(|(kind, detail, created_at)| EventRow { kind, detail, created_at })
        .collect();
    let issues = health_issues::table
        .filter(health_issues::user_id.eq(&device.home_id))
        .filter(health_issues::subject_kind.eq("device"))
        .filter(health_issues::subject_id.eq(device_id))
        .order(health_issues::first_seen_at.desc())
        .limit(ISSUES_SHOWN)
        .select(HealthIssue::as_select())
        .load(conn)?;
    let names = HashMap::from([(device.id.clone(), device.name.clone())]);
    let alerts = alert_rows(issues, &owners, &names);
    let updates = ota_events::table
        .filter(ota_events::device_id.eq(device_id))
        .order(ota_events::created_at.desc())
        .limit(OTA_SHOWN)
        .select((ota_events::version, ota_events::phase, ota_events::detail, ota_events::created_at))
        .load::<(String, String, Option<String>, NaiveDateTime)>(conn)?
        .into_iter()
        .map(|(version, phase, detail, created_at)| OtaRow { version, phase, detail, created_at })
        .collect();
    Ok(Some(DeviceDetail { device, events, alerts, updates }))
}

/// `GET /admin/monitoring`: every device in every home, the firmware versions
/// out there, and the open alerts.
pub async fn overview_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    if let Err(r) = require_app_admin(&req, conn) {
        return r;
    }
    match overview(conn) {
        Ok(o) => HttpResponse::Ok().json(o),
        Err(e) => {
            log::error!("[monitoring] overview: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

/// `GET /admin/monitoring/devices/{id}`: one device's connection log, its
/// alerts (resolved ones too) and update attempts.
pub async fn device_api(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    if let Err(r) = require_app_admin(&req, conn) {
        return r;
    }
    match device_detail(conn, &path) {
        Ok(Some(d)) => HttpResponse::Ok().json(d),
        Ok(None) => HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("[monitoring] device {}: {e}", path.as_str());
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Actions ──────────────────────────────────────────────────────────────────

/// The home `device_id` is in, or a 404.
fn home_of(conn: &mut SqliteConnection, device_id: &str) -> Result<String, HttpResponse> {
    managed_devices::table
        .find(device_id)
        .select(managed_devices::user_id)
        .first::<String>(conn)
        .optional()
        .map_err(|e| {
            log::error!("[monitoring] device {device_id}: {e}");
            HttpResponse::InternalServerError().finish()
        })?
        .ok_or_else(|| HttpResponse::NotFound().json(json!({"error": "device not found"})))
}

/// The signed-in admin's email and the device's home, or the response to give.
fn admin_and_home(
    pool: &DbPool,
    req: &HttpRequest,
    device_id: &str,
) -> Result<(String, String), HttpResponse> {
    let conn = &mut pool.get().map_err(|_| HttpResponse::ServiceUnavailable().finish())?;
    let admin = require_app_admin(req, conn)?;
    let home = home_of(conn, device_id)?;
    Ok((admin.email, home))
}

/// `GET /admin/monitoring/devices/{id}/logs`: the device's last log lines,
/// oldest first.
pub async fn logs_api(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    if let Err(r) = require_app_admin(&req, conn) {
        return r;
    }
    let home = match home_of(conn, &path) {
        Ok(h) => h,
        Err(r) => return r,
    };
    match crate::devices::logs::lines(conn, &home, &path, crate::devices::logs::LINES_PER_DEVICE) {
        Ok(lines) => HttpResponse::Ok().json(json!({ "lines": lines })),
        Err(e) => {
            log::error!("[monitoring] logs for device {}: {e}", path.as_str());
            HttpResponse::InternalServerError().finish()
        }
    }
}

/// `POST /admin/monitoring/devices/{id}/logs/request`: asks the device for its
/// system info (firmware, uptime, heap, Wi-Fi, last reset), which it answers on
/// its log.
pub async fn request_logs_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    match admin_and_home(&pool, &req, &path) {
        Ok((_, home)) => send_to_device(&mqtt, &home, &path, "debug").await,
        Err(r) => r,
    }
}

/// `POST /admin/monitoring/devices/{id}/restart`: reboots the device, as its
/// owner's Restart does.
pub async fn restart_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    match admin_and_home(&pool, &req, &path) {
        Ok((admin, home)) => {
            log::info!("[monitoring] {admin} restarted device={} home={home}", path.as_str());
            send_to_device(&mqtt, &home, &path, "restart").await
        }
        Err(r) => r,
    }
}

/// `POST /admin/monitoring/devices/{id}/update`: updates the device as its
/// owner's Update does: its settings, and this server's firmware release for
/// its board if it isn't running it, sent now (or when it next comes online).
/// Answers like `POST /devices/{id}/ota/build`.
pub async fn update_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let device_id = path.into_inner();
    let (admin, home) = match admin_and_home(&pool, &req, &device_id) {
        Ok(v) => v,
        Err(r) => return r,
    };
    log::info!("[monitoring] {admin} sent an update to device={device_id} home={home}");
    let body = crate::ota::web::BuildBody { wifi_ssid: None, wifi_pass: None, version: None, deploy: true };
    crate::ota::web::start_build(pool, mqtt, home, device_id, body).await
}

#[cfg(test)]
mod tests {
    use super::version_key;

    #[test]
    fn versions_order_numerically() {
        assert!(version_key("1.10.0") > version_key("1.9.3"));
        assert!(version_key("v2.0.0") > version_key("1.99.0"));
        assert!(version_key("1.10.0") > version_key("1.10.0-rc1"));
        assert!(version_key("1.10.0-rc2") > version_key("1.10.0-rc1"));
        assert!(version_key("1.10.0-rc1") > version_key("1.9.9"));
        assert_eq!(version_key("1.10.0+abc"), version_key("1.10.0"));
        assert_eq!(version_key("1.10"), version_key("1.10.0"));
    }
}
