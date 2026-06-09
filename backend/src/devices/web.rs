use actix_web::{web, HttpRequest, HttpResponse};
use rumqttc::{AsyncClient, QoS};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;

use crate::db::DbPool;
use crate::users::{db::get_user_by_id_and_mqtt_secret, require_auth};
use super::db::get_device_states;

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

pub async fn mqtt_auth_api(
    pool: web::Data<DbPool>,
    body: web::Json<MqttAuthRequest>,
) -> HttpResponse {
    // Allow the internal backend MQTT user (env-based, not in DB)
    let internal_user = std::env::var("MQTT_USER").unwrap_or_default();
    let internal_pass = std::env::var("MQTT_PASSWORD").unwrap_or_default();
    if !internal_user.is_empty()
        && body.username == internal_user
        && body.password == internal_pass
    {
        return HttpResponse::Ok().finish();
    }

    let conn = &mut pool.get().expect("Failed to get DB connection");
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

// ── Device state ─────────────────────────────────────────────────────────────

pub async fn get_device_states_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
) -> HttpResponse {
    let conn = &mut pool.get().expect("Failed to get DB connection");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    match get_device_states(conn, &user.id) {
        Ok(states) => {
            let map: HashMap<String, String> =
                states.into_iter().map(|s| (s.device_id, s.state)).collect();
            HttpResponse::Ok().json(map)
        }
        Err(e) => {
            log::error!("Failed to get device states: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "failed to get states"}))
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
    let conn = &mut pool.get().expect("Failed to get DB connection");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };

    if body.state != "ON" && body.state != "OFF" {
        return HttpResponse::BadRequest().json(json!({"error": "state must be ON or OFF"}));
    }

    let topic = format!("home/{}/devices/test/led/cmd", user.id);
    match mqtt.publish(&topic, QoS::AtLeastOnce, false, body.state.as_bytes()).await {
        Ok(_) => HttpResponse::Ok().json(json!({"success": true, "state": body.state})),
        Err(e) => {
            log::error!("MQTT publish failed: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "failed to publish"}))
        }
    }
}
