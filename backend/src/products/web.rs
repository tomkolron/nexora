//! Setting up a unit from its QR label, and registering units at the factory.

use actix_web::{HttpRequest, HttpResponse, web};
use log::{error, info};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};

use super::db::{self, ClaimOutcome, RoomChoice, Unit};
use super::{ble_name, format_code, hash_code, model, new_code, normalize_code, normalize_mac, setup_url};
use crate::db::{DbPool, db_conn};
use crate::homes::require_home;
use crate::login_throttle::{Limit, LoginThrottle, network_of};
use crate::rate_limit::request_client_ip;
use crate::sync::notify::publish_sync_available;

/// Wrong codes one network may try in the throttle's window. A 60-bit code
/// can't be guessed at this rate; a person mistyping one has plenty.
const MAX_WRONG_CODES: u32 = 10;
const MAX_NAME_LEN: usize = 60;

pub const UNKNOWN_CODE: &str = "That setup code isn't one of ours. Check it against the label.";
pub const CLAIMED_ELSEWHERE: &str =
    "This device is already set up in another home. Its owner needs to remove it from their home first.";

fn error(status: actix_web::http::StatusCode, error: &str, message: &str) -> HttpResponse {
    HttpResponse::build(status).json(json!({ "error": error, "message": message }))
}

fn internal() -> HttpResponse {
    error(actix_web::http::StatusCode::INTERNAL_SERVER_ERROR, "internal", "Something went wrong. Try again.")
}

fn bad_request(message: &str) -> HttpResponse {
    error(actix_web::http::StatusCode::BAD_REQUEST, "invalid", message)
}

macro_rules! try_db {
    ($e:expr, $what:literal) => {
        match $e {
            Ok(v) => v,
            Err(e) => {
                error!(concat!("[products] ", $what, ": {}"), e);
                return internal();
            }
        }
    };
}

fn code_limits(req: &HttpRequest) -> Vec<Limit> {
    let network = request_client_ip(req).map_or_else(|| "unknown".to_string(), network_of);
    vec![Limit::hard(format!("setup-code:{network}"), MAX_WRONG_CODES)]
}

/// The unit a code belongs to, counting a wrong code against the caller's
/// network. `Err` is the response to send.
fn unit_for_code(
    req: &HttpRequest,
    throttle: &LoginThrottle,
    conn: &mut diesel::SqliteConnection,
    code: &str,
) -> Result<Unit, HttpResponse> {
    let attempt = throttle.begin(code_limits(req)).map_err(|retry_after| {
        HttpResponse::TooManyRequests()
            .insert_header(("Retry-After", retry_after.as_secs().max(1).to_string()))
            .json(json!({ "error": "too_many_attempts", "message": "Too many wrong codes. Wait a few minutes and try again." }))
    })?;
    let found = match normalize_code(code) {
        Some(code) => db::unit_by_code_hash(conn, &hash_code(&code)).map_err(|e| {
            error!("[products] code lookup: {e}");
            internal()
        })?,
        None => None,
    };
    match found {
        Some(unit) => {
            attempt.succeed();
            Ok(unit)
        }
        None => {
            attempt.fail();
            Err(error(actix_web::http::StatusCode::NOT_FOUND, "unknown_code", UNKNOWN_CODE))
        }
    }
}

#[derive(Deserialize)]
pub struct CodeBody {
    pub code: String,
}

/// What a setup code is for, before signing in: the label's QR opens the
/// setup page for anyone. Signed in, it also says whether the unit is
/// already in the caller's home (never whose home it's in otherwise).
pub async fn lookup_unit(
    pool: web::Data<DbPool>,
    throttle: web::Data<LoginThrottle>,
    req: HttpRequest,
    body: web::Json<CodeBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let unit = match unit_for_code(&req, &throttle, conn, &body.code) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let Some(m) = model(&unit.model) else {
        error!("[products] unit {} has unknown model {}", unit.serial, unit.model);
        return internal();
    };
    let device = try_db!(db::claimed_device(conn, &unit), "claim lookup");
    let in_your_home = match (&device, require_home(&req, conn)) {
        (Some(d), Ok(home)) => d.user_id == home.home_id,
        _ => false,
    };
    HttpResponse::Ok().json(json!({
        "model": m.id,
        "name": m.name,
        "ble_name": ble_name(&unit.serial),
        "claimed": device.is_some(),
        "in_your_home": in_your_home,
    }))
}

#[derive(Deserialize)]
pub struct ClaimBody {
    pub code: String,
    /// An existing room of the home… (neither: only for a unit that's
    /// already in this home)
    pub room_id: Option<String>,
    /// …or a new one by this name.
    pub room_name: Option<String>,
    /// The device's name; the product's name if empty.
    pub name: Option<String>,
}

fn clean_name(input: Option<&str>) -> Option<String> {
    input.map(str::trim).filter(|s| !s.is_empty()).map(|s| s.chars().take(MAX_NAME_LEN).collect())
}

/// Adds the unit to the caller's home. Doing it again from the same home
/// returns the device it already is, so setup can be re-run (new Wi-Fi).
pub async fn claim_unit(
    pool: web::Data<DbPool>,
    mqtt: web::Data<rumqttc::AsyncClient>,
    throttle: web::Data<LoginThrottle>,
    req: HttpRequest,
    body: web::Json<ClaimBody>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    let room_name = clean_name(body.room_name.as_deref());
    // Optional only for a unit already in this home (setting it up again).
    let room = match (body.room_id.as_deref().filter(|s| !s.is_empty()), room_name.as_deref()) {
        (Some(id), _) => Some(RoomChoice::Existing(id)),
        (None, Some(name)) => Some(RoomChoice::New(name)),
        (None, None) => None,
    };
    let unit = match unit_for_code(&req, &throttle, conn, &body.code) {
        Ok(u) => u,
        Err(r) => return r,
    };
    let Some(m) = model(&unit.model) else {
        error!("[products] unit {} has unknown model {}", unit.serial, unit.model);
        return internal();
    };
    let name = clean_name(body.name.as_deref()).unwrap_or_else(|| m.name.clone());

    let outcome = try_db!(db::claim(conn, &unit.serial, m, &home.home_id, room, &name), "claim");
    let (status, device, room, created) = match outcome {
        ClaimOutcome::Added { device, room } => {
            info!("[products] {} {} added to home {} as {}", m.id, unit.serial, home.home_id, device.id);
            publish_sync_available(mqtt.get_ref(), &home.home_id).await;
            (actix_web::http::StatusCode::CREATED, device, Some(room), true)
        }
        ClaimOutcome::AlreadyHere { device, room } => (actix_web::http::StatusCode::OK, device, room, false),
        ClaimOutcome::Elsewhere => {
            return error(actix_web::http::StatusCode::CONFLICT, "claimed_elsewhere", CLAIMED_ELSEWHERE);
        }
        ClaimOutcome::NoSuchRoom => return bad_request("That room isn't in your home."),
        ClaimOutcome::NeedsRoom => return bad_request("Choose a room for the device."),
    };
    HttpResponse::build(status).json(json!({
        "device": device,
        "room": room,
        "model": m.id,
        "name": m.name,
        "ble_name": ble_name(&unit.serial),
        "created": created,
    }))
}

// ── Factory ──────────────────────────────────────────────────────────────────

/// The factory's credential, from `NEXORA_FACTORY_TOKEN`. Unset (the default)
/// turns factory registration off.
fn factory_authorized(req: &HttpRequest) -> Option<bool> {
    let token = std::env::var("NEXORA_FACTORY_TOKEN").ok().filter(|t| !t.trim().is_empty())?;
    let given = req
        .headers()
        .get("Authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default();
    // Compare digests so the comparison's timing says nothing about the token.
    Some(Sha256::digest(given.trim().as_bytes()) == Sha256::digest(token.trim().as_bytes()))
}

#[derive(Deserialize)]
pub struct RegisterBody {
    pub model: String,
    /// The chip's MAC, as esptool prints it.
    pub mac: String,
    /// Take back a unit that's still in someone's home (a refurbished return).
    #[serde(default)]
    pub force: bool,
}

/// Registers a freshly flashed unit and returns the setup code for its label.
/// Registering the same chip again issues a new code; the old label stops
/// working.
pub async fn register_unit(pool: web::Data<DbPool>, req: HttpRequest, body: web::Json<RegisterBody>) -> HttpResponse {
    match factory_authorized(&req) {
        None => return HttpResponse::NotFound().finish(),
        Some(false) => return HttpResponse::Unauthorized().finish(),
        Some(true) => {}
    }
    let Some(m) = model(&body.model) else {
        let known: Vec<&str> = super::catalog().iter().map(|m| m.id.as_str()).collect();
        return bad_request(&format!("Unknown model. Known models: {}.", known.join(", ")));
    };
    let Some(serial) = normalize_mac(&body.mac) else {
        return bad_request("mac must be the chip's 6-byte MAC, e.g. AA:BB:CC:DD:EE:FF.");
    };
    let conn = &mut db_conn!(pool);
    let existing = try_db!(db::unit_by_serial(conn, &serial), "unit lookup");
    let in_a_home = match &existing {
        Some(unit) => try_db!(db::claimed_device(conn, unit), "claim lookup").is_some(),
        None => false,
    };
    if in_a_home && !body.force {
        return error(
            actix_web::http::StatusCode::CONFLICT,
            "claimed",
            "This unit is in a customer's home. Pass force to take it back.",
        );
    }
    let code = new_code();
    let created = try_db!(db::register_unit(conn, &serial, &m.id, &hash_code(&code)), "register");
    info!("[products] {} {} {}", if created { "registered" } else { "re-registered" }, m.id, serial);
    let status = if created { actix_web::http::StatusCode::CREATED } else { actix_web::http::StatusCode::OK };
    HttpResponse::build(status).json(json!({
        "serial": serial,
        "model": m.id,
        "name": m.name,
        "code": format_code(&code),
        "setup_url": setup_url(&code),
        "ble_name": ble_name(&serial),
    }))
}
