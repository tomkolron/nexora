use actix_web::{HttpRequest, HttpResponse, web};
use rumqttc::AsyncClient;
use serde::Deserialize;
use serde_json::{Value, json};

use super::db::{controls_all, create_command, delete_command, list_commands, update_command};
use super::models::Command;
use crate::db::{DbPool, db_conn};
use crate::sync::notify::publish_sync_available;
use crate::homes::require_home;

const NOT_ALLOWED_DEVICE: &str = "This command switches a device you can't control. Ask the owner or an admin.";

/// The caller may switch everything the command did and will switch.
fn check_devices(
    conn: &mut diesel::SqliteConnection,
    home: &crate::homes::HomeCtx,
    existing: Option<&str>,
    new_actions: Option<&str>,
) -> Result<(), HttpResponse> {
    match controls_all(conn, home, existing, new_actions) {
        Ok(true) => Ok(()),
        Ok(false) => Err(crate::homes::forbidden(NOT_ALLOWED_DEVICE)),
        Err(e) => {
            log::error!("{e}");
            Err(HttpResponse::InternalServerError().finish())
        }
    }
}

#[derive(Deserialize)]
pub struct CommandBody {
    pub name: String,
    pub icon: String,
    pub color: String,
    /// Map of device key → "on" | "off".
    #[serde(default)]
    pub actions: Value,
    #[serde(default)]
    pub show_on_home: bool,
}

impl CommandBody {
    /// Serialize the actions map to a JSON string for storage, defaulting to
    /// an empty object if a non-object was sent.
    fn actions_string(&self) -> String {
        if self.actions.is_object() {
            self.actions.to_string()
        } else {
            "{}".to_string()
        }
    }
}

/// Shape a stored Command into the JSON the frontend expects, parsing `actions`
/// back into an object.
fn to_json(c: &Command) -> Value {
    let actions: Value = serde_json::from_str(&c.actions).unwrap_or_else(|_| json!({}));
    json!({
        "id": c.id,
        "name": c.name,
        "icon": c.icon,
        "color": c.color,
        "actions": actions,
        "show_on_home": c.show_on_home,
    })
}

pub async fn list_commands_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    match list_commands(conn, &home.home_id) {
        Ok(cs) => HttpResponse::Ok().json(cs.iter().map(to_json).collect::<Vec<_>>()),
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn create_command_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    body: web::Json<CommandBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_author() {
        return r;
    }
    if let Err(r) = check_devices(conn, &home, None, Some(&body.actions_string())) {
        return r;
    }
    match create_command(
        conn,
        &home.home_id,
        &body.name,
        &body.icon,
        &body.color,
        &body.actions_string(),
        body.show_on_home,
    ) {
        Ok(c) => {
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            HttpResponse::Created().json(to_json(&c))
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

pub async fn update_command_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
    body: web::Json<CommandBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_author() {
        return r;
    }
    let id = path.into_inner();
    if let Err(r) = check_devices(conn, &home, Some(&id), Some(&body.actions_string())) {
        return r;
    }
    match update_command(
        conn,
        &id,
        &home.home_id,
        &body.name,
        &body.icon,
        &body.color,
        &body.actions_string(),
        body.show_on_home,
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

pub async fn delete_command_api(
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
    if let Err(r) = home.require_author() {
        return r;
    }
    let id = path.into_inner();
    if let Err(r) = check_devices(conn, &home, Some(&id), None) {
        return r;
    }
    match delete_command(conn, &id, &home.home_id) {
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
