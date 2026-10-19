use actix_web::{HttpRequest, HttpResponse, web};
use rumqttc::{AsyncClient, QoS};
use serde::Deserialize;
use serde_json::json;

use super::db::get_sensor_readings;
use crate::db::{DbPool, db_conn};
use crate::users::{db::get_user_by_id_and_mqtt_secret, require_auth};

// ── MQTT auth endpoints (called by mosquitto-go-auth plugin) ──────────────────

#[derive(Deserialize)]
pub struct MqttAuthRequest {
    pub username: String,
    pub password: String,
    #[allow(dead_code)]
    pub clientid: Option<String>,
}

#[derive(Deserialize)]
pub struct MqttAclRequest {
    pub username: String,
    pub topic: String,
    #[allow(dead_code)]
    pub acc: Option<i32>, // 1=read, 2=write, 3=readwrite
}

/// Compares secrets without an early exit, so response timing doesn't reveal
/// how many leading bytes of a guess were right.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub async fn mqtt_auth_api(
    pool: web::Data<DbPool>,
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
    match get_user_by_id_and_mqtt_secret(conn, &body.username, &body.password) {
        Ok(Some(_)) => HttpResponse::Ok().finish(),
        _ => HttpResponse::Unauthorized().finish(),
    }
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

pub async fn mqtt_acl_api(body: web::Json<MqttAclRequest>) -> HttpResponse {
    // Allow if the topic starts with home/{username}/
    let allowed_prefix = format!("home/{}/", body.username);
    if body.topic.starts_with(&allowed_prefix) {
        HttpResponse::Ok().finish()
    } else {
        HttpResponse::Unauthorized().finish()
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
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let device_id = path.into_inner();
    let since = query.since.as_deref().and_then(|s| {
        chrono::DateTime::parse_from_rfc3339(s)
            .ok()
            .map(|dt| dt.naive_utc())
    });
    let limit = query.limit.unwrap_or(5000).min(5000);
    match get_sensor_readings(conn, &user.id, &device_id, &query.topic, since, limit) {
        Ok(rows) => HttpResponse::Ok().json(rows),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Device control ────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct LedRequest {
    pub state: String, // "ON" or "OFF"
}

pub async fn control_led_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    body: web::Json<LedRequest>,
    req: HttpRequest,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };

    if body.state != "ON" && body.state != "OFF" {
        return HttpResponse::BadRequest().json(json!({"error": "state must be ON or OFF"}));
    }

    let topic = format!("home/{}/devices/test/led/cmd", user.id);
    match mqtt
        .publish(&topic, QoS::AtLeastOnce, false, body.state.as_bytes())
        .await
    {
        Ok(_) => HttpResponse::Ok().json(json!({"success": true, "state": body.state})),
        Err(e) => {
            log::error!("MQTT publish failed: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "failed to publish"}))
        }
    }
}
