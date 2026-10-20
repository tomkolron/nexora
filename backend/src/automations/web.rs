use actix_web::{HttpRequest, HttpResponse, web};
use chrono::{Duration, Utc};
use diesel::sqlite::SqliteConnection;
use rumqttc::AsyncClient;
use serde::Deserialize;
use serde_json::{Value, json};

use super::db::{self, AutomationFields};
use super::engine::{publish_scanner_config, reschedule_user};
use super::execute::{run_actions, target_ok};
use super::models::{Automation, AutomationInput, AutomationRow, PersonOut, Trigger};
use super::presence::{clamp_away_minutes, is_private_mac, normalize_mac};
use super::schedule::{next_fire, parse_tz};
use crate::db::{DbPool, db_conn};
use crate::users::require_auth;

macro_rules! auth {
    ($req:expr, $conn:expr) => {
        match require_auth(&$req, $conn) {
            Ok(u) => u,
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
fn prepare<'a>(
    conn: &mut SqliteConnection,
    user_id: &str,
    body: &'a AutomationInput,
) -> Result<AutomationFields<'a>, HttpResponse> {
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
            return Err(bad(
                "one of the devices can't be found or can't be switched on and off",
            ));
        }
    }
    let tz = parse_tz(&db::user_timezone(conn, user_id).map_err(internal)?);
    let next = match &body.trigger {
        // `validate` allows a one-shot up to a minute in the past (the time the
        // user picked went by while they were saving): run it on the next tick
        // instead of storing a timer that can never fire.
        Trigger::Once { at } if body.enabled => Some((*at).max(now)),
        t if body.enabled => next_fire(t, now, &tz),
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

// ── Automations ───────────────────────────────────────────────────────────────

pub async fn list_automations_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = auth!(req, conn);
    match db::list_automations(conn, &user.id) {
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
    let user = auth!(req, conn);
    let fields = match prepare(conn, &user.id, &body) {
        Ok(f) => f,
        Err(r) => return r,
    };
    match db::create_automation(conn, &user.id, fields) {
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
    let user = auth!(req, conn);
    let id = path.into_inner();
    let fields = match prepare(conn, &user.id, &body) {
        Ok(f) => f,
        Err(r) => return r,
    };
    match db::update_automation(conn, &id, &user.id, fields) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => match db::get_automation(conn, &id, &user.id) {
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
    let user = auth!(req, conn);
    let id = path.into_inner();
    let row = match db::get_automation(conn, &id, &user.id) {
        Ok(Some(r)) => r,
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => return internal(e),
    };
    let Some(a) = Automation::from_row(&row) else {
        return bad("this automation can't be read; delete and recreate it");
    };
    let next = if body.enabled {
        let tz = match db::user_timezone(conn, &user.id) {
            Ok(t) => parse_tz(&t),
            Err(e) => return internal(e),
        };
        let next = next_fire(&a.trigger, Utc::now(), &tz);
        if next.is_none() && !a.trigger.is_presence() {
            return bad("that time has already passed — edit the timer to pick a new one");
        }
        next
    } else {
        None
    };
    match db::set_enabled(
        conn,
        &id,
        &user.id,
        body.enabled,
        next.map(|t| t.naive_utc()),
    ) {
        Ok(_) => match db::get_automation(conn, &id, &user.id) {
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
        let user = auth!(req, conn);
        let row = match db::get_automation(conn, &path.into_inner(), &user.id) {
            Ok(Some(r)) => r,
            Ok(None) => return HttpResponse::NotFound().finish(),
            Err(e) => return internal(e),
        };
        let Some(a) = Automation::from_row(&row) else {
            return bad("this automation can't be read");
        };
        (user.id, a.actions)
    };
    let sent = run_actions(&pool, &mqtt, &user_id, &actions).await;
    HttpResponse::Ok().json(json!({ "sent": sent, "total": actions.len() }))
}

pub async fn delete_automation_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = auth!(req, conn);
    match db::delete_automation(conn, &path.into_inner(), &user.id) {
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
    let user = auth!(req, conn);
    match db::get_settings(conn, &user.id) {
        Ok(s) => HttpResponse::Ok().json(json!({
            "timezone": s.as_ref().and_then(|s| s.timezone.as_deref()).unwrap_or("UTC"),
            // False until a client has chosen one, so the app knows to send
            // the browser's before the user sets a clock-time timer.
            "timezone_set": s.as_ref().is_some_and(|s| s.timezone.is_some()),
            "away_after_minutes": s.as_ref().map_or(10, |s| s.away_after_minutes),
            "scanner_device_ids": s.as_ref().map(|s| parse_ids(&s.scanner_device_ids)).unwrap_or_default(),
            "last_scan_at": s.as_ref().and_then(|s| s.last_scan_at).map(|t| t.and_utc()),
        })),
        Err(e) => internal(e),
    }
}

#[derive(Deserialize)]
pub struct SettingsBody {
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
        let user = auth!(req, conn);
        let current = match db::get_settings(conn, &user.id) {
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
        let old_ids = current
            .as_ref()
            .map(|s| parse_ids(&s.scanner_device_ids))
            .unwrap_or_default();
        let new_ids = match &body.scanner_device_ids {
            None => old_ids.clone(),
            Some(ids) => {
                let mut out = Vec::new();
                for id in ids {
                    match crate::templates::db::get_managed_device(conn, id, &user.id) {
                        Ok(Some(_)) if !out.contains(id) => out.push(id.clone()),
                        Ok(Some(_)) => {}
                        Ok(None) => return bad("unknown scanner device"),
                        Err(e) => return internal(e),
                    }
                }
                out
            }
        };
        let tz_changed = current.as_ref().and_then(|s| s.timezone.clone()) != tz;
        if let Err(e) = db::upsert_settings(
            conn,
            &user.id,
            tz.as_deref(),
            away,
            &serde_json::to_string(&new_ids).unwrap_or_default(),
        ) {
            return internal(e);
        }
        if tz_changed {
            if let Err(e) = reschedule_user(conn, &user.id, Utc::now()) {
                return internal(e);
            }
        }
        let started: Vec<String> = new_ids
            .iter()
            .filter(|i| !old_ids.contains(i))
            .cloned()
            .collect();
        let stopped: Vec<String> = old_ids
            .iter()
            .filter(|i| !new_ids.contains(i))
            .cloned()
            .collect();
        (user.id, started, stopped)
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
}

impl PersonBody {
    fn checked(&self) -> Result<(String, String), HttpResponse> {
        let name = self.name.trim();
        if name.is_empty() || name.chars().count() > 40 {
            return Err(bad("name must be 1–40 characters"));
        }
        let mac = normalize_mac(&self.mac)
            .ok_or_else(|| bad("that doesn't look like a MAC address (aa:bb:cc:dd:ee:ff)"))?;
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
    let user = auth!(req, conn);
    match db::list_people(conn, &user.id) {
        Ok(people) => {
            HttpResponse::Ok().json(people.iter().map(PersonOut::from).collect::<Vec<_>>())
        }
        Err(e) => internal(e),
    }
}

pub async fn create_person_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    body: web::Json<PersonBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = auth!(req, conn);
    let (name, mac) = match body.checked() {
        Ok(v) => v,
        Err(r) => return r,
    };
    match db::create_person(conn, &user.id, &name, &mac) {
        Ok(p) => HttpResponse::Created().json(PersonOut::from(&p)),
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
    let user = auth!(req, conn);
    let (name, mac) = match body.checked() {
        Ok(v) => v,
        Err(r) => return r,
    };
    match db::update_person(conn, &path.into_inner(), &user.id, &name, &mac) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => HttpResponse::NoContent().finish(),
        Err(e) if is_unique_violation(&e) => bad("that phone is already registered"),
        Err(e) => internal(e),
    }
}

pub async fn delete_person_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = auth!(req, conn);
    match db::delete_person(conn, &path.into_inner(), &user.id) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => HttpResponse::NoContent().finish(),
        Err(e) => internal(e),
    }
}

/// Addresses the scanners saw in the last 30 minutes — the "pick your phone"
/// list. `private` flags randomised addresses, which is what a phone uses.
pub async fn list_neighbors_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = auth!(req, conn);
    let since = (Utc::now() - Duration::minutes(30)).naive_utc();
    match db::recent_neighbors(conn, &user.id, since) {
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
