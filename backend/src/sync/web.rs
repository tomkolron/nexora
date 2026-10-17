use actix_web::{HttpRequest, HttpResponse, web};
use chrono::Utc;
use rumqttc::AsyncClient;
use serde::{Deserialize, Serialize};

use super::db::{self, PushCommand, PushComponent, PushDelete, PushDevice, PushPayload, PushTemplate};
use super::notify::publish_sync_available;
use crate::db::DbPool;
use crate::users::require_auth;

// ── GET /sync/snapshot ────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct SnapshotResponse<'a> {
    pub server_time: String,
    pub templates: &'a Vec<crate::templates::models::Template>,
    pub components: &'a Vec<crate::templates::models::TemplateComponent>,
    pub devices: &'a Vec<crate::templates::models::ManagedDevice>,
    pub commands: &'a Vec<crate::commands::models::Command>,
    pub device_states: &'a Vec<crate::devices::models::DeviceState>,
}

pub async fn snapshot_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let read_started = Utc::now().naive_utc();
    match db::snapshot(conn, &user.id) {
        Ok(snap) => {
            let server_time = db::cursor_for(read_started).and_utc().to_rfc3339();
            HttpResponse::Ok().json(SnapshotResponse {
                server_time: server_time.clone(),
                templates: &snap.templates,
                components: &snap.components,
                devices: &snap.devices,
                commands: &snap.commands,
                device_states: &snap.device_states,
            })
        }
        Err(e) => {
            log::error!("sync snapshot: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── GET /sync/changes?since=<rfc3339> ────────────────────────────────────────

#[derive(Deserialize)]
pub struct ChangesQuery {
    pub since: String,
}

pub async fn changes_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    query: web::Query<ChangesQuery>,
) -> HttpResponse {
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let since = match chrono::DateTime::parse_from_rfc3339(&query.since) {
        Ok(dt) => dt.naive_utc(),
        Err(_) => {
            return HttpResponse::BadRequest()
                .json(serde_json::json!({"error": "since must be an RFC3339 timestamp"}))
        }
    };
    let read_started = Utc::now().naive_utc();
    match db::changes_since(conn, &user.id, since) {
        Ok(changes) => HttpResponse::Ok().json(serde_json::json!({
            "server_time": db::cursor_for(read_started).and_utc().to_rfc3339(),
            "templates": changes.templates,
            "components": changes.components,
            "devices": changes.devices,
            "commands": changes.commands,
            "device_states": changes.device_states,
            "tombstones": changes.tombstones,
        })),
        Err(e) => {
            log::error!("sync changes: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── POST /sync/push ───────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct PushRequest {
    #[serde(default)]
    pub templates: Vec<PushTemplate>,
    #[serde(default)]
    pub components: Vec<PushComponent>,
    #[serde(default)]
    pub devices: Vec<PushDevice>,
    #[serde(default)]
    pub commands: Vec<PushCommand>,
    #[serde(default)]
    pub deletes: Vec<PushDelete>,
}

pub async fn push_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    body: web::Json<PushRequest>,
) -> HttpResponse {
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let now = Utc::now().naive_utc();
    let payload = PushPayload {
        templates: body.0.templates,
        components: body.0.components,
        devices: body.0.devices,
        commands: body.0.commands,
        deletes: body.0.deletes,
    };
    match db::push(conn, &user.id, payload, now) {
        Ok(()) => {
            publish_sync_available(mqtt.get_ref(), &user.id).await;
            HttpResponse::Ok().json(serde_json::json!({
                "server_time": Utc::now().to_rfc3339(),
            }))
        }
        Err(e) => {
            log::error!("sync push: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}
