use actix_web::{HttpRequest, HttpResponse, web};
use rumqttc::{AsyncClient, QoS};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;

use super::db::{
    create_component, create_managed_device, create_template, decommission_managed_device,
    delete_component, delete_managed_device, delete_template, get_component_for_user,
    get_managed_device, get_template, list_components, list_managed_devices, list_templates,
    reorder_home, update_component, update_managed_device, update_template,
};
use crate::db::{DbPool, db_conn};
use crate::devices::db::get_device_states_for_device;
use crate::sync::notify::publish_sync_available;
use crate::homes::require_home;
use crate::sync::db::record_tombstone;
use chrono::Utc;

// ── Request bodies ────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct CreateTemplateBody {
    pub name: String,
}

#[derive(Deserialize)]
pub struct ReorderTemplatesBody {
    pub ids: Vec<String>,
}

fn default_config() -> String {
    "{}".to_string()
}
fn default_grid_size() -> i32 {
    2
}

#[derive(Deserialize)]
pub struct CreateComponentBody {
    pub component_type: String,
    pub label: String,
    pub topic_suffix: String,
    pub cmd_suffix: Option<String>,
    #[serde(default = "default_config")]
    pub config: String,
    #[serde(default)]
    pub grid_x: i32,
    #[serde(default)]
    pub grid_y: i32,
    #[serde(default = "default_grid_size")]
    pub grid_w: i32,
    #[serde(default = "default_grid_size")]
    pub grid_h: i32,
}

#[derive(Deserialize)]
pub struct UpdateComponentBody {
    pub component_type: String,
    pub label: String,
    pub topic_suffix: String,
    pub cmd_suffix: Option<String>,
    #[serde(default = "default_config")]
    pub config: String,
    pub grid_x: i32,
    pub grid_y: i32,
    pub grid_w: i32,
    pub grid_h: i32,
}

#[derive(Deserialize)]
pub struct CreateDeviceBody {
    pub name: String,
    pub template_id: Option<String>,
}

#[derive(Deserialize)]
pub struct UpdateDeviceBody {
    pub name: String,
    pub template_id: Option<String>,
}

/// A device may only be placed in a room its owner owns. Returns the response
/// to send when `template_id` names a room that isn't `user_id`'s.
fn reject_foreign_room(
    conn: &mut diesel::SqliteConnection,
    template_id: Option<&str>,
    user_id: &str,
) -> Option<HttpResponse> {
    let tid = template_id?;
    match get_template(conn, tid, user_id) {
        Ok(Some(_)) => None,
        Ok(None) => Some(HttpResponse::NotFound().json(json!({"error": "room not found"}))),
        Err(e) => {
            log::error!("{e}");
            Some(HttpResponse::InternalServerError().finish())
        }
    }
}

// ── Templates ─────────────────────────────────────────────────────────────────

pub async fn list_templates_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    match list_templates(conn, &home.home_id) {
        Ok(mut ts) => {
            ts.retain(|t| home.room_level(&t.id).visible());
            HttpResponse::Ok().json(ts)
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn create_template_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    body: web::Json<CreateTemplateBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    match create_template(conn, &home.home_id, &body.name) {
        Ok(t) => {
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::Created().json(t)
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn reorder_templates_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    body: web::Json<ReorderTemplatesBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    match reorder_home(conn, &home.home_id, &body.ids) {
        Ok(()) => {
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::NoContent().finish()
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

#[derive(Deserialize)]
pub struct HiddenBody {
    pub hidden: bool,
}

/// Hide a room from the home page (or show it again). Kept on the user, not
/// the room, so it's a per-account view setting that every client reads from
/// /users/me without going through the room sync.
pub async fn set_template_hidden_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<HiddenBody>,
) -> HttpResponse {
    use crate::schema::users;
    use diesel::prelude::*;
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let id = path.into_inner();
    match super::db::get_template(conn, &id, &home.home_id) {
        Ok(Some(_)) => {}
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
    }
    let mut ids = home.user.hidden_rooms();
    ids.retain(|x| x != &id);
    if body.hidden {
        ids.push(id);
    }
    let json = serde_json::to_string(&ids).unwrap_or_else(|_| "[]".into());
    match diesel::update(users::table.find(&home.user.id)).set(users::hidden_room_ids.eq(&json)).execute(conn) {
        Ok(_) => HttpResponse::Ok().json(json!({ "hidden_room_ids": ids })),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn get_template_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let id = path.into_inner();
    match get_template(conn, &id, &home.home_id) {
        Ok(Some(t)) if home.room_level(&t.id).visible() => {
            let components = list_components(conn, &t.id).unwrap_or_default();
            let components = match home.visible_components(conn, components) {
                Ok(c) => c,
                Err(e) => {
                    log::error!("{e}");
                    return HttpResponse::InternalServerError().finish();
                }
            };
            HttpResponse::Ok().json(json!({ "template": t, "components": components }))
        }
        Ok(Some(_)) => HttpResponse::NotFound().finish(),
        Ok(None) => HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn update_template_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<CreateTemplateBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    match update_template(conn, &path.into_inner(), &home.home_id, &body.name) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => {
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::NoContent().finish()
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn delete_template_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    let template_id = path.into_inner();
    // delete_template unassigns attached devices + integration devices itself.
    match delete_template(conn, &template_id, &home.home_id) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => {
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::NoContent().finish()
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Components ────────────────────────────────────────────────────────────────

pub async fn create_component_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<CreateComponentBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    let template_id = path.into_inner();
    // Verify template belongs to user
    match get_template(conn, &template_id, &home.home_id) {
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
        Ok(Some(_)) => {}
    }
    let b = &body;
    match create_component(
        conn,
        &template_id,
        &b.component_type,
        &b.label,
        &b.topic_suffix,
        b.cmd_suffix.as_deref(),
        &b.config,
        b.grid_x,
        b.grid_y,
        b.grid_w,
        b.grid_h,
    ) {
        Ok(c) => {
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::Created().json(c)
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn update_component_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<UpdateComponentBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    let component_id = path.into_inner();
    // Verify the component belongs to a template owned by this user.
    match get_component_for_user(conn, &component_id, &home.home_id) {
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
        Ok(Some(_)) => {}
    }
    let b = &body;
    match update_component(
        conn,
        &component_id,
        &b.component_type,
        &b.label,
        &b.topic_suffix,
        b.cmd_suffix.as_deref(),
        &b.config,
        b.grid_x,
        b.grid_y,
        b.grid_w,
        b.grid_h,
    ) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => {
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::NoContent().finish()
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn delete_component_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    let component_id = path.into_inner();
    // Verify the component belongs to a template owned by this user.
    match get_component_for_user(conn, &component_id, &home.home_id) {
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
        Ok(Some(_)) => {}
    }
    match delete_component(conn, &component_id) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => {
            if let Err(e) = record_tombstone(conn, &home.home_id, "components", &component_id, Utc::now().naive_utc()) {
                log::error!("{e}");
                return HttpResponse::InternalServerError().finish();
            }
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::NoContent().finish()
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

// ── Managed devices ───────────────────────────────────────────────────────────

pub async fn list_devices_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    match list_managed_devices(conn, &home.home_id) {
        Ok(mut ds) => {
            ds.retain(|d| home.device_level(&d.id, d.template_id.as_deref()).visible());
            HttpResponse::Ok().json(ds)
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn create_device_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    body: web::Json<CreateDeviceBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    if let Some(resp) = reject_foreign_room(conn, body.template_id.as_deref(), &home.home_id) {
        return resp;
    }
    match create_managed_device(conn, &home.home_id, body.template_id.as_deref(), &body.name) {
        Ok(d) => {
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::Created().json(d)
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn get_device_api(
    pool: web::Data<DbPool>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let device_id = path.into_inner();

    let device = match get_managed_device(conn, &device_id, &home.home_id) {
        Ok(Some(d)) if home.device_level(&d.id, d.template_id.as_deref()).visible() => d,
        Ok(_) => return HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
    };

    let raw_states = get_device_states_for_device(conn, &home.home_id, &device.id).unwrap_or_default();
    let prefix = format!("{}/", device.id);
    let states: HashMap<String, String> = raw_states
        .into_iter()
        .filter_map(|s| {
            s.device_id
                .strip_prefix(&prefix)
                .map(|k| (k.to_string(), s.state))
        })
        .collect();

    match &device.template_id {
        Some(tid) => {
            let template = match get_template(conn, tid, &home.home_id) {
                Ok(Some(t)) => t,
                _ => return HttpResponse::InternalServerError().finish(),
            };
            let components = list_components(conn, &template.id).unwrap_or_default();
            let components = match home.visible_components(conn, components) {
                Ok(c) => c,
                Err(e) => {
                    log::error!("{e}");
                    return HttpResponse::InternalServerError().finish();
                }
            };
            HttpResponse::Ok().json(json!({ "device": device, "template": template, "components": components, "states": states }))
        }
        None => HttpResponse::Ok().json(
            json!({ "device": device, "template": null, "components": [], "states": states }),
        ),
    }
}

pub async fn update_device_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<UpdateDeviceBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    if let Some(resp) = reject_foreign_room(conn, body.template_id.as_deref(), &home.home_id) {
        return resp;
    }
    match update_managed_device(
        conn,
        &path.into_inner(),
        &home.home_id,
        &body.name,
        body.template_id.as_deref(),
    ) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => {
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::NoContent().finish()
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

/// Takes a device out of its home, for decommissioning or deleting it: it's
/// told to wipe its settings and go back into setup mode (a retained
/// `nvs_clear` it can fetch with its retired login whenever it next connects,
/// devices/login.rs), and a unit we sold is free to be claimed again. Call
/// before the device row changes.
pub(crate) async fn remove_device(conn: &mut diesel::SqliteConnection, mqtt: &AsyncClient, home_id: &str, device_id: &str) -> Result<(), diesel::result::Error> {
    use crate::devices::login;
    let expired = login::retire(conn, home_id, device_id)?;
    mqtt.publish(login::nvs_clear_topic(home_id, device_id), QoS::AtLeastOnce, true, b"1".to_vec()).await.ok();
    for (home, device) in expired {
        login::clear_wipe(mqtt, &home, &device).await;
    }
    // Its retained state goes too: the backend would otherwise keep replaying
    // it, for a device it no longer has, on every reconnect.
    for sub in ["fw", "status", "ota/keys", crate::ota::settings::SUFFIX, "settings/applied"] {
        mqtt.publish(format!("home/{home_id}/devices/{device_id}/{sub}"), QoS::AtLeastOnce, true, Vec::<u8>::new()).await.ok();
    }
    crate::products::db::release_device(conn, home_id, device_id)?;
    Ok(())
}

pub async fn decommission_device_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    let device_id_str = path.into_inner();
    // Fetch device first so we have the user_id for the MQTT topic.
    let device = match get_managed_device(conn, &device_id_str, &home.home_id) {
        Ok(Some(d)) => d,
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
    };
    if let Err(e) = remove_device(conn, mqtt.get_ref(), &home.home_id, &device.id).await {
        log::error!("{e}");
        return HttpResponse::InternalServerError().finish();
    }
    match decommission_managed_device(conn, &device_id_str, &home.home_id) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => {
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::NoContent().finish()
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn delete_device_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    let device_id = path.into_inner();
    match delete_device(conn, mqtt.get_ref(), &home.home_id, &device_id).await {
        Ok(true) => HttpResponse::NoContent().finish(),
        Ok(false) => HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

/// Deletes `device_id` from `home_id`, as its owner's Delete does; also the
/// accounts panel's (crate::users::admin). Same as decommissioning first: the
/// device wipes itself and a unit we sold can be claimed again (a deleted
/// device was left logged in, holding its unit, with no way back to setup
/// mode). False: no such device in that home.
pub async fn delete_device(
    conn: &mut diesel::SqliteConnection,
    mqtt: &AsyncClient,
    home_id: &str,
    device_id: &str,
) -> Result<bool, String> {
    match get_managed_device(conn, device_id, home_id) {
        Ok(Some(_)) => remove_device(conn, mqtt, home_id, device_id).await.map_err(|e| e.to_string())?,
        Ok(None) => return Ok(false),
        Err(e) => return Err(e.to_string()),
    }
    match delete_managed_device(conn, device_id, home_id) {
        Ok(0) => Ok(false),
        Ok(_) => {
            publish_sync_available(mqtt, home_id).await;
            Ok(true)
        }
        Err(e) => Err(e.to_string()),
    }
}

/// The device's own MQTT login and the home's LAN key, for setting it up over
/// Bluetooth or USB. Owner and admins (they set devices up).
pub async fn device_login_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    let device_id = path.into_inner();
    // Set up again after being decommissioned: it mustn't fetch the old wipe.
    match crate::devices::login::unretire(conn, &device_id) {
        Ok(true) => crate::devices::login::clear_wipe(mqtt.get_ref(), &home.home_id, &device_id).await,
        Ok(false) => {}
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
    }
    match crate::devices::login::for_device(conn, &home.home_id, &device_id) {
        Ok(Some(l)) => HttpResponse::Ok().json(serde_json::json!({ "user": l.user, "secret": l.secret, "lan_key": l.lan_key })),
        Ok(None) => HttpResponse::NotFound().finish(),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}
