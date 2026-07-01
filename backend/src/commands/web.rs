use actix_web::{HttpRequest, HttpResponse, web};
use rumqttc::AsyncClient;
use serde::Deserialize;
use serde_json::{Value, json};

use super::db::{create_command, delete_command, list_commands, update_command};
use super::models::Command;
use crate::db::DbPool;
use crate::sync::notify::publish_sync_available;
use crate::users::require_auth;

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
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    match list_commands(conn, &user.id) {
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
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    match create_command(
        conn,
        &user.id,
        &body.name,
        &body.icon,
        &body.color,
        &body.actions_string(),
        body.show_on_home,
    ) {
        Ok(c) => {
            publish_sync_available(mqtt.get_ref(), &user.id).await;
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
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    match update_command(
        conn,
        &path.into_inner(),
        &user.id,
        &body.name,
        &body.icon,
        &body.color,
        &body.actions_string(),
        body.show_on_home,
    ) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => {
            publish_sync_available(mqtt.get_ref(), &user.id).await;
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
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) {
        Ok(u) => u,
        Err(r) => return r,
    };
    match delete_command(conn, &path.into_inner(), &user.id) {
        Ok(0) => HttpResponse::NotFound().finish(),
        Ok(_) => {
            publish_sync_available(mqtt.get_ref(), &user.id).await;
            HttpResponse::NoContent().finish()
        }
        Err(e) => {
            log::error!("{e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}
