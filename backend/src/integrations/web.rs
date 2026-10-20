use actix_web::{HttpRequest, HttpResponse, web};
use uuid::Uuid;

use super::db::{
    assign_device_room, create_integration, delete_integration, get_integration,
    list_all_integration_devices_for_user, list_integration_devices,
    list_integration_devices_for_room, list_integrations, reorder_integration_devices_for_user,
    set_device_state,
};
use super::models::{
    AssignRoomBody, CreateIntegrationBody, IntegrationSummary, ReorderDevicesBody, SendCommandBody,
};
use super::sidecar;
use crate::db::{DbPool, db_conn};
use crate::users::require_auth;

// ── List available plugins (from sidecar) ────────────────────────────────────

pub async fn list_plugins_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    if let Err(r) = require_auth(&req, conn) {
        return r;
    }
    match sidecar::list_plugins().await {
        Ok(plugins) => HttpResponse::Ok().json(plugins),
        Err(e) => {
            log::warn!("[integrations] sidecar unavailable: {e}");
            HttpResponse::ServiceUnavailable().json(serde_json::json!({"error": e}))
        }
    }
}

// ── List integrations ─────────────────────────────────────────────────────────

pub async fn list_integrations_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    match list_integrations(conn, &user.id) {
        Ok(rows) => HttpResponse::Ok().json(
            rows.into_iter()
                .map(IntegrationSummary::from)
                .collect::<Vec<_>>(),
        ),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Create integration ────────────────────────────────────────────────────────

pub async fn create_integration_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    body: web::Json<CreateIntegrationBody>,
) -> HttpResponse {
    let mut conn = db_conn!(pool);
    let user = match require_auth(&req, &mut conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    // Don't hold a pooled connection across the sidecar calls below.
    drop(conn);

    let name = body.name.trim();
    if name.is_empty() {
        return HttpResponse::BadRequest().json(serde_json::json!({"error": "Name is required"}));
    }

    let mut config = body.config.clone();
    // Always strip any caller-supplied bridge_user_id to prevent impersonation,
    // then inject the authenticated user's own ID when a bridge device is configured.
    if let Some(obj) = config.as_object_mut() {
        obj.remove("bridge_user_id");
    }
    if config
        .get("bridge_device_id")
        .and_then(|v| v.as_str())
        .map(|s| !s.is_empty())
        .unwrap_or(false)
    {
        config["bridge_user_id"] = serde_json::Value::String(user.id.clone());
    }

    // Validate credentials via sidecar before saving
    if let Err(e) = sidecar::validate(&body.kind, &config).await {
        return HttpResponse::BadRequest().json(serde_json::json!({"error": e}));
    }

    let id = Uuid::new_v4().to_string();
    {
        let mut conn = db_conn!(pool);
        if let Err(e) = create_integration(
            &mut conn,
            &id,
            &user.id,
            &body.kind,
            name,
            &config.to_string(),
        ) {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
    }

    // Discover devices right away so the user sees them (and a real status)
    // without waiting up to a poll interval. A failure here is recorded on the
    // integration and shown in the UI; the integration itself is still saved.
    let (status, error, device_count) =
        match super::sync_integration(&pool, &id, &body.kind, &config).await {
            Ok(n) => ("connected", None, n),
            Err(e) => ("error", Some(e), 0),
        };
    HttpResponse::Ok().json(serde_json::json!({
        "id": id,
        "status": status,
        "error": error,
        "device_count": device_count,
    }))
}

// ── Delete integration ────────────────────────────────────────────────────────

pub async fn delete_integration_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let id = path.into_inner();
    match delete_integration(conn, &id, &user.id) {
        Ok(_) => HttpResponse::Ok().finish(),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── List devices for an integration ──────────────────────────────────────────

pub async fn list_integration_devices_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let integration_id = path.into_inner();

    match get_integration(conn, &integration_id, &user.id) {
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
        Ok(Some(_)) => {}
    }

    match list_integration_devices(conn, &integration_id) {
        Ok(rows) => HttpResponse::Ok().json(rows),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Force-sync a single integration ──────────────────────────────────────────

pub async fn sync_integration_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let integration_id = path.into_inner();
    let integration = {
        let mut conn = db_conn!(pool);
        let user = match require_auth(&req, &mut conn) {
            Ok(u) => u,
            Err(r) => return r,
        };
        match get_integration(&mut conn, &integration_id, &user.id) {
            Ok(None) => return HttpResponse::NotFound().finish(),
            Err(e) => {
                log::error!("{e}");
                return HttpResponse::InternalServerError().finish();
            }
            Ok(Some(i)) => i,
        }
    };

    let cfg: serde_json::Value = serde_json::from_str(&integration.config).unwrap_or_default();

    if let Err(e) =
        super::sync_integration(&pool, &integration_id, &integration.kind, &cfg).await
    {
        return HttpResponse::BadRequest().json(serde_json::json!({"error": e}));
    }

    let mut conn = db_conn!(pool);
    match list_integration_devices(&mut conn, &integration_id) {
        Ok(rows) => HttpResponse::Ok().json(rows),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Assign integration device to a room ──────────────────────────────────────

pub async fn assign_device_room_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<(String, String)>,
    body: web::Json<AssignRoomBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let (integration_id, external_id) = path.into_inner();

    match get_integration(conn, &integration_id, &user.id) {
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
        Ok(Some(_)) => {}
    }

    // Verify the target room belongs to the authenticated user before assigning.
    if let Some(ref rid) = body.room_id {
        use crate::schema::templates;
        use diesel::prelude::*;
        let owned: bool = templates::table
            .filter(templates::id.eq(rid).and(templates::user_id.eq(&user.id)))
            .count()
            .get_result::<i64>(conn)
            .map(|c| c > 0)
            .unwrap_or(false);
        if !owned {
            return HttpResponse::NotFound().finish();
        }
    }

    match assign_device_room(conn, &integration_id, &external_id, body.room_id.as_deref()) {
        Ok(_) => HttpResponse::Ok().finish(),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── All integration devices for a user (for the Devices page) ────────────────

pub async fn list_all_integration_devices_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    match list_all_integration_devices_for_user(conn, &user.id) {
        Ok(rows) => HttpResponse::Ok().json(rows),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Reorder integration devices for a room ───────────────────────────────────

pub async fn reorder_room_integration_devices_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<ReorderDevicesBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let room_id = path.into_inner();
    match reorder_integration_devices_for_user(conn, &user.id, &room_id, &body.ids) {
        Ok(_) => HttpResponse::NoContent().finish(),
        Err(diesel::result::Error::NotFound) => HttpResponse::Forbidden().finish(),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Integration devices for a specific room ───────────────────────────────────

pub async fn list_room_integration_devices_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let room_id = path.into_inner();
    // Verify room belongs to user (templates table)
    use crate::schema::templates;
    use diesel::prelude::*;
    let exists: bool = templates::table
        .filter(
            templates::id
                .eq(&room_id)
                .and(templates::user_id.eq(&user.id)),
        )
        .count()
        .get_result::<i64>(conn)
        .map(|c| c > 0)
        .unwrap_or(false);
    if !exists {
        return HttpResponse::NotFound().finish();
    }
    match list_integration_devices_for_room(conn, &room_id) {
        Ok(rows) => HttpResponse::Ok().json(rows),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Send command to a device ──────────────────────────────────────────────────

pub async fn send_device_command_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<(String, String)>,
    body: web::Json<SendCommandBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let (integration_id, external_id) = path.into_inner();

    let integration = match get_integration(conn, &integration_id, &user.id) {
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
        Ok(Some(i)) => i,
    };

    let cfg: serde_json::Value = serde_json::from_str(&integration.config).unwrap_or_default();

    match sidecar::send_command(
        &integration.kind,
        &cfg,
        &external_id,
        &body.command,
        body.params
            .clone()
            .unwrap_or(serde_json::Value::Object(Default::default())),
    )
    .await
    {
        Err(e) => HttpResponse::BadRequest().json(serde_json::json!({"error": e})),
        Ok(_) => {
            match body.command.to_uppercase().as_str() {
                "ON" | "TURNON" => {
                    set_device_state(conn, &integration_id, &external_id, "ON").ok();
                }
                "OFF" | "TURNOFF" => {
                    set_device_state(conn, &integration_id, &external_id, "OFF").ok();
                }
                _ => {} // leave state unchanged; next poll will refresh it
            }
            HttpResponse::Ok().finish()
        }
    }
}
