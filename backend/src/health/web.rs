use actix_web::{HttpRequest, HttpResponse, web};
use chrono::Utc;
use rumqttc::{AsyncClient, QoS};
use serde_json::json;

use crate::db::{DbPool, db_conn};
use crate::templates::db::get_managed_device;
use crate::users::require_auth;

/// GET /home-health — every device with its vitals, and the open issues, most
/// severe first. Evaluates on the spot so a fix shows up immediately rather
/// than at the monitor's next pass.
pub async fn health_overview_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    match super::evaluate(conn, &user.id, Utc::now().naive_utc()) {
        Ok(o) => HttpResponse::Ok().json(o),
        Err(e) => {
            log::error!("[health] overview for user={}: {e}", user.id);
            HttpResponse::InternalServerError().finish()
        }
    }
}

/// POST /home-health/issues/{id}/dismiss — hides an open issue until the
/// problem clears. If it comes back later, that is a new issue and shows again.
pub async fn dismiss_issue_api(
    pool: web::Data<DbPool>,
    path: web::Path<String>,
    req: HttpRequest,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    match super::db::dismiss_issue(conn, &user.id, &path.into_inner(), Utc::now().naive_utc()) {
        Ok(true) => HttpResponse::NoContent().finish(),
        Ok(false) => HttpResponse::NotFound().json(json!({"error": "issue not found"})),
        Err(e) => {
            log::error!("[health] dismiss for user={}: {e}", user.id);
            HttpResponse::InternalServerError().finish()
        }
    }
}

/// POST /devices/{id}/restart — asks the device to reboot. Firmware that sends
/// the health heartbeat handles it; older firmware ignores it.
pub async fn restart_device_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    path: web::Path<String>,
    req: HttpRequest,
) -> HttpResponse {
    let device_id = path.into_inner();
    let conn = &mut db_conn!(pool);
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    if get_managed_device(conn, &device_id, &user.id)
        .ok()
        .flatten()
        .is_none()
    {
        return HttpResponse::NotFound().json(json!({"error": "device not found"}));
    }
    let topic = format!("home/{}/devices/{}/restart", user.id, device_id);
    match mqtt.publish(topic, QoS::AtLeastOnce, false, "1").await {
        Ok(()) => HttpResponse::Ok().json(json!({"ok": true})),
        Err(e) => {
            log::error!("[health] restart publish for device={device_id}: {e}");
            HttpResponse::ServiceUnavailable()
                .json(json!({"error": "could not reach the device broker"}))
        }
    }
}
