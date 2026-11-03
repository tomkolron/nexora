//! A home's saved Wi-Fi, so adding its next device needs no typing.
//!
//! The network name and password are stored together as one AES-256-GCM
//! value (`crypto::encrypt_secret`); without `NEXORA_ENCRYPTION_KEY` nothing is
//! stored at all. Only the home's owner and admins, who add devices, can read
//! or change it.

use actix_web::{HttpRequest, HttpResponse, web};
use chrono::Utc;
use diesel::prelude::*;
use log::error;
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::require_home;
use crate::crypto::{decrypt_secret, encrypt_secret, secrets_available};
use crate::db::{DbPool, db_conn};
use crate::schema::home_wifi;

/// The longest SSID Wi-Fi allows, in bytes.
const MAX_SSID: usize = 32;
/// A WPA passphrase is 8–63 characters; 64 hex digits is a raw key.
const MAX_PASS: usize = 64;

#[derive(Serialize, Deserialize)]
pub struct Wifi {
    pub ssid: String,
    #[serde(default)]
    pub pass: String,
}

fn internal() -> HttpResponse {
    HttpResponse::InternalServerError().json(json!({ "error": "internal", "message": "Something went wrong. Try again." }))
}

macro_rules! manager {
    ($req:expr, $conn:expr) => {{
        let ctx = match require_home(&$req, $conn) {
            Ok(h) => h,
            Err(r) => return r,
        };
        if let Err(r) = ctx.require_manage() {
            return r;
        }
        ctx
    }};
}

fn load(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<Option<String>> {
    home_wifi::table.find(home_id).select(home_wifi::secret).first(conn).optional()
}

/// `GET /home/wifi` → `{ "wifi": {ssid, pass} | null, "can_save": bool }`.
pub async fn get_wifi(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let ctx = manager!(req, conn);
    let stored = match load(conn, &ctx.home_id) {
        Ok(s) => s,
        Err(e) => {
            error!("[wifi] load: {e}");
            return internal();
        }
    };
    let wifi = stored.and_then(|s| {
        decrypt_secret(&s)
            .and_then(|plain| serde_json::from_str::<Wifi>(&plain).map_err(|e| e.to_string()))
            .map_err(|e| error!("[wifi] can't read home {}'s saved Wi-Fi: {e}", ctx.home_id))
            .ok()
    });
    HttpResponse::Ok().json(json!({ "wifi": wifi, "can_save": secrets_available() }))
}

/// `PUT /home/wifi` with `{ssid, pass}`: saves (or replaces) the home's Wi-Fi.
pub async fn put_wifi(pool: web::Data<DbPool>, req: HttpRequest, body: web::Json<Wifi>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let ctx = manager!(req, conn);
    let wifi = body.into_inner();
    if wifi.ssid.trim().is_empty() || wifi.ssid.len() > MAX_SSID {
        return HttpResponse::BadRequest()
            .json(json!({ "error": "invalid_ssid", "message": "A network name is 1–32 characters." }));
    }
    if wifi.pass.len() > MAX_PASS {
        return HttpResponse::BadRequest()
            .json(json!({ "error": "invalid_password", "message": "That password is too long for Wi-Fi." }));
    }
    let plain = serde_json::to_string(&wifi).expect("serialize Wi-Fi");
    let secret = match encrypt_secret(&plain) {
        Ok(s) => s,
        Err(e) => {
            error!("[wifi] not saving home {}'s Wi-Fi: {e}", ctx.home_id);
            return HttpResponse::ServiceUnavailable()
                .json(json!({ "error": "wifi_storage_off", "message": "Saving Wi-Fi isn't available on this server." }));
        }
    };
    let now = Utc::now().naive_utc();
    let res = diesel::insert_into(home_wifi::table)
        .values((
            home_wifi::home_id.eq(&ctx.home_id),
            home_wifi::secret.eq(&secret),
            home_wifi::updated_by.eq(&ctx.user.id),
            home_wifi::updated_at.eq(now),
        ))
        .on_conflict(home_wifi::home_id)
        .do_update()
        .set((
            home_wifi::secret.eq(&secret),
            home_wifi::updated_by.eq(&ctx.user.id),
            home_wifi::updated_at.eq(now),
        ))
        .execute(conn);
    match res {
        Ok(_) => HttpResponse::Ok().json(json!({ "ok": true })),
        Err(e) => {
            error!("[wifi] save: {e}");
            internal()
        }
    }
}

/// `DELETE /home/wifi`: forgets the home's Wi-Fi.
pub async fn delete_wifi(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let ctx = manager!(req, conn);
    match diesel::delete(home_wifi::table.find(&ctx.home_id)).execute(conn) {
        Ok(_) => HttpResponse::Ok().json(json!({ "ok": true })),
        Err(e) => {
            error!("[wifi] delete: {e}");
            internal()
        }
    }
}
