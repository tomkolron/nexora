use actix_web::{HttpRequest, HttpResponse, web};
use chrono::Utc;
use rumqttc::{AsyncClient, QoS};
use serde_json::json;

use crate::db::{DbPool, db_conn};
use crate::templates::db::get_managed_device;
use crate::homes::require_home;

/// GET /home-health — every device with its vitals, and the open issues, most
/// severe first. Evaluates on the spot so a fix shows up immediately rather
/// than at the monitor's next pass.
pub async fn health_overview_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    match super::evaluate(conn, &home.home_id, Utc::now().naive_utc()) {
        Ok(mut o) => {
            if !home.unrestricted() {
                hide_restricted(&home, &mut o);
            }
            HttpResponse::Ok().json(o)
        }
        Err(e) => {
            log::error!("[health] overview for user={}: {e}", home.home_id);
            HttpResponse::InternalServerError().finish()
        }
    }
}

/// Leaves out the devices a member can't see, and their issues.
fn hide_restricted(home: &crate::homes::HomeCtx, o: &mut super::models::HealthOverview) {
    use super::rules::{Severity, SubjectKind};
    o.devices.retain(|d| match d.kind {
        "esp32" => home.device_level(&d.id, d.room_id.as_deref()).visible(),
        _ => home.integration_device_level(&d.id, d.room_id.as_deref()).visible(),
    });
    let visible: std::collections::HashSet<&str> = o.devices.iter().map(|d| d.id.as_str()).collect();
    o.issues.retain(|i| i.subject_kind == SubjectKind::Integration || visible.contains(i.subject_id.as_str()));
    o.summary = Default::default();
    for i in &o.issues {
        match i.severity {
            Severity::Critical => o.summary.critical += 1,
            Severity::Warning => o.summary.warning += 1,
            Severity::Info => o.summary.info += 1,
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
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    match super::db::dismiss_issue(conn, &home.home_id, &path.into_inner(), Utc::now().naive_utc()) {
        Ok(true) => HttpResponse::NoContent().finish(),
        Ok(false) => HttpResponse::NotFound().json(json!({"error": "issue not found"})),
        Err(e) => {
            log::error!("[health] dismiss for user={}: {e}", home.home_id);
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
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    if get_managed_device(conn, &device_id, &home.home_id)
        .ok()
        .flatten()
        .is_none()
    {
        return HttpResponse::NotFound().json(json!({"error": "device not found"}));
    }
    send_to_device(mqtt.get_ref(), &home.home_id, &device_id, "restart").await
}

/// Sends a one-off request (`restart`, `debug`, …) to a device and answers
/// for the API. Also the monitoring panel's.
pub async fn send_to_device(mqtt: &AsyncClient, home_id: &str, device_id: &str, suffix: &str) -> HttpResponse {
    let topic = format!("home/{home_id}/devices/{device_id}/{suffix}");
    match mqtt.publish(topic, QoS::AtLeastOnce, false, "1").await {
        Ok(()) => HttpResponse::Ok().json(json!({"ok": true})),
        Err(e) => {
            log::error!("[health] {suffix} publish for device={device_id}: {e}");
            HttpResponse::ServiceUnavailable()
                .json(json!({"error": "could not reach the device broker"}))
        }
    }
}
