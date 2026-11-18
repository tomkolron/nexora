use actix_web::{HttpRequest, HttpResponse, web};
use serde::Deserialize;

use super::db::get_sensor_readings;
use crate::db::{DbPool, db_conn};
use crate::homes::require_home;
use crate::users::db::get_user_by_id_and_mqtt_secret;

// ── MQTT auth endpoints (called by mosquitto-go-auth plugin) ──────────────────

#[derive(Deserialize)]
pub struct MqttAuthRequest {
    pub username: String,
    pub password: String,
    pub clientid: Option<String>,
}

#[derive(Deserialize)]
pub struct MqttAclRequest {
    pub username: String,
    pub topic: String,
    #[allow(dead_code)]
    pub acc: Option<i32>, // 1=read, 2=write, 3=readwrite
    pub clientid: Option<String>,
}

/// Compares secrets without an early exit, so response timing doesn't reveal
/// how many leading bytes of a guess were right.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub async fn mqtt_auth_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<rumqttc::AsyncClient>,
    body: web::Json<MqttAuthRequest>,
) -> HttpResponse {
    // Allow the internal backend MQTT user (env-based, not in DB). Both halves
    // must be configured: an unset MQTT_PASSWORD must not mean "empty password
    // logs in as the superuser".
    let internal_user = std::env::var("MQTT_USER").unwrap_or_default();
    let internal_pass = std::env::var("MQTT_PASSWORD").unwrap_or_default();
    if !internal_user.is_empty()
        && !internal_pass.is_empty()
        && body.username == internal_user
        && constant_time_eq(body.password.as_bytes(), internal_pass.as_bytes())
    {
        return HttpResponse::Ok().finish();
    }

    let conn = &mut db_conn!(pool);
    use crate::devices::login;
    let clientid = body.clientid.as_deref();
    // A device's own login: "<home id>.<device id>" (devices/login.rs).
    if login::parse_username(&body.username).is_some() {
        return match login::check(conn, &body.username, &body.password, clientid) {
            Ok(true) => {
                if let Err(e) = login::confirm(conn, mqtt.get_ref(), &body.username) {
                    log::error!("[mqtt] confirming {}: {e}", body.username);
                }
                HttpResponse::Ok().finish()
            }
            // A removed device, coming for its wipe (its ACL allows nothing else).
            _ => match login::check_retired(conn, &body.username, &body.password, clientid) {
                Ok(true) => HttpResponse::Ok().finish(),
                _ => HttpResponse::Unauthorized().finish(),
            },
        };
    }
    // A device fetching new secrets with an older one.
    if login::parse_rekey(&body.username).is_some() {
        return match login::check_rekey(conn, &body.username, &body.password, clientid) {
            Ok(true) => HttpResponse::Ok().finish(),
            _ => HttpResponse::Unauthorized().finish(),
        };
    }
    match get_user_by_id_and_mqtt_secret(conn, &body.username, &body.password) {
        // A home handed over when its owner deleted their account: the old
        // owner's apps knew this login too, so only the home's own (older)
        // devices may still use it.
        Ok(Some(u)) if u.deleted_at.is_some() && !is_home_device(conn, &u.id, clientid) => {
            HttpResponse::Unauthorized().finish()
        }
        Ok(Some(_)) => {
            // A device still logging in as the owner: move it to its own login.
            if let Some(device_id) = clientid {
                crate::devices::migrate::seen(&pool, &mqtt, &body.username, device_id);
            }
            HttpResponse::Ok().finish()
        }
        _ => HttpResponse::Unauthorized().finish(),
    }
}

fn is_home_device(
    conn: &mut diesel::SqliteConnection,
    home_id: &str,
    clientid: Option<&str>,
) -> bool {
    use crate::schema::managed_devices;
    use diesel::prelude::*;
    let Some(device_id) = clientid else {
        return false;
    };
    diesel::select(diesel::dsl::exists(
        managed_devices::table
            .filter(managed_devices::id.eq(device_id))
            .filter(managed_devices::user_id.eq(home_id)),
    ))
    .get_result(conn)
    .unwrap_or(false)
}

#[derive(Deserialize)]
pub struct MqttSuperuserRequest {
    pub username: String,
    #[allow(dead_code)]
    pub clientid: Option<String>,
}

// Returns 200 only for the internal backend user so it can publish to any topic.
pub async fn mqtt_superuser_api(body: web::Json<MqttSuperuserRequest>) -> HttpResponse {
    let internal_user = std::env::var("MQTT_USER").unwrap_or_default();
    if !internal_user.is_empty() && body.username == internal_user {
        HttpResponse::Ok().finish()
    } else {
        HttpResponse::Unauthorized().finish()
    }
}

pub async fn mqtt_acl_api(pool: web::Data<DbPool>, body: web::Json<MqttAclRequest>) -> HttpResponse {
    use crate::devices::login;
    // A device's own login: its own topics and nothing else.
    if login::is_device(&body.username) {
        let conn = &mut db_conn!(pool);
        match login::is_retired(conn, &body.username) {
            Ok(true) => {
                return if login::retired_acl(&body.username, body.clientid.as_deref(), &body.topic, body.acc.unwrap_or(1)) {
                    HttpResponse::Ok().finish()
                } else {
                    HttpResponse::Unauthorized().finish()
                };
            }
            Ok(false) => {}
            Err(e) => {
                log::error!("[mqtt] acl: retired login of {}: {e}", body.username);
                return HttpResponse::Unauthorized().finish();
            }
        }
        let pending = match login::pending(conn, &body.username) {
            Ok(p) => p,
            Err(e) => {
                log::error!("[mqtt] acl: pending login of {}: {e}", body.username);
                return HttpResponse::Unauthorized().finish();
            }
        };
        let acc = body.acc.unwrap_or(1);
        if login::acl(&body.username, body.clientid.as_deref(), &body.topic, acc, pending) {
            return HttpResponse::Ok().finish();
        }
        // A wall panel: also the rest of its home's devices (panel::acl).
        if let Some((home, device)) = login::parse_username(&body.username) {
            if !pending && body.clientid.as_deref() == Some(device) && crate::panel::acl(home, &body.topic, acc) {
                match crate::panel::is_panel(conn, home, device) {
                    Ok(true) => return HttpResponse::Ok().finish(),
                    Ok(false) => {}
                    Err(e) => log::error!("[mqtt] acl: panel check of {}: {e}", body.username),
                }
            }
        }
        return HttpResponse::Unauthorized().finish();
    }
    // Devices' key exchange and settings are between each device and the
    // server alone.
    if login::is_server_only_topic(&body.topic) {
        // Except a device still on the owner's login, doing its own.
        return if login::owner_device_acl(&body.username, body.clientid.as_deref(), &body.topic, body.acc.unwrap_or(1)) {
            HttpResponse::Ok().finish()
        } else {
            HttpResponse::Unauthorized().finish()
        };
    }
    // A user's own home (and older devices, which log in as the owner).
    let own_prefix = format!("home/{}/", body.username);
    if body.topic.starts_with(&own_prefix) {
        return HttpResponse::Ok().finish();
    }
    // Members of a shared home: its topics, within their limits.
    let conn = &mut db_conn!(pool);
    match member_acl(conn, &body.username, &body.topic, body.acc.unwrap_or(1)) {
        Ok(true) => HttpResponse::Ok().finish(),
        Ok(false) => HttpResponse::Unauthorized().finish(),
        Err(e) => {
            log::error!("[mqtt] acl check failed: {e}");
            HttpResponse::Unauthorized().finish()
        }
    }
}

/// What a member of someone else's home may do on `topic` (`acc`: 1 read,
/// 2 write, 3 read+write, 4 subscribe).
///
/// Anyone in the home may subscribe anywhere in it: the broker checks read
/// access again for every message it delivers, so a hidden device's topics
/// never reach them. Everyone, admins included, may only publish commands
/// (`…_cmd`) to devices they control, liveness pings to devices they can
/// see, and the app's own connection probe; the rest (updates, restarts,
/// wipes, device states) only the server and the devices publish. Admins are
/// never limited and also follow builds.
pub fn member_acl(
    conn: &mut diesel::SqliteConnection,
    username: &str,
    topic: &str,
    acc: i32,
) -> diesel::QueryResult<bool> {
    use crate::homes::{Access, Level, Role};
    let Some(m) = crate::homes::db::membership(conn, username)? else {
        return Ok(false);
    };
    let Some(rest) = topic.strip_prefix(&format!("home/{}/", m.home_id)) else {
        return Ok(false);
    };
    if acc == 4 {
        return Ok(true);
    }
    let role = Role::from_membership(&m.role);
    let access = if role.can_manage() {
        Access::default()
    } else {
        Access::from_rules(crate::homes::db::access_rules(conn, username)?)
    };
    let device = rest.strip_prefix("devices/").and_then(|r| r.split_once('/'));
    let mut level_of = |device_id: &str| -> diesel::QueryResult<Level> {
        if access.is_empty() {
            return Ok(Level::Control);
        }
        let room = crate::templates::db::get_managed_device(conn, device_id, &m.home_id)?
            .and_then(|d| d.template_id);
        Ok(access.device(device_id, room.as_deref()))
    };
    let write = acc == 2 || acc == 3;
    if !write {
        // Update manifests carry a download link to an image with the home's
        // device login in it: the owner's only. Build topics carry compile
        // output: the owner's and admins'.
        if rest.starts_with("builds/") {
            return Ok(role.can_manage());
        }
        return match device {
            Some((_, sub)) if sub == "ota/cmd" || sub.starts_with("ota/cmd/") => Ok(false),
            Some((id, _)) => Ok(level_of(id)?.visible()),
            None => Ok(true),
        };
    }
    if rest == "app/probe" {
        return Ok(true);
    }
    let Some((id, sub)) = device else {
        return Ok(false);
    };
    if sub == "ping" {
        Ok(level_of(id)?.visible())
    } else if sub.ends_with("_cmd") {
        Ok(level_of(id)? == Level::Control)
    } else {
        Ok(false)
    }
}

// ── Sensor readings (time-series) ─────────────────────────────────────────────

#[derive(Deserialize)]
pub struct ReadingsQuery {
    pub topic: String,
    pub since: Option<String>,
    pub limit: Option<i64>,
}

pub async fn get_readings_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
    query: web::Query<ReadingsQuery>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let device_id = path.into_inner();
    // Readings of a device this member can't see are hidden like the device.
    if !home.unrestricted() {
        let room = crate::templates::db::get_managed_device(conn, &device_id, &home.home_id)
            .ok()
            .flatten()
            .and_then(|d| d.template_id);
        if !home.device_level(&device_id, room.as_deref()).visible() {
            return HttpResponse::NotFound().finish();
        }
    }
    let since = query.since.as_deref().and_then(|s| {
        chrono::DateTime::parse_from_rfc3339(s)
            .ok()
            .map(|dt| dt.naive_utc())
    });
    let limit = query.limit.unwrap_or(5000).min(5000);
    match get_sensor_readings(conn, &home.home_id, &device_id, &query.topic, since, limit) {
        Ok(rows) => HttpResponse::Ok().json(rows),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

