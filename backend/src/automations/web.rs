use actix_web::{HttpRequest, HttpResponse, web};
use chrono::{Duration, Utc};
use diesel::sqlite::SqliteConnection;
use rumqttc::AsyncClient;
use serde::Deserialize;
use serde_json::{Value, json};

use super::db::{self, AutomationFields};
use super::engine::{publish_scanner_config, request_sweep, reschedule_user};
use super::execute::{run_actions, target_ok};
use super::models::{Action, Automation, AutomationInput, AutomationRow, PersonOut, Target, Trigger, uses_sun};
use super::presence::{clamp_away_minutes, is_private_mac, normalize_mac};
use super::schedule::next_fire;
use super::sun::{Geo, SunEvent, round_coord, sun_time};
use crate::db::{DbPool, db_conn};
use crate::homes::{HomeCtx, Level, NOT_ALLOWED_DEVICE, forbidden, require_home};

macro_rules! auth {
    ($req:expr, $conn:expr) => {
        match require_home(&$req, $conn) {
            Ok(h) => h,
            Err(r) => return r,
        }
    };
}

fn internal(e: impl std::fmt::Display) -> HttpResponse {
    log::error!("{e}");
    HttpResponse::InternalServerError().finish()
}

fn bad(msg: impl Into<String>) -> HttpResponse {
    HttpResponse::BadRequest().json(json!({ "error": msg.into() }))
}

fn to_json(row: &AutomationRow) -> Option<Value> {
    Automation::from_row(row).map(|a| serde_json::to_value(a).unwrap_or(Value::Null))
}

/// Checks an input against the database (people and devices it names) and
/// turns it into the stored fields.
fn prepare<'a>(conn: &mut SqliteConnection, home: &HomeCtx, body: &'a AutomationInput) -> Result<AutomationFields<'a>, HttpResponse> {
    let user_id = home.home_id.as_str();
    let now = Utc::now();
    body.validate(now).map_err(bad)?;
    let people = db::list_people(conn, user_id).map_err(internal)?;
    for pid in body.person_ids() {
        if !people.iter().any(|p| p.id == pid) {
            return Err(bad("that person is no longer registered"));
        }
    }
    for a in &body.actions {
        if !target_ok(conn, user_id, a).map_err(internal)? {
            return Err(bad("one of the devices can't be found or can't be switched on and off"));
        }
    }
    if !controls_all(conn, home, &body.actions).map_err(internal)? {
        return Err(forbidden(NOT_ALLOWED_DEVICE));
    }
    let (tz, geo) = db::user_place(conn, user_id).map_err(internal)?;
    if geo.is_none() && body.uses_sun() {
        return Err(bad("share the home's location to use sunrise and sunset"));
    }
    let next = match &body.trigger {
        // `validate` allows a one-shot up to a minute in the past (the time the
        // user picked went by while they were saving): run it on the next tick
        // instead of storing a timer that can never fire.
        Trigger::Once { at } if body.enabled => Some((*at).max(now)),
        t if body.enabled => next_fire(t, now, &tz, geo),
        _ => None,
    };
    Ok(AutomationFields {
        name: body.name.trim(),
        enabled: body.enabled,
        trigger_json: serde_json::to_string(&body.trigger).unwrap_or_default(),
        condition_json: serde_json::to_string(&body.condition).unwrap_or_else(|_| "{}".into()),
        actions_json: serde_json::to_string(&body.actions).unwrap_or_else(|_| "[]".into()),
        next_fire_at: next.map(|t| t.naive_utc()),
    })
}

/// Whether `home`'s user may drive every device these actions switch. An
/// automation runs with the home's rights, so a member must not be able to
/// create, change, run, pause or delete one that reaches past their limits.
fn controls_all(conn: &mut SqliteConnection, home: &HomeCtx, actions: &[Action]) -> diesel::QueryResult<bool> {
    let Some(topo) = home.topology(conn)? else {
        return Ok(true);
    };
    let component_level = |conn: &mut SqliteConnection, id: &str| -> diesel::QueryResult<Level> {
        Ok(match crate::templates::db::get_component_for_user(conn, id, &home.home_id)? {
            Some(c) => home.component_level(&topo, &c.template_id, &c.config),
            None => Level::None,
        })
    };
    for a in actions {
        let levels = match &a.target {
            Target::Component { id } => vec![component_level(conn, id)?],
            Target::IntegrationDevice { id } => vec![home.integration_device_level(id, topo.room_of_integration_device(id))],
            // Every device the command switches.
            Target::Command { id } => match super::execute::command_component_ids(conn, &home.home_id, id)? {
                Some(ids) => ids.iter().map(|c| component_level(conn, c)).collect::<diesel::QueryResult<_>>()?,
                None => vec![Level::None],
            },
        };
        if levels.iter().any(|l| *l != Level::Control) {
            return Ok(false);
        }
    }
    Ok(true)
}

/// For changes to an existing automation: the caller may author automations
/// and controls everything it switches.
fn may_change(conn: &mut SqliteConnection, home: &HomeCtx, id: &str) -> Result<(), HttpResponse> {
    home.require_author()?;
    let row = match db::get_automation(conn, id, &home.home_id) {
        Ok(Some(r)) => r,
        Ok(None) => return Err(HttpResponse::NotFound().finish()),
        Err(e) => return Err(internal(e)),
    };
    let actions = Automation::from_row(&row).map(|a| a.actions).unwrap_or_default();
    if !controls_all(conn, home, &actions).map_err(internal)? {
        return Err(forbidden(NOT_ALLOWED_DEVICE));
    }
    Ok(())
}

macro_rules! check {
    ($e:expr) => {
        if let Err(r) = $e {
            return r;
        }
    };
}

// ── Automations ───────────────────────────────────────────────────────────────

pub async fn list_automations_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = auth!(req, conn);
    match db::list_automations(conn, &home.home_id) {
        Ok(rows) => HttpResponse::Ok().json(rows.iter().filter_map(to_json).collect::<Vec<_>>()),
        Err(e) => internal(e),
    }
}

pub async fn create_automation_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    body: web::Json<AutomationInput>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = auth!(req, conn);
    check!(home.require_author());
    let fields = match prepare(conn, &home, &body) {
        Ok(f) => f,
        Err(r) => return r,
    };
    match db::create_automation(conn, &home.home_id, fields) {
        Ok(row) => HttpResponse::Created().json(to_json(&row)),
        Err(e) => internal(e),
    }
}

pub async fn update_automation_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<AutomationInput>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = auth!(req, conn);
    let id = path.into_inner();
    check!(may_change(conn, &home, &id));
    let fields = match prepare(conn, &home, &body) {
        Ok(f) => f,
        Err(r) => return r,
    };
    match db::update_automation(conn, &id, &home.home_id, fields) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => match db::get_automation(conn, &id, &home.home_id) {
            Ok(Some(row)) => HttpResponse::Ok().json(to_json(&row)),
            Ok(None) => HttpResponse::NotFound().finish(),
            Err(e) => internal(e),
        },
        Err(e) => internal(e),
    }
}

#[derive(Deserialize)]
pub struct EnabledBody {
    pub enabled: bool,
}

/// The on/off switch on each card. Turning a timer back on schedules it from
/// now; a one-shot whose moment passed while it was off can't be re-enabled.
pub async fn set_automation_enabled_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<EnabledBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = auth!(req, conn);
    let id = path.into_inner();
    check!(may_change(conn, &home, &id));
    let row = match db::get_automation(conn, &id, &home.home_id) {
        Ok(Some(r)) => r,
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => return internal(e),
    };
    let Some(a) = Automation::from_row(&row) else {
        return bad("this automation can't be read; delete and recreate it");
    };
    let next = if body.enabled {
        let (tz, geo) = match db::user_place(conn, &home.home_id) {
            Ok(p) => p,
            Err(e) => return internal(e),
        };
        if geo.is_none() && uses_sun(&a.trigger, &a.condition) {
            return bad("share the home's location to use sunrise and sunset");
        }
        let next = next_fire(&a.trigger, Utc::now(), &tz, geo);
        if next.is_none() && matches!(a.trigger, Trigger::Sun { .. }) {
            return bad("share the home's location to use sunrise and sunset");
        }
        if next.is_none() && !a.trigger.is_presence() {
            return bad("that time has already passed — edit the timer to pick a new one");
        }
        next
    } else {
        None
    };
    match db::set_enabled(conn, &id, &home.home_id, body.enabled, next.map(|t| t.naive_utc())) {
        Ok(_) => match db::get_automation(conn, &id, &home.home_id) {
            Ok(Some(row)) => HttpResponse::Ok().json(to_json(&row)),
            Ok(None) => HttpResponse::NotFound().finish(),
            Err(e) => internal(e),
        },
        Err(e) => internal(e),
    }
}

/// "Test it" — run the actions now, ignoring trigger and conditions.
pub async fn run_automation_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let (user_id, actions) = {
        let conn = &mut db_conn!(pool);
        let home = auth!(req, conn);
        let id = path.into_inner();
        check!(may_change(conn, &home, &id));
        let row = match db::get_automation(conn, &id, &home.home_id) {
            Ok(Some(r)) => r,
            Ok(None) => return HttpResponse::NotFound().finish(),
            Err(e) => return internal(e),
        };
        let Some(a) = Automation::from_row(&row) else {
            return bad("this automation can't be read");
        };
        (home.home_id, a.actions)
    };
    let sent = run_actions(&pool, &mqtt, &user_id, &actions).await;
    HttpResponse::Ok().json(json!({ "sent": sent, "total": actions.len() }))
}

pub async fn delete_automation_api(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = auth!(req, conn);
    let id = path.into_inner();
    check!(may_change(conn, &home, &id));
    match db::delete_automation(conn, &id, &home.home_id) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => HttpResponse::NoContent().finish(),
        Err(e) => internal(e),
    }
}

// ── Settings ──────────────────────────────────────────────────────────────────

fn parse_ids(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

pub async fn get_settings_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = auth!(req, conn);
    let reports = match db::scanner_reports(conn, &home.home_id) {
        Ok(r) => r,
        Err(e) => return internal(e),
    };
    match db::get_settings(conn, &home.home_id) {
        Ok(s) => HttpResponse::Ok().json(json!({
            // Approximate (~10 km) home location for sun automations, or null.
            "location": s.as_ref().and_then(|s| s.geo()).map(|g| json!({ "lat": g.lat, "lng": g.lng })),
            "sun_today": s.as_ref().and_then(sun_today),
            "timezone": s.as_ref().and_then(|s| s.timezone.as_deref()).unwrap_or("UTC"),
            // False until a client has chosen one, so the app knows to send
            // the browser's before the user sets a clock-time timer.
            "timezone_set": s.as_ref().is_some_and(|s| s.timezone.is_some()),
            "away_after_minutes": s.as_ref().map_or(10, |s| s.away_after_minutes),
            "scanner_device_ids": s.as_ref().map(|s| parse_ids(&s.scanner_device_ids)).unwrap_or_default(),
            "last_scan_at": s.as_ref().and_then(|s| s.last_scan_at).map(|t| t.and_utc()),
            // Each watcher's own last report (absent: it never reported, so
            // its firmware probably predates Wi-Fi watching).
            "scanners": reports.iter().map(|(id, at)| json!({ "device_id": id, "last_scan_at": at.and_utc() })).collect::<Vec<_>>(),
        })),
        Err(e) => internal(e),
    }
}

/// Today's sun times at the home (in its timezone), so the app can show
/// "Sunset today 16:52" next to sun rules. Null fields: no such event today.
fn sun_today(s: &super::models::SettingsRow) -> Option<Value> {
    let geo = s.geo()?;
    let tz = super::schedule::parse_tz(s.timezone.as_deref().unwrap_or("UTC"));
    let date = Utc::now().with_timezone(&tz).date_naive();
    let at = |e| sun_time(e, date, geo, &tz);
    Some(json!({
        "date": date.to_string(),
        "dawn": at(SunEvent::Dawn),
        "sunrise": at(SunEvent::Sunrise),
        "sunset": at(SunEvent::Sunset),
        "dusk": at(SunEvent::Dusk),
    }))
}

#[derive(Deserialize, Clone, Copy)]
pub struct LocationBody {
    pub lat: f64,
    pub lng: f64,
}

/// Absent → `None` (leave it), `null` → `Some(None)` (clear it).
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> {
    Ok(Some(Option::deserialize(d)?))
}

#[derive(Deserialize)]
pub struct SettingsBody {
    /// `{lat, lng}` to set (rounded to ~10 km before it is stored), `null` to
    /// forget it.
    #[serde(default, deserialize_with = "present")]
    pub location: Option<Option<LocationBody>>,
    pub timezone: Option<String>,
    pub away_after_minutes: Option<i32>,
    pub scanner_device_ids: Option<Vec<String>>,
}

pub async fn put_settings_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    body: web::Json<SettingsBody>,
) -> HttpResponse {
    let (user_id, started, stopped) = {
        let conn = &mut db_conn!(pool);
        let home = auth!(req, conn);
        check!(home.require_manage());
        let current = match db::get_settings(conn, &home.home_id) {
            Ok(s) => s,
            Err(e) => return internal(e),
        };
        let tz: Option<String> = match &body.timezone {
            Some(t) if t.parse::<chrono_tz::Tz>().is_err() => return bad("unknown timezone"),
            Some(t) => Some(t.clone()),
            None => current.as_ref().and_then(|s| s.timezone.clone()),
        };
        let away = clamp_away_minutes(
            body.away_after_minutes
                .or(current.as_ref().map(|s| s.away_after_minutes))
                .unwrap_or(10),
        );
        let old_ids = current.as_ref().map(|s| parse_ids(&s.scanner_device_ids)).unwrap_or_default();
        let new_ids = match &body.scanner_device_ids {
            None => old_ids.clone(),
            Some(ids) => {
                let mut out = Vec::new();
                for id in ids {
                    match crate::templates::db::get_managed_device(conn, id, &home.home_id) {
                        Ok(Some(_)) if !out.contains(id) => out.push(id.clone()),
                        Ok(Some(_)) => {}
                        Ok(None) => return bad("unknown scanner device"),
                        Err(e) => return internal(e),
                    }
                }
                out
            }
        };
        let old_geo = current.as_ref().and_then(|s| s.geo());
        let geo = match body.location {
            None => old_geo,
            Some(Some(l)) if l.lat.is_finite() && l.lng.is_finite() && l.lat.abs() <= 90.0 && l.lng.abs() <= 180.0 => {
                Some(Geo { lat: round_coord(l.lat), lng: round_coord(l.lng) })
            }
            Some(Some(_)) => return bad("that location is out of range"),
            Some(None) => None,
        };
        let place_changed = current.as_ref().and_then(|s| s.timezone.clone()) != tz || old_geo != geo;
        // One transaction: a failed reschedule must not leave a new zone or
        // location stored with timers still set for the old one.
        let saved = conn.immediate_transaction(|conn| {
            db::upsert_settings(conn, &home.home_id, tz.as_deref(), geo, away, &serde_json::to_string(&new_ids).unwrap_or_default())?;
            if place_changed {
                reschedule_user(conn, &home.home_id, Utc::now())?;
            }
            Ok::<_, diesel::result::Error>(())
        });
        if let Err(e) = saved {
            return internal(e);
        }
        let started: Vec<String> = new_ids.iter().filter(|i| !old_ids.contains(i)).cloned().collect();
        let stopped: Vec<String> = old_ids.iter().filter(|i| !new_ids.contains(i)).cloned().collect();
        (home.home_id, started, stopped)
    };
    for d in &started {
        publish_scanner_config(&mqtt, &user_id, d, true).await;
    }
    for d in &stopped {
        publish_scanner_config(&mqtt, &user_id, d, false).await;
    }
    get_settings_api(pool, req).await
}

// ── People ────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct PersonBody {
    pub name: String,
    pub mac: String,
    /// The home member (or owner) this phone belongs to, if any.
    #[serde(default)]
    pub member_user_id: Option<String>,
}

/// The member a person is linked to, checked to be the owner or a member of
/// this home.
fn person_member(conn: &mut SqliteConnection, home: &HomeCtx, body: &PersonBody) -> Result<Option<String>, HttpResponse> {
    let Some(uid) = body.member_user_id.as_deref().map(str::trim).filter(|u| !u.is_empty()) else {
        return Ok(None);
    };
    let in_home = uid == home.home_id
        || crate::homes::db::membership(conn, uid).map_err(internal)?.is_some_and(|m| m.home_id == home.home_id);
    if !in_home {
        return Err(bad("that person isn't part of this home"));
    }
    Ok(Some(uid.to_string()))
}

/// Members manage only their own phone: someone else's phone is what the
/// owner's "when Olivia gets home" automations run on, with the home's rights.
/// `existing` is the person being changed (None when adding one), `member`
/// who it will be linked to afterwards (None when deleting).
fn may_edit_person(
    conn: &mut SqliteConnection,
    home: &HomeCtx,
    existing: Option<&str>,
    member: Option<Option<&str>>,
) -> Result<(), HttpResponse> {
    if home.role.can_manage() {
        return Ok(());
    }
    let me = home.user.id.as_str();
    let forbidden = || crate::homes::forbidden("You can only add or change your own phone. Ask the owner or an admin.");
    if let Some(id) = existing {
        let people = db::list_people(conn, &home.home_id).map_err(internal)?;
        let Some(p) = people.iter().find(|p| p.id == id) else {
            return Err(HttpResponse::NotFound().finish());
        };
        if p.member_user_id.as_deref() != Some(me) {
            return Err(forbidden());
        }
    }
    match member {
        Some(m) if m != Some(me) => Err(forbidden()),
        _ => Ok(()),
    }
}

impl PersonBody {
    fn checked(&self) -> Result<(String, String), HttpResponse> {
        let name = self.name.trim();
        if name.is_empty() || name.chars().count() > 40 {
            return Err(bad("name must be 1–40 characters"));
        }
        let mac = normalize_mac(&self.mac).ok_or_else(|| bad("that doesn't look like a MAC address (aa:bb:cc:dd:ee:ff)"))?;
        Ok((name.to_string(), mac))
    }
}

fn is_unique_violation(e: &diesel::result::Error) -> bool {
    matches!(
        e,
        diesel::result::Error::DatabaseError(diesel::result::DatabaseErrorKind::UniqueViolation, _)
    )
}

pub async fn list_people_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = auth!(req, conn);
    match db::list_people(conn, &home.home_id) {
        Ok(people) => HttpResponse::Ok().json(people.iter().map(PersonOut::from).collect::<Vec<_>>()),
        Err(e) => internal(e),
    }
}

pub async fn create_person_api(pool: web::Data<DbPool>, req: HttpRequest, body: web::Json<PersonBody>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = auth!(req, conn);
    check!(home.require_author());
    let (name, mac) = match body.checked() {
        Ok(v) => v,
        Err(r) => return r,
    };
    let member = match person_member(conn, &home, &body) {
        Ok(m) => m,
        Err(r) => return r,
    };
    if let Err(r) = may_edit_person(conn, &home, None, Some(member.as_deref())) {
        return r;
    }
    match db::create_person(conn, &home.home_id, &name, &mac) {
        Ok(mut p) => {
            if member.is_some() {
                if let Err(e) = db::set_person_member(conn, &p.id, &home.home_id, member.as_deref()) {
                    return internal(e);
                }
                p.member_user_id = member;
            }
            HttpResponse::Created().json(PersonOut::from(&p))
        }
        Err(e) if is_unique_violation(&e) => bad("that phone is already registered"),
        Err(e) => internal(e),
    }
}

pub async fn update_person_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<PersonBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = auth!(req, conn);
    check!(home.require_author());
    let (name, mac) = match body.checked() {
        Ok(v) => v,
        Err(r) => return r,
    };
    let member = match person_member(conn, &home, &body) {
        Ok(m) => m,
        Err(r) => return r,
    };
    let id = path.into_inner();
    if let Err(r) = may_edit_person(conn, &home, Some(&id), Some(member.as_deref())) {
        return r;
    }
    match db::update_person(conn, &id, &home.home_id, &name, &mac) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => match db::set_person_member(conn, &id, &home.home_id, member.as_deref()) {
            Ok(_) => HttpResponse::NoContent().finish(),
            Err(e) => internal(e),
        },
        Err(e) if is_unique_violation(&e) => bad("that phone is already registered"),
        Err(e) => internal(e),
    }
}

pub async fn delete_person_api(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = auth!(req, conn);
    check!(home.require_author());
    let id = path.into_inner();
    if let Err(r) = may_edit_person(conn, &home, Some(&id), None) {
        return r;
    }
    match db::delete_person(conn, &id, &home.home_id) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => HttpResponse::NoContent().finish(),
        Err(e) => internal(e),
    }
}

/// Addresses the scanners saw in the last 30 minutes — the "pick your phone"
/// list. `private` flags randomised addresses, which is what a phone uses.
pub async fn list_neighbors_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = auth!(req, conn);
    let since = (Utc::now() - Duration::minutes(30)).naive_utc();
    match db::recent_neighbors(conn, &home.home_id, since) {
        Ok(rows) => HttpResponse::Ok().json(
            rows.iter()
                .map(|n| {
                    json!({
                        "mac": n.mac,
                        "ip": n.ip,
                        "private": is_private_mac(&n.mac),
                        "first_seen_at": n.first_seen_at.and_utc(),
                        "last_seen_at": n.last_seen_at.and_utc(),
                    })
                })
                .collect::<Vec<_>>(),
        ),
        Err(e) => internal(e),
    }
}

// ── "This phone" ──────────────────────────────────────────────────────────────
//
// The app can read its own IP on the home Wi-Fi but not its MAC (phones hide
// it, and use a private one per network anyway). The watchers report which
// MAC answered at which IP, so the IP is enough to find the phone's address.

/// How recent a sighting must be to tie an IP to a MAC: a few sweeps.
fn ip_window() -> Duration {
    Duration::minutes(3)
}

/// Whether `n` is plausibly `me`'s phone after it switched addresses: a
/// private (randomised) MAC nobody else registered, the old address gone
/// quiet, and the new one first seen only after the phone was last seen (or,
/// if it never was, after it was registered). A TV or laptop that has sat on
/// the network all along fails the last test.
fn looks_like_rotation(me: &super::models::Person, n: &super::models::Neighbor, people: &[super::models::Person], now: chrono::NaiveDateTime) -> bool {
    if !is_private_mac(&n.mac) || people.iter().any(|p| p.mac == n.mac) {
        return false;
    }
    let slack = Duration::minutes(1);
    match me.last_seen_at {
        Some(seen) => seen < now - ip_window() && n.first_seen_at > seen - slack,
        None => n.first_seen_at > me.created_at - slack,
    }
}

#[derive(Deserialize)]
pub struct IpBody {
    pub ip: String,
}

/// A private IPv4 address, as a phone has on a home network.
fn lan_ip(raw: &str) -> Option<String> {
    let ip: std::net::Ipv4Addr = raw.trim().parse().ok()?;
    ip.is_private().then(|| ip.to_string())
}

async fn sweep_for(pool: &DbPool, mqtt: &AsyncClient, user_id: &str) {
    let scanners = {
        let Ok(mut conn) = pool.get() else { return };
        db::get_settings(&mut conn, user_id)
            .ok()
            .flatten()
            .map(|s| parse_ids(&s.scanner_device_ids))
            .unwrap_or_default()
    };
    request_sweep(mqtt, user_id, &scanners).await;
}

/// Which address is at this IP right now. Also asks the watchers for a fresh
/// sweep, so a client polling this finds a phone that just joined in seconds.
pub async fn locate_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    body: web::Json<IpBody>,
) -> HttpResponse {
    let Some(ip) = lan_ip(&body.ip) else { return bad("not a home-network IPv4 address") };
    let (user_id, found) = {
        let conn = &mut db_conn!(pool);
        let home = auth!(req, conn);
        match db::neighbor_at_ip(conn, &home.home_id, &ip, (Utc::now() - ip_window()).naive_utc()) {
            Ok(n) => (home.home_id, n),
            Err(e) => return internal(e),
        }
    };
    if found.is_none() {
        sweep_for(&pool, &mqtt, &user_id).await;
    }
    HttpResponse::Ok().json(json!({
        "mac": found.as_ref().map(|n| n.mac.clone()),
        "private": found.as_ref().is_some_and(|n| is_private_mac(&n.mac)),
        "seen_at": found.as_ref().map(|n| n.last_seen_at.and_utc()),
    }))
}

/// The app on a registered phone, opened at home: if the phone now answers
/// from a different address (its private MAC was rotated), follow it.
pub async fn this_phone_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<IpBody>,
) -> HttpResponse {
    let Some(ip) = lan_ip(&body.ip) else { return bad("not a home-network IPv4 address") };
    let person_id = path.into_inner();
    let (user_id, out) = {
        let conn = &mut db_conn!(pool);
        let home = auth!(req, conn);
        let people = match db::list_people(conn, &home.home_id) {
            Ok(p) => p,
            Err(e) => return internal(e),
        };
        let Some(me) = people.iter().find(|p| p.id == person_id) else {
            return HttpResponse::NotFound().finish();
        };
        // It can move the person's phone: only for the owner and admins, or
        // that person themselves.
        if !home.role.can_manage() && me.member_user_id.as_deref() != Some(home.user.id.as_str()) {
            return crate::homes::forbidden("You can only update your own phone.");
        }
        let found = match db::neighbor_at_ip(conn, &home.home_id, &ip, (Utc::now() - ip_window()).naive_utc()) {
            Ok(n) => n,
            Err(e) => return internal(e),
        };
        let now = Utc::now().naive_utc();
        let out = match found {
            None => json!({ "mac": me.mac, "changed": false, "found": false }),
            Some(n) if n.mac == me.mac => json!({ "mac": me.mac, "changed": false, "found": true }),
            // Only follow what looks like this phone's new address, not
            // whatever answers at that IP: the app may be on another Wi-Fi
            // that happens to hand out the same private range, or the lease
            // may have moved to another device.
            Some(n) if !looks_like_rotation(me, &n, &people, now) => {
                json!({ "mac": me.mac, "changed": false, "found": true })
            }
            Some(n) => match db::update_person(conn, &me.id, &home.home_id, &me.name, &n.mac) {
                Ok(_) => {
                    log::info!("[presence] {} now answers as {} (was {})", me.name, n.mac, me.mac);
                    json!({ "mac": n.mac, "changed": true, "found": true })
                }
                Err(e) => return internal(e),
            },
        };
        (home.home_id, out)
    };
    if out["found"] == json!(false) {
        sweep_for(&pool, &mqtt, &user_id).await;
    }
    HttpResponse::Ok().json(out)
}
