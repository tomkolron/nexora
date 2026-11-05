//! The factory panel's API, for app admins only (see crate::admin): build a
//! model's firmware with the pins a unit has, then register the unit (its
//! chip's MAC, read over USB) for a setup code to print on its label. The
//! code is shown once and never stored in the clear.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use actix_web::{HttpRequest, HttpResponse, web};
use log::{error, info};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};

use super::db::{self, Registered};
use super::{ActiveLow, LED_ACTIVE_LOW, UnitPins, ble_name, catalog, format_code, hash_code, model, new_code, normalize_mac, setup_url};
use crate::admin::require_app_admin;
use crate::db::{DbPool, db_conn};

macro_rules! admin {
    ($req:expr, $conn:expr) => {
        match require_app_admin(&$req, $conn) {
            Ok(u) => u,
            Err(r) => return r,
        }
    };
}

fn bad_request(message: &str) -> HttpResponse {
    HttpResponse::BadRequest().json(json!({ "error": "invalid", "message": message }))
}

/// `GET /admin/ota-keys`: the keys the server signs updates with, and how many
/// devices each alone keeps updatable (retire a key only at 0). See
/// ota/signing.rs.
pub async fn ota_keys(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    admin!(req, conn);
    match crate::ota::signing::key_report(conn) {
        Ok(r) => HttpResponse::Ok().json(r),
        Err(e) => {
            error!("[ota] key report: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

/// The models, with their board's flash layout and default pins.
pub async fn list_products(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    admin!(req, conn);
    let models: Vec<_> = catalog()
        .iter()
        .map(|m| {
            let board = crate::ota::boards::resolve(Some(&m.board));
            json!({
                "id": m.id,
                "name": m.name,
                "board": { "id": board.id, "label": board.label, "chip": board.chip, "flash_baud": board.flash_baud,
                           "max_gpio": super::max_gpio(&board.chip), "offsets": {
                    "bootloader": board.offsets.bootloader, "partitions": board.offsets.partitions, "app": board.offsets.app,
                } },
                "led_pin": m.led_pin,
                "led_active_low": LED_ACTIVE_LOW,
                "components": m.components.iter().map(|c| json!({
                    "key": c.key, "type": c.kind, "pin": c.pin, "active_low": c.active_low,
                })).collect::<Vec<_>>(),
            })
        })
        .collect();
    HttpResponse::Ok().json(models)
}

// ── Firmware ─────────────────────────────────────────────────────────────────

#[derive(Clone)]
enum Build {
    Building,
    Ready(PathBuf),
    Failed(String),
}

/// Builds by id (model + pins), for this run of the server: a restart, which
/// is also when the firmware source changes, builds afresh.
static BUILDS: Mutex<Option<HashMap<String, Build>>> = Mutex::new(None);

fn build_id(model: &str, pins: &UnitPins, low: &ActiveLow) -> String {
    let key = format!(
        "{model}|{}|{}",
        serde_json::to_string(pins).unwrap_or_default(),
        serde_json::to_string(low).unwrap_or_default()
    );
    Sha256::digest(key.as_bytes())[..12].iter().map(|b| format!("{b:02x}")).collect()
}

fn build_status(id: &str) -> Option<Build> {
    BUILDS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(id).cloned())
}

fn set_build(id: &str, b: Build) {
    BUILDS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(id.to_string(), b);
}

fn build_json(id: &str, b: &Build) -> serde_json::Value {
    match b {
        Build::Building => json!({ "id": id, "status": "building" }),
        Build::Ready(_) => json!({ "id": id, "status": "ready" }),
        Build::Failed(log) => json!({ "id": id, "status": "failed", "log": log }),
    }
}

#[derive(Deserialize)]
pub struct FirmwareBody {
    pub model: String,
    #[serde(default)]
    pub pins: UnitPins,
    #[serde(default)]
    pub active_low: ActiveLow,
}

/// The firmware for a model with these pins: starts building it unless it's
/// built or building already. Poll GET /admin/firmware/{id}.
pub async fn request_firmware(pool: web::Data<DbPool>, req: HttpRequest, body: web::Json<FirmwareBody>) -> HttpResponse {
    {
        let conn = &mut db_conn!(pool);
        admin!(req, conn);
    }
    let Some(m) = model(&body.model) else { return bad_request("Unknown model.") };
    let chip = &crate::ota::boards::resolve(Some(&m.board)).chip;
    let pins = match m.check_pins(&body.pins, chip) {
        Ok(p) => p,
        Err(msg) => return bad_request(&msg),
    };
    let low = match m.check_active_low(&body.active_low) {
        Ok(l) => l,
        Err(msg) => return bad_request(&msg),
    };
    let id = build_id(&m.id, &pins, &low);
    match build_status(&id) {
        Some(b @ (Build::Building | Build::Ready(_))) => return HttpResponse::Ok().json(build_json(&id, &b)),
        _ => set_build(&id, Build::Building),
    }
    let (env, board) = (m.pio_env.clone(), crate::ota::boards::resolve(Some(&m.board)).id.clone());
    let out = PathBuf::from(crate::ota::web::firmware_dir()).join("products").join(&id);
    let part = m.components[0].clone();
    let flags = vec![
        ("NEXORA_UNIT_PIN", pins.get(&part.key).unwrap_or(part.pin)),
        ("NEXORA_UNIT_LED_PIN", m.led_with(&pins)),
        ("NEXORA_UNIT_ACTIVE_LOW", i64::from(low.get(&part.key).unwrap_or(part.active_low))),
        ("NEXORA_UNIT_LED_ACTIVE_LOW", i64::from(low.get("led").unwrap_or(LED_ACTIVE_LOW))),
    ];
    let bid = id.clone();
    tokio::spawn(async move {
        let result = tokio::task::spawn_blocking(move || {
            let flags: Vec<(&str, i64)> = flags.iter().map(|(n, p)| (*n, *p)).collect();
            crate::ota::web::build_product_images(&env, &board, &flags, &out).map(|_| out)
        })
        .await;
        match result {
            Ok(Ok(dir)) => set_build(&bid, Build::Ready(dir)),
            Ok(Err(log)) => {
                error!("[factory] build {bid} failed:\n{log}");
                set_build(&bid, Build::Failed(log));
            }
            Err(e) => set_build(&bid, Build::Failed(format!("build task panicked: {e}"))),
        }
    });
    HttpResponse::Accepted().json(build_json(&id, &Build::Building))
}

pub async fn firmware_status(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    admin!(req, conn);
    let id = path.into_inner();
    match build_status(&id) {
        Some(b) => HttpResponse::Ok().json(build_json(&id, &b)),
        None => HttpResponse::NotFound().json(json!({ "error": "not_found", "message": "No such build. Start it again." })),
    }
}

/// One of a ready build's images: bootloader, partitions or firmware.
pub async fn firmware_part(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<(String, String)>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    admin!(req, conn);
    let (id, part) = path.into_inner();
    let file = match part.as_str() {
        "bootloader" | "partitions" | "firmware" => format!("{part}.bin"),
        _ => return HttpResponse::NotFound().finish(),
    };
    let Some(Build::Ready(dir)) = build_status(&id) else { return HttpResponse::NotFound().finish() };
    match std::fs::read(dir.join(file)) {
        Ok(bytes) => HttpResponse::Ok().content_type("application/octet-stream").body(bytes),
        Err(e) => {
            error!("[factory] read {id}/{part}: {e}");
            HttpResponse::NotFound().finish()
        }
    }
}

// ── Units ────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct RegisterBody {
    pub model: String,
    /// The chip's MAC, read over USB before flashing.
    pub mac: String,
    #[serde(default)]
    pub pins: UnitPins,
    #[serde(default)]
    pub active_low: ActiveLow,
    /// Take back a unit that's in a customer's home (a refurbished return).
    #[serde(default)]
    pub force: bool,
}

/// Registers a unit and returns the setup code for its label, once.
/// Registering the same chip again issues a new code (the old label stops
/// working), unless it's in someone's home.
pub async fn register_unit(pool: web::Data<DbPool>, req: HttpRequest, body: web::Json<RegisterBody>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let admin = admin!(req, conn);
    let Some(m) = model(&body.model) else { return bad_request("Unknown model.") };
    let Some(serial) = normalize_mac(&body.mac) else {
        return bad_request("mac must be the chip's 6-byte MAC, e.g. AA:BB:CC:DD:EE:FF.");
    };
    let chip = &crate::ota::boards::resolve(Some(&m.board)).chip;
    let pins = match m.check_pins(&body.pins, chip) {
        Ok(p) => p,
        Err(msg) => return bad_request(&msg),
    };
    let low = match m.check_active_low(&body.active_low) {
        Ok(l) => l,
        Err(msg) => return bad_request(&msg),
    };
    let code = new_code();
    let pins_json = serde_json::to_string(&pins).unwrap_or_else(|_| "{}".into());
    let low_json = serde_json::to_string(&low).unwrap_or_else(|_| "{}".into());
    let created = match db::register_unit(conn, &serial, &m.id, &hash_code(&code), &pins_json, &low_json, body.force) {
        Ok(Registered::Created) => true,
        Ok(Registered::Renewed) => false,
        Ok(Registered::Claimed) => {
            return HttpResponse::Conflict().json(json!({
                "error": "claimed",
                "message": "This unit is in a customer's home. Tick \"take it back\" to register it again.",
            }));
        }
        Err(e) => {
            error!("[factory] register: {e}");
            return HttpResponse::InternalServerError().finish();
        }
    };
    info!("[factory] {} {} {} {} by {}", if created { "registered" } else { "re-registered" }, m.id, serial, pins_json, admin.email);
    let status = if created { actix_web::http::StatusCode::CREATED } else { actix_web::http::StatusCode::OK };
    HttpResponse::build(status).json(json!({
        "serial": serial,
        "model": m.id,
        "name": m.name,
        "pins": pins,
        "active_low": low,
        "code": format_code(&code),
        "setup_url": setup_url(&code),
        "ble_name": ble_name(&serial),
    }))
}
