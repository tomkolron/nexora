//! The factory panel's API, for app admins only (see crate::admin): a
//! model's firmware with the pins a unit has (no compiling: factory_image), then register the unit (its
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
                "panel": m.panel,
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
//
// No compiling: a unit's firmware is its board's CI-built generic image with
// the unit's factory settings written in (factory_image), made on request.

/// Made images by id (release version + model + pins), for this run of the
/// server.
static BUILDS: Mutex<Option<HashMap<String, PathBuf>>> = Mutex::new(None);

fn build_id(version: &str, model: &str, pins: &UnitPins, low: &ActiveLow) -> String {
    let key = format!(
        "{version}|{model}|{}|{}",
        serde_json::to_string(pins).unwrap_or_default(),
        serde_json::to_string(low).unwrap_or_default()
    );
    Sha256::digest(key.as_bytes())[..12].iter().map(|b| format!("{b:02x}")).collect()
}

fn built(id: &str) -> Option<PathBuf> {
    BUILDS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(id).cloned())
}

#[derive(Deserialize)]
pub struct FirmwareBody {
    pub model: String,
    #[serde(default)]
    pub pins: UnitPins,
    #[serde(default)]
    pub active_low: ActiveLow,
    /// A wall panel's firmware is the unit's own: it's registered first, and
    /// its MAC and setup code (from POST /admin/units) go into its image.
    #[serde(default)]
    pub mac: Option<String>,
    #[serde(default)]
    pub code: Option<String>,
}

/// Writes the unit's full flash (bootloader, partitions, its firmware) into `out`.
fn make_images(
    image: &crate::ota::release::ReleaseImage,
    settings: &serde_json::Value,
    out: &std::path::Path,
) -> Result<(), String> {
    let (Some(bootloader), Some(partitions)) = (&image.bootloader, &image.partitions) else {
        return Err("this server's firmware release has no bootloader or partition table".into());
    };
    let app = std::fs::read(&image.path).map_err(|e| format!("read {}: {e}", image.path.display()))?;
    let app = super::factory_image::patch(&app, settings)?;
    std::fs::create_dir_all(out).map_err(|e| e.to_string())?;
    std::fs::write(out.join("firmware.bin"), app).map_err(|e| e.to_string())?;
    std::fs::copy(bootloader, out.join("bootloader.bin")).map_err(|e| e.to_string())?;
    std::fs::copy(partitions, out.join("partitions.bin")).map_err(|e| e.to_string())?;
    Ok(())
}

/// The firmware for a unit of a model with these pins, ready at once: the
/// response says "ready" (or "failed", with why). Fetch its parts from
/// GET /admin/firmware/{id}/{part}.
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
    let Some(image) = crate::ota::release::for_board(&m.board) else {
        let log = format!("This server has no firmware release for the {} board (CI's firmware:release job).", m.board);
        error!("[factory] {log}");
        return HttpResponse::Ok().json(json!({ "id": "", "status": "failed", "log": log }));
    };
    // A panel's own code, checked against the unit it was registered for.
    let unit_code = if m.panel {
        let (Some(mac), Some(code)) = (&body.mac, &body.code) else {
            return bad_request("A wall panel is registered before it's flashed: send its MAC and setup code.");
        };
        let Some(serial) = normalize_mac(mac) else { return bad_request("That isn't a MAC address.") };
        let Some(raw) = super::normalize_code(code) else { return bad_request("That isn't a setup code.") };
        let conn = &mut db_conn!(pool);
        match db::unit_by_serial(conn, &serial) {
            Ok(Some(u)) if u.model == m.id && u.code_hash == hash_code(&raw) => Some(raw),
            Ok(_) => return bad_request("That setup code isn't this unit's. Register it again."),
            Err(e) => {
                error!("[factory] unit {serial}: {e}");
                return HttpResponse::InternalServerError().finish();
            }
        }
    } else {
        None
    };
    let mut id = build_id(&image.version, &m.id, &pins, &low);
    if let Some(code) = &unit_code {
        // One image per panel (its code is in it), never shared.
        id = format!("{id}-{}", &hash_code(code)[..12]);
    }
    if built(&id).is_some() {
        return HttpResponse::Ok().json(json!({ "id": id, "status": "ready" }));
    }
    let mut settings = super::factory_image::factory_settings(
        &m,
        &pins,
        &low,
        &crate::ota::web::device_broker(),
        crate::ota::web::device_mqtt_port(),
    );
    if let Some(code) = &unit_code {
        settings["setupCode"] = json!(format_code(code));
        settings["setupUrl"] = json!(setup_url(code));
    }
    let out = PathBuf::from(crate::ota::web::firmware_dir()).join("products").join(&id);
    match make_images(&image, &settings, &out) {
        Ok(()) => {
            info!("[factory] firmware {id}: {} v{} with {settings}", m.id, image.version);
            BUILDS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(id.clone(), out);
            HttpResponse::Ok().json(json!({ "id": id, "status": "ready" }))
        }
        Err(log) => {
            error!("[factory] firmware {id}: {log}");
            HttpResponse::Ok().json(json!({ "id": id, "status": "failed", "log": log }))
        }
    }
}

pub async fn firmware_status(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    admin!(req, conn);
    let id = path.into_inner();
    match built(&id) {
        Some(_) => HttpResponse::Ok().json(json!({ "id": id, "status": "ready" })),
        None => HttpResponse::NotFound().json(json!({ "error": "not_found", "message": "No such firmware. Request it again." })),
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
    let Some(dir) = built(&id) else { return HttpResponse::NotFound().finish() };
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
