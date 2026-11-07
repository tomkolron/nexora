use actix_web::{HttpRequest, HttpResponse, web};
use rumqttc::{AsyncClient, QoS};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

use super::db;
use super::state;
use super::{boards, boards::Board};
use crate::db::{DbPool, db_conn};
use crate::templates::db::{get_managed_device, list_components, list_devices_for_template};
use crate::templates::models::{ManagedDevice, TemplateComponent};
use crate::tokens::{create_download_token, verify_download_token};
use crate::homes::require_home;


// ── env helpers ───────────────────────────────────────────────────────────────

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}
pub(crate) fn firmware_dir() -> String {
    env_or("NEXORA_FIRMWARE_DIR", "/tmp/nexora_ota")
}
fn firmware_base_url() -> String {
    env_or("NEXORA_FIRMWARE_BASE_URL", "https://127.0.0.1:8443")
}
pub(crate) fn device_broker() -> String {
    env_or("NEXORA_DEVICE_BROKER", crate::defaults::DEVICE_BROKER)
}
pub(crate) fn device_mqtt_port() -> u16 {
    env_or("NEXORA_DEVICE_MQTT_PORT", "8883")
        .parse()
        .unwrap_or(8883)
}
fn status_led_pin() -> i64 {
    env_or("NEXORA_STATUS_LED_PIN", "-1").parse().unwrap_or(-1)
}
fn device_mqtt_tls() -> bool {
    env_or("NEXORA_DEVICE_MQTT_TLS", "true") != "false"
}

// ── Update: settings from components, plus the generic image ──────────────────

#[derive(Deserialize, Default)]
pub struct BuildBody {
    pub wifi_ssid: Option<String>,
    pub wifi_pass: Option<String>,
    pub version: Option<String>,
    /// Push the build over the air as soon as it compiles. Done here rather
    /// than by the client so the update still happens if the page that asked
    /// for it is closed or navigated away from mid-build.
    #[serde(default)]
    pub deploy: bool,
}

fn build_config_json(
    login: &crate::devices::login::DeviceLogin,
    unit: Option<&crate::products::db::UnitHardware>,
    device: &ManagedDevice,
    components: &[TemplateComponent],
    wifi_ssid: &str,
    wifi_pass: &str,
    version: &str,
) -> Value {
    let mut comps = Vec::new();
    for c in components {
        let cfg: Value = serde_json::from_str(&c.config).unwrap_or(json!({}));

        let sensor_type = cfg
            .get("sensorType")
            .and_then(|s| s.as_str())
            .unwrap_or("analog");
        let ac_protocol = cfg
            .get("acProtocol")
            .and_then(|s| s.as_str())
            .unwrap_or("ir");
        let tv_protocol = cfg
            .get("tvProtocol")
            .and_then(|s| s.as_str())
            .unwrap_or("ir");

        let is_shtc3 =
            (c.component_type == "sensor" || c.component_type == "gauge") && sensor_type == "shtc3";
        let is_aux_cloud = c.component_type == "ac" && ac_protocol == "aux_cloud";
        let is_lg_webos = c.component_type == "tv" && tv_protocol == "lg_webos";
        let is_rgb = c.component_type == "rgb";

        let mut entry = json!({ "type": c.component_type, "key": c.topic_suffix });

        if is_shtc3 {
            entry["sensorType"] = json!("shtc3");
            entry["sdaPin"] = json!(cfg.get("sdaPin").and_then(|p| p.as_i64()).unwrap_or(8));
            entry["sclPin"] = json!(cfg.get("sclPin").and_then(|p| p.as_i64()).unwrap_or(9));
            entry["shtc3Output"] = json!(
                cfg.get("shtc3Output")
                    .and_then(|o| o.as_str())
                    .unwrap_or("temperature")
            );
        } else if is_aux_cloud {
            entry["acProtocol"] = json!("aux_cloud");
            entry["auxEmail"] = json!(cfg.get("auxEmail").and_then(|s| s.as_str()).unwrap_or(""));
            entry["auxPassword"] = json!(
                cfg.get("auxPassword")
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
            );
            entry["auxRegion"] = json!(
                cfg.get("auxRegion")
                    .and_then(|s| s.as_str())
                    .unwrap_or("usa")
            );
        } else if is_lg_webos {
            entry["tvProtocol"] = json!("lg_webos");
            entry["lgTvIp"] = json!(cfg.get("lgTvIp").and_then(|s| s.as_str()).unwrap_or(""));
            entry["lgTvPort"] = json!(cfg.get("lgTvPort").and_then(|p| p.as_i64()).unwrap_or(3001));
            entry["lgTvMac"] = json!(cfg.get("lgTvMac").and_then(|s| s.as_str()).unwrap_or(""));
            entry["lgTvKey"] = json!(cfg.get("lgTvKey").and_then(|s| s.as_str()).unwrap_or(""));
        } else if is_rgb {
            let Some(pin) = cfg.get("pin").and_then(|p| p.as_i64()) else {
                continue;
            };
            let Some(pin_g) = cfg.get("pinG").and_then(|p| p.as_i64()) else {
                continue;
            };
            let Some(pin_b) = cfg.get("pinB").and_then(|p| p.as_i64()) else {
                continue;
            };
            entry["pin"] = json!(pin);
            entry["pinG"] = json!(pin_g);
            entry["pinB"] = json!(pin_b);
        } else {
            let Some(pin) = cfg.get("pin").and_then(|p| p.as_i64()) else {
                continue;
            };
            entry["pin"] = json!(pin);
            if c.component_type == "toggle" {
                entry["activeLow"] = json!(
                    cfg.get("activeLow")
                        .and_then(|b| b.as_bool())
                        .unwrap_or(false)
                );
            }
            if c.component_type == "sensor" || c.component_type == "gauge" {
                entry["sensorType"] = json!(sensor_type);
            }
        }

        // Baked-in time-of-day startup states. Passed through as-is: the shape is
        // owned by the app (see shared/ui/src/lib/startup.ts) and validated there,
        // and sketch.rs skips any rule missing from/to/value.
        if let Some(startup) = cfg.get("startup") {
            entry["startup"] = startup.clone();
        }

        comps.push(entry);
    }

    // The startup rules are in local time, so the device needs the zone. It is
    // stored per component (the component config is the only free-form store we
    // have), and the app writes the same value to every component it edits — so
    // take the first one that has it.
    let tz = components
        .iter()
        .filter_map(|c| serde_json::from_str::<Value>(&c.config).ok())
        .find_map(|cfg| {
            cfg.get("startup")
                .and_then(|s| s.get("tz"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "UTC0".to_string());

    json!({
        "wifiSsid": wifi_ssid,
        "wifiPass": wifi_pass,
        "broker": device_broker(),
        "mqttPort": device_mqtt_port(),
        // The device's own login, without its secrets: sketches carry
        // `sketch::SECRET_MASK`, and the build puts the real ones in just
        // before compiling.
        "userId": login.user,
        "deviceId": device.id,
        "fwVersion": version,
        "mqttTls": device_mqtt_tls(),
        // A unit we sold: its own LED, and the pinned TLS roots its factory
        // firmware had, so its owner's builds stay as locked to our server.
        "statusLedPin": unit.map_or(status_led_pin(), |u| u.led_pin),
        "statusLedActiveLow": unit.is_none_or(|u| u.led_active_low),
        "pinnedRoots": unit.is_some(),
        "tz": tz,
        "components": comps,
    })
}

/// Components that belong to `device_id`, honouring multi-device room assignment:
/// a component pinned via `deviceId` builds only into that device; unassigned ones
/// build into the room's default (oldest) device.
pub(crate) fn device_components(
    conn: &mut diesel::SqliteConnection,
    device: &ManagedDevice,
    device_id: &str,
    user_id: &str,
) -> Vec<TemplateComponent> {
    let components = device
        .template_id
        .as_deref()
        .map(|tid| list_components(conn, tid).unwrap_or_default())
        .unwrap_or_default();
    let room_devices = device
        .template_id
        .as_deref()
        .map(|tid| list_devices_for_template(conn, tid, user_id).unwrap_or_default())
        .unwrap_or_default();
    let room_ids: Vec<&str> = room_devices.iter().map(|d| d.id.as_str()).collect();
    let default_device_id = room_ids.first().copied().unwrap_or(device.id.as_str());
    components
        .into_iter()
        .filter(|c| component_belongs_to(&c.config, &room_ids, default_device_id, device_id))
        .collect()
}

/// Whether a room component with this `config` builds into `device_id`: the
/// one its `deviceId` names, if that is one of the room's devices
/// (`room_device_ids`), else the room's default device.
pub(crate) fn component_belongs_to(
    config: &str,
    room_device_ids: &[&str],
    default_device_id: &str,
    device_id: &str,
) -> bool {
    let assigned = serde_json::from_str::<Value>(config)
        .ok()
        .and_then(|cfg| {
            cfg.get("deviceId")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        })
        .filter(|id| !id.is_empty() && room_device_ids.contains(&id.as_str()));
    match assigned {
        Some(id) => id == device_id,
        None => device_id == default_device_id,
    }
}

/// Build the config JSON the generator consumes for this device (empty WiFi →
/// BLE provisioning). Used to seed/merge the editable sketch.
/// The device's login for its sketch; blank if it can't be had (the device
/// is gone, or the database failed), which the build then can't connect with.
fn login_or_blank(conn: &mut diesel::SqliteConnection, home_id: &str, device_id: &str) -> crate::devices::login::DeviceLogin {
    crate::devices::login::for_device(conn, home_id, device_id)
        .inspect_err(|e| log::error!("[ota] device login for {device_id}: {e}"))
        .ok()
        .flatten()
        .unwrap_or(crate::devices::login::DeviceLogin { user: String::new(), secret: String::new(), lan_key: String::new() })
}

/// The board a device's first sketch is for: a unit we sold is on its own.
fn default_board(conn: &mut diesel::SqliteConnection, device_id: &str) -> String {
    unit_or_none(conn, device_id).map_or_else(|| boards::default_id().to_string(), |u| u.board)
}

fn unit_or_none(conn: &mut diesel::SqliteConnection, device_id: &str) -> Option<crate::products::db::UnitHardware> {
    crate::products::db::unit_hardware(conn, device_id)
        .inspect_err(|e| log::error!("[ota] unit lookup for {device_id}: {e}"))
        .ok()
        .flatten()
}


pub async fn build_firmware_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    body: web::Json<BuildBody>,
    path: web::Path<String>,
    req: HttpRequest,
) -> HttpResponse {
    let home_id = {
        let conn = &mut db_conn!(pool);
        let home = match require_home(&req, conn) {
            Ok(h) => h,
            Err(r) => return r,
        };
        if let Err(r) = home.require_manage() {
            return r;
        }
        home.home_id
    };
    start_build(pool, mqtt, home_id, path.into_inner(), body.into_inner()).await
}

/// Updates `device_id` (and with `deploy`, sends it at once): its settings,
/// and its board's generic image if it isn't running it. For the app, and for
/// moving older devices to their own login (devices::migrate). The caller
/// checks the right to. Nothing is compiled: a board without a generic image
/// isn't supported.
pub async fn start_build(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    home_id: String,
    device_id: String,
    body: BuildBody,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    match update_device(conn, mqtt.get_ref(), &home_id, &device_id, body.deploy).await {
        Ok(d) => HttpResponse::Ok().json(json!({
            "build_id": d.build_id,
            "status": "building",
            "settingsOnly": d.settings_only,
        })),
        Err(e) => e.response(),
    }
}

/// What `update_device` sent.
#[derive(Debug, Clone)]
pub struct Delivery {
    pub build_id: String,
    pub version: String,
    /// The device already runs this release: only its settings went.
    pub settings_only: bool,
    /// Sent now, rather than waiting for it to come online (ota::auto).
    pub deployed: bool,
}

/// Why `update_device` sent nothing.
#[derive(Debug, Clone, PartialEq)]
pub enum UpdateError {
    NotFound,
    /// This server's devices use another broker, which the standard firmware
    /// doesn't trust.
    WrongBroker,
    /// No generic image for the device's board in this release.
    Unsupported { board: String, label: String },
    BadSettings(String),
    /// An update or build is already on its way ("building" / "deploying").
    Busy(String),
    Settings,
    Internal,
}

impl UpdateError {
    pub fn response(&self) -> HttpResponse {
        match self {
            Self::NotFound => HttpResponse::NotFound().json(json!({"error": "device not found"})),
            Self::WrongBroker => HttpResponse::Conflict().json(json!({
                "error": "this server's devices use another broker, which the standard firmware doesn't trust"
            })),
            Self::Unsupported { board, label } => HttpResponse::BadRequest().json(json!({
                "error": format!("{label} boards aren't supported yet"),
                "unsupported_board": board,
            })),
            Self::BadSettings(e) => HttpResponse::BadRequest().json(json!({ "error": e })),
            Self::Busy(phase) => {
                let error = if phase == "building" {
                    "a build is already running for this device"
                } else {
                    "this device is being updated"
                };
                HttpResponse::Conflict().json(json!({ "error": error, "phase": phase }))
            }
            Self::Settings => HttpResponse::InternalServerError().json(json!({ "error": "could not send the settings" })),
            Self::Internal => HttpResponse::InternalServerError().finish(),
        }
    }
}

impl std::fmt::Display for UpdateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => write!(f, "device not found"),
            Self::WrongBroker => write!(f, "this server's devices use another broker"),
            Self::Unsupported { label, .. } => write!(f, "{label} boards aren't supported yet"),
            Self::BadSettings(e) => write!(f, "{e}"),
            Self::Busy(phase) => write!(f, "busy ({phase})"),
            Self::Settings => write!(f, "could not send the settings"),
            Self::Internal => write!(f, "internal error"),
        }
    }
}

/// `start_build` without HTTP: also what fleet rollouts (ota::rollouts) call.
pub async fn update_device(
    conn: &mut diesel::SqliteConnection,
    mqtt: &AsyncClient,
    home_id: &str,
    device_id: &str,
    deploy: bool,
) -> Result<Delivery, UpdateError> {
    let device = match get_managed_device(conn, device_id, home_id) {
        Ok(Some(d)) => d,
        Ok(None) => return Err(UpdateError::NotFound),
        Err(e) => {
            log::error!("{e}");
            return Err(UpdateError::Internal);
        }
    };
    let components = device_components(conn, &device, device_id, home_id);
    let login = login_or_blank(conn, home_id, device_id);
    let unit = unit_or_none(conn, device_id);
    let cfg = build_config_json(&login, unit.as_ref(), &device, &components, "", "", "0.0.0");
    let board_id = device_board(conn, device_id);

    if !generic_fits_server() {
        return Err(UpdateError::WrongBroker);
    }
    let Some(image) = super::release::for_board(&board_id) else {
        let label = boards::resolve(Some(&board_id)).label.clone();
        log::info!("[ota] update device={device_id}: no generic image for board {board_id}");
        return Err(UpdateError::Unsupported { board: board_id, label });
    };
    deliver_generic(conn, mqtt, home_id, device_id, &board_id, &cfg, image, deploy).await
}

/// Why `update_device` couldn't update this device whatever its state: its
/// board has no image in the release, or the server's broker rules the
/// generic image out. None: it can be updated.
pub fn unsupported(conn: &mut diesel::SqliteConnection, device_id: &str) -> Option<UpdateError> {
    if !generic_fits_server() {
        return Some(UpdateError::WrongBroker);
    }
    let board_id = device_board(conn, device_id);
    if super::release::for_board(&board_id).is_some() {
        return None;
    }
    let label = boards::resolve(Some(&board_id)).label.clone();
    Some(UpdateError::Unsupported { board: board_id, label })
}

/// Whether this server's devices can run the generic image. It trusts only
/// our pinned roots for TLS (firmware/sketch/nexora_roots.h), like the units we
/// sell, so a server whose device broker is some other one keeps compiling.
fn generic_fits_server() -> bool {
    !device_mqtt_tls() || device_broker() == crate::defaults::DEVICE_BROKER
}

/// Updates a device without compiling: sends its settings, and the current
/// generic image for its board if it isn't already running it. The
/// `builds/<id>` message is the same a compile gives, so clients follow it the
/// same way; `settingsOnly` says no firmware was sent.
#[allow(clippy::too_many_arguments)]
async fn deliver_generic(
    conn: &mut diesel::SqliteConnection,
    mqtt: &AsyncClient,
    home_id: &str,
    device_id: &str,
    board_id: &str,
    cfg: &Value,
    image: super::release::ReleaseImage,
    deploy: bool,
) -> Result<Delivery, UpdateError> {
    let doc = super::settings::document(cfg);
    if let Err(e) = super::settings::payload(&doc) {
        return Err(UpdateError::BadSettings(e.to_string()));
    }
    let current = db::get_device_firmware(conn, device_id)
        .ok()
        .flatten()
        .and_then(|f| f.current_version);
    let needs_image = current.as_deref() != Some(image.version.as_str());

    // The same one-at-a-time rule as a compile: an update already on its way
    // to the device would race this one.
    let claimed = conn.immediate_transaction(|conn| {
        let busy = state::current(conn, device_id)?;
        if !busy.is_idle() {
            return Ok(Err(busy.phase));
        }
        if !needs_image {
            return Ok(Ok(None));
        }
        let build = db::create_build(conn, home_id, device_id, &image.version, Some(board_id))?;
        let path = image.path.to_string_lossy();
        db::finish_build(conn, &build.id, "success", Some(&image.sha256), Some(image.size), Some(&path), Some("generic image"))?;
        db::get_build(conn, &build.id).map(Ok)
    });
    let build = match claimed {
        Ok(Ok(b)) => b,
        Ok(Err(phase)) => return Err(UpdateError::Busy(phase.to_string())),
        Err(e) => {
            log::error!("[ota] generic build row device={device_id}: {e}");
            return Err(UpdateError::Internal);
        }
    };

    // Settings first: a device updated from a compiled sketch boots the
    // generic image with nothing registered, and takes them from here.
    let rev = match super::settings::publish(mqtt, home_id, device_id, &doc).await {
        Ok(r) => r,
        Err(e) => {
            log::error!("[ota] settings publish device={device_id}: {e}");
            return Err(UpdateError::Settings);
        }
    };

    let mut deployed = false;
    if let Some(build) = &build {
        if deploy {
            match deploy_build(conn, mqtt, home_id, device_id, build).await {
                Ok(()) => deployed = true,
                Err(e) => log::error!("[ota] deploy generic image device={device_id}: {e}"),
            }
        }
        if !deployed {
            // Delivered when it next comes online (ota::auto).
            state::publish(conn, mqtt, home_id, device_id).await;
        }
    } else {
        // Settings alone: the device applies them itself, online now or later.
        deployed = deploy;
    }
    log::info!(
        "[ota] update device={device_id} board={board_id}: settings rev={rev}{}",
        match &build {
            Some(_) if deployed => format!(", generic image v{} sent", image.version),
            Some(_) => format!(", generic image v{} waits for the device", image.version),
            None => String::new(),
        }
    );

    // A settings-only update has no build row; the id only pairs the caller's
    // response with its message.
    let build_id = build.as_ref().map_or_else(|| uuid::Uuid::new_v4().to_string(), |b| b.id.clone());
    let message = json!({
        "status": "success",
        "build_id": build_id,
        "version": image.version,
        "deployed": deployed,
        "settingsOnly": build.is_none(),
    });
    // After the response, so the client knows the id when the message lands.
    let (topic, mqtt) = (format!("home/{home_id}/builds/{build_id}"), mqtt.clone());
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        mqtt.publish(&topic, QoS::AtMostOnce, false, message.to_string().into_bytes()).await.ok();
    });
    Ok(Delivery { build_id, version: image.version, settings_only: build.is_none(), deployed })
}

/// A build's version when the caller doesn't give one: the UTC time it was
/// made, as `YYYY.MMDD.HHMMSS` (e.g. 2026.1021.170412). It always increases
/// and reads as a date; the old `0.0.<timestamp % 100000>` wrapped about
/// every 28 hours, so a newer build could get a smaller number.
pub fn default_version() -> String {
    chrono::Utc::now().format("%Y.%m%d.%H%M%S").to_string()
}

// ── Upload: register a pre-built .bin as a build ──────────────────────────────

/// One OTA app slot (`firmware/boards/partitions_ota.csv`: 0x1E0000).
pub const MAX_IMAGE_BYTES: usize = 0x1E_0000;
/// Every ESP32 app image starts with this byte (`esp_image_header_t.magic`).
const IMAGE_MAGIC: u8 = 0xE9;
/// An app (not a bootloader) has `esp_app_desc_t` first in its first
/// segment: after the 24-byte image header and the 8-byte segment header.
const APP_DESC_MAGIC: u32 = 0xABCD_5432;
const APP_DESC_OFFSET: usize = 24 + 8;

/// Why these bytes can't be flashed as an app image, if they can't. Catches
/// the usual wrong file (an .elf, a zip, a merged factory image, which starts
/// with the bootloader) up front instead of as a cryptic OTA failure on the
/// device.
pub fn image_problem(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() {
        return Some("empty firmware body".into());
    }
    let desc = bytes
        .get(APP_DESC_OFFSET..APP_DESC_OFFSET + 4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    if bytes[0] != IMAGE_MAGIC || desc != Some(APP_DESC_MAGIC) {
        return Some("not an ESP32 app image; upload the firmware.bin from the build, not an .elf, a zip or a merged factory image".into());
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Some(format!(
            "image is {} KB, larger than the {} KB app slot",
            bytes.len() / 1024,
            MAX_IMAGE_BYTES / 1024
        ));
    }
    None
}

#[derive(Deserialize)]
pub struct UploadQuery {
    pub version: Option<String>,
}

pub async fn upload_firmware_api(
    pool: web::Data<DbPool>,
    body: web::Bytes,
    q: web::Query<UploadQuery>,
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
    if let Some(problem) = image_problem(&body) {
        return HttpResponse::BadRequest().json(json!({"error": problem}));
    }

    let version = q
        .version
        .clone()
        .unwrap_or_else(default_version);
    let build = match db::create_build(conn, &home.home_id, &device_id, &version, None) {
        Ok(b) => b,
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
    };

    let out_dir = firmware_dir();
    std::fs::create_dir_all(&out_dir).ok();
    let artifact = PathBuf::from(&out_dir).join(format!("{}.bin", build.id));
    if std::fs::write(&artifact, &body).is_err() {
        db::finish_build(
            conn,
            &build.id,
            "failed",
            None,
            None,
            None,
            Some("write failed"),
        )
        .ok();
        return HttpResponse::InternalServerError().json(json!({"error": "cannot store firmware"}));
    }

    let sha = format!("{:x}", Sha256::digest(&body));
    let size = body.len() as i32;
    let artifact_str = artifact.to_string_lossy().to_string();
    db::finish_build(
        conn,
        &build.id,
        "success",
        Some(&sha),
        Some(size),
        Some(&artifact_str),
        Some("uploaded"),
    )
    .ok();

    HttpResponse::Ok().json(json!({
        "build_id": build.id, "version": version, "sha256": sha, "size": size,
    }))
}

// ── Trigger: publish OTA manifest to device over MQTT ─────────────────────────

#[derive(Deserialize)]
pub struct TriggerBody {
    pub build_id: Option<String>,
}

pub async fn trigger_ota_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    body: web::Json<TriggerBody>,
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

    let build = match &body.build_id {
        Some(id) => db::get_build(conn, id).ok().flatten(),
        None => db::latest_success_build(conn, &device_id).ok().flatten(),
    };
    let Some(build) = build else {
        return HttpResponse::BadRequest().json(json!({"error": "no successful build to deploy"}));
    };
    if build.device_id != device_id || build.user_id != home.home_id {
        return HttpResponse::Forbidden().finish();
    }
    if build.sha256.is_none() || build.size.is_none() {
        return HttpResponse::BadRequest().json(json!({"error": "build has no artifact"}));
    }
    let artifact_on_disk = build
        .artifact_path
        .as_deref()
        .map(|p| std::path::Path::new(p).exists())
        .unwrap_or(false);
    if !artifact_on_disk {
        return HttpResponse::Gone()
            .json(json!({"error": "build artifact no longer on disk — rebuild first"}));
    }

    match deploy_build(conn, mqtt.get_ref(), &home.home_id, &device_id, &build).await {
        // Not the download link: it fetches an image carrying the home's device login.
        Ok(()) => HttpResponse::Ok().json(json!({"ok": true, "version": build.version})),
        Err(e) => {
            log::error!("MQTT publish failed: {e}");
            HttpResponse::InternalServerError().json(json!({"error": "publish failed"}))
        }
    }
}

/// Sends `build` (a successful build with its artifact on disk) to the device
/// over the air and records it as the device's target. Only the device gets
/// the download link.
async fn deploy_build(
    conn: &mut diesel::SqliteConnection,
    mqtt: &AsyncClient,
    user_id: &str,
    device_id: &str,
    build: &super::models::FirmwareBuild,
) -> Result<(), String> {
    let (Some(sha), Some(size)) = (build.sha256.clone(), build.size) else {
        return Err("build has no artifact".into());
    };
    let url = format!(
        "{}/firmware/{}/binary?token={}",
        firmware_base_url().trim_end_matches('/'),
        build.id,
        create_download_token(&build.id)
    );
    let expires = chrono::Utc::now().timestamp() + 3600;
    let signatures = super::signing::sign_manifest(&build.version, &url, &sha, i64::from(size), expires);
    let manifest = json!({
        "build_id": build.id, "version": build.version, "url": url,
        "sha256": sha, "size": size, "expires": expires,
        // The first key's for single-key firmware, and every key's.
        "signature": signatures.first().cloned().unwrap_or_default(), "signatures": signatures,
    });
    let topic = format!("home/{user_id}/devices/{device_id}/ota/cmd");
    mqtt.publish(&topic, QoS::AtLeastOnce, false, manifest.to_string().as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    db::set_target(conn, device_id, &build.version).ok();
    // Not the URL: its token downloads an image carrying the home's device login.
    db::insert_event(conn, device_id, user_id, &build.version, "triggered", None).ok();
    state::publish(conn, mqtt, user_id, device_id).await;
    Ok(())
}

// ── Status ─────────────────────────────────────────────────────────────────────

pub async fn ota_status_api(
    pool: web::Data<DbPool>,
    path: web::Path<String>,
    req: HttpRequest,
) -> HttpResponse {
    let device_id = path.into_inner();
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    // Firmware is for the owner and admins, like the rest of a device's page.
    if let Err(r) = home.require_manage() {
        return r;
    }
    if get_managed_device(conn, &device_id, &home.home_id)
        .ok()
        .flatten()
        .is_none()
    {
        return HttpResponse::NotFound().finish();
    }
    let fw = db::get_device_firmware(conn, &device_id).ok().flatten();
    let mut events = db::recent_events(conn, &device_id, 20).unwrap_or_default();
    // Older "triggered" events stored the tokened download URL.
    for e in &mut events {
        if e.detail.as_deref().is_some_and(|d| d.contains("token=")) {
            e.detail = None;
        }
    }
    HttpResponse::Ok().json(json!({ "firmware": fw, "events": events }))
}

// ── Firmware download ──────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct DownloadQuery {
    pub token: Option<String>,
}

pub async fn download_firmware_api(
    pool: web::Data<DbPool>,
    path: web::Path<String>,
    query: web::Query<DownloadQuery>,
) -> HttpResponse {
    let build_id = path.into_inner();
    if !build_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return HttpResponse::BadRequest().finish();
    }
    // Verify download token — prevents unauthenticated access to firmware binaries.
    let token = match &query.token {
        Some(t) => t,
        None => {
            return HttpResponse::Unauthorized().json(json!({"error": "missing download token"}));
        }
    };
    match verify_download_token(token) {
        Ok(token_build_id) if token_build_id == build_id => {}
        Ok(_) => {
            return HttpResponse::Forbidden().json(json!({"error": "token does not match build"}));
        }
        Err(e) => return HttpResponse::Unauthorized().json(json!({"error": e})),
    }
    // A compiled build's image is named after it; a generic one is the
    // release's shared file, which its row points at.
    let file = {
        let conn = &mut db_conn!(pool);
        db::get_build(conn, &build_id)
            .ok()
            .flatten()
            .and_then(|b| b.artifact_path)
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(firmware_dir()).join(format!("{}.bin", build_id)))
    };
    match std::fs::read(&file) {
        Ok(bytes) => HttpResponse::Ok()
            .content_type("application/octet-stream")
            .body(bytes),
        Err(_) => HttpResponse::NotFound().finish(),
    }
}

// ── Board ──────────────────────────────────────────────────────────────────────

fn board_json(b: &Board) -> Value {
    json!({
        "id": b.id, "label": b.label, "chip": b.chip,
        "usbNative": b.usb_native, "defaultLedPin": b.default_led_pin,
        // Only boards with a generic image can be updated (nothing is compiled).
        "supported": super::release::for_board(&b.id).is_some(),
    })
}

/// The board a device is on: chosen in the app, else a sold unit's own,
/// else the default. It picks the generic image an update sends.
fn device_board(conn: &mut diesel::SqliteConnection, device_id: &str) -> String {
    db::get_sketch(conn, device_id)
        .ok()
        .flatten()
        .map(|s| s.board)
        .unwrap_or_else(|| default_board(conn, device_id))
}

/// GET /devices/{id}/board
pub async fn get_board_api(pool: web::Data<DbPool>, path: web::Path<String>, req: HttpRequest) -> HttpResponse {
    let device_id = path.into_inner();
    let conn = &mut db_conn!(pool);
    let home = match require_home(&req, conn) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if let Err(r) = home.require_manage() {
        return r;
    }
    if get_managed_device(conn, &device_id, &home.home_id).ok().flatten().is_none() {
        return HttpResponse::NotFound().json(json!({"error": "device not found"}));
    }
    HttpResponse::Ok().json(json!({ "board": device_board(conn, &device_id) }))
}

#[derive(Deserialize)]
pub struct BoardBody {
    pub board: String,
}

/// PUT /devices/{id}/board — which board the device is, for its next update.
pub async fn set_board_api(
    pool: web::Data<DbPool>,
    body: web::Json<BoardBody>,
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
    if get_managed_device(conn, &device_id, &home.home_id).ok().flatten().is_none() {
        return HttpResponse::NotFound().json(json!({"error": "device not found"}));
    }
    if boards::get(&body.board).is_none() {
        return HttpResponse::BadRequest().json(json!({"error": "unknown board"}));
    }
    match db::set_board(conn, &device_id, &body.board) {
        Ok(()) => HttpResponse::Ok().json(json!({ "board": body.board })),
        Err(e) => {
            log::error!("[ota] set board device={device_id}: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

/// The settings document an update sends `device_id` (ota::settings), with
/// the home's current components. None if the device isn't in `home_id`.
pub fn device_settings(conn: &mut diesel::SqliteConnection, home_id: &str, device_id: &str) -> Option<Value> {
    let device = get_managed_device(conn, device_id, home_id).ok().flatten()?;
    let components = device_components(conn, &device, device_id, home_id);
    let unit = unit_or_none(conn, device_id);
    let cfg = build_config_json(&login_or_blank(conn, home_id, device_id), unit.as_ref(), &device, &components, "", "", "0.0.0");
    Some(super::settings::document(&cfg))
}

/// GET /boards — the boards devices can be on: those with a generic image.
/// The others can't be updated, so they aren't offered at all.
pub async fn boards_api() -> HttpResponse {
    let list: Vec<Value> = boards::all()
        .iter()
        .filter(|b| super::release::for_board(&b.id).is_some())
        .map(board_json)
        .collect();
    HttpResponse::Ok().json(json!({ "default": boards::default_id(), "boards": list }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_versions_read_as_dates_and_increase() {
        let v = default_version();
        let at = chrono::NaiveDateTime::parse_from_str(&v, "%Y.%m%d.%H%M%S")
            .unwrap_or_else(|e| panic!("{v}: {e}"));
        assert!((chrono::Utc::now().naive_utc() - at).num_seconds().abs() < 5, "{v}");
        // Fixed-width, zero-padded fields: a later build is also later as text.
        assert_eq!(v.len(), "2026.1021.170412".len());
    }

    #[test]
    fn only_esp32_app_images_are_accepted() {
        let mut image = vec![0u8; 64];
        image[0] = 0xE9;
        image[32..36].copy_from_slice(&0xABCD_5432u32.to_le_bytes());
        assert_eq!(image_problem(&image), None);
        // A bootloader (what a merged factory image starts with on C3/S3)
        // has the image magic but no app descriptor.
        let mut bootloader = vec![0xFFu8; 64];
        bootloader[0] = 0xE9;
        assert!(image_problem(&bootloader).is_some());
        assert!(image_problem(&[]).unwrap().contains("empty"));
        // An .elf starts with 0x7F 'E' 'L' 'F'; a zip with 'P' 'K'.
        assert!(image_problem(b"\x7fELF\x02\x01\x01\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0").is_some());
        assert!(image_problem(b"PK\x03\x04 a zip file, long enough to pass").is_some());
        assert!(image_problem(&[0xE9, 1, 2]).is_some(), "shorter than a header");
        let mut too_big = vec![0u8; MAX_IMAGE_BYTES + 1];
        too_big[0] = 0xE9;
        too_big[32..36].copy_from_slice(&0xABCD_5432u32.to_le_bytes());
        assert!(image_problem(&too_big).unwrap().contains("app slot"));
    }

}
