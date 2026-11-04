use actix_web::{HttpRequest, HttpResponse, web};
use rumqttc::{AsyncClient, QoS};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::Mutex;

use super::db;
use super::regions;
use super::sketch;
use super::state;
use super::workspace;
use super::{boards, boards::Board};
use crate::db::{DbPool, db_conn};
use crate::templates::db::{get_managed_device, list_components, list_devices_for_template};
use crate::templates::models::{ManagedDevice, TemplateComponent};
use crate::tokens::{create_download_token, verify_download_token};
use crate::users::models::User;
use crate::homes::require_home;

// Serialise concurrent firmware builds: only one pio invocation may write to the
// sketch directory at a time to avoid corrupting nexora_device.ino mid-compile.
static BUILD_LOCK: Mutex<()> = Mutex::new(());

/// Longest a single `pio run` may take before it is killed. Generous because a
/// host's first build downloads the ESP32 toolchain; a normal compile takes
/// well under two minutes.
const BUILD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15 * 60);
/// For a board's first build in its workspace: it downloads the toolchain and
/// rebuilds the board's ESP-IDF libraries (see workspace.rs).
const COLD_BUILD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60 * 60);

// ── env helpers ───────────────────────────────────────────────────────────────

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}
pub(crate) fn firmware_dir() -> String {
    env_or("NEXORA_FIRMWARE_DIR", "/tmp/nexora_ota")
}
fn firmware_src_dir() -> String {
    env_or("NEXORA_FIRMWARE_SRC_DIR", "../firmware")
}
fn firmware_base_url() -> String {
    env_or("NEXORA_FIRMWARE_BASE_URL", "https://127.0.0.1:8443")
}
fn device_broker() -> String {
    env_or("NEXORA_DEVICE_BROKER", crate::defaults::DEVICE_BROKER)
}
fn device_mqtt_port() -> u16 {
    env_or("NEXORA_DEVICE_MQTT_PORT", "8883")
        .parse()
        .unwrap_or(8883)
}
fn pio_bin() -> String {
    env_or("NEXORA_PIO", "pio")
}
fn status_led_pin() -> i64 {
    env_or("NEXORA_STATUS_LED_PIN", "-1").parse().unwrap_or(-1)
}
fn device_mqtt_tls() -> bool {
    env_or("NEXORA_DEVICE_MQTT_TLS", "true") != "false"
}

// ── Build: generate config from components + compile ───────────────────────────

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
    /// Compile the device's sketch even when a generic image would do: for
    /// moving a device off the owner's login (devices::migrate), which needs
    /// the new login compiled in. Never from a client.
    #[serde(skip)]
    pub force_compile: bool,
}

/// The home owner's account (firmware always carries the owner's MQTT login).
macro_rules! owner_of {
    ($home:expr, $conn:expr) => {
        match $home.owner($conn) {
            Ok(o) => o,
            Err(e) => {
                log::error!("[ota] home owner lookup failed: {e}");
                return HttpResponse::InternalServerError().finish();
            }
        }
    };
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
    let default_device_id = room_devices
        .first()
        .map(|d| d.id.clone())
        .unwrap_or_else(|| device.id.clone());
    components
        .into_iter()
        .filter(|c| {
            let assigned = serde_json::from_str::<Value>(&c.config)
                .ok()
                .and_then(|cfg| {
                    cfg.get("deviceId")
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                })
                .filter(|id| !id.is_empty() && room_devices.iter().any(|d| &d.id == id));
            match assigned {
                Some(id) => id == device_id,
                None => device_id == default_device_id,
            }
        })
        .collect()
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

fn current_cfg(
    conn: &mut diesel::SqliteConnection,
    user: &User,
    device: &ManagedDevice,
    device_id: &str,
) -> Value {
    let components = device_components(conn, device, device_id, &user.id);
    let unit = unit_or_none(conn, device_id);
    build_config_json(&login_or_blank(conn, &user.id, device_id), unit.as_ref(), device, &components, "", "", "0.0.0")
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

/// Builds `device_id`'s firmware (and with `deploy`, updates the device once
/// it compiles): for the app, and for moving older devices to their own login
/// (devices::migrate). The caller checks the right to.
pub async fn start_build(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    home_id: String,
    device_id: String,
    body: BuildBody,
) -> HttpResponse {
    // Gather everything from DB, then release the connection before spawning.
    let (source, benv, board_key, build_id, user_id, version) = {
        let conn = &mut db_conn!(pool);

        let device = match get_managed_device(conn, &device_id, &home_id) {
            Ok(Some(d)) => d,
            Ok(None) => return HttpResponse::NotFound().json(json!({"error": "device not found"})),
            Err(e) => {
                log::error!("{e}");
                return HttpResponse::InternalServerError().finish();
            }
        };
        let components = device_components(conn, &device, &device_id, &home_id);

        let version = body
            .version
            .clone()
            .unwrap_or_else(default_version);
        let wifi_ssid = body.wifi_ssid.clone().unwrap_or_default();
        let wifi_pass = body.wifi_pass.clone().unwrap_or_default();
        if wifi_ssid.is_empty() {
            log::info!(
                "[ota] build device={device_id}: no WiFi — device will use BLE provisioning on first boot"
            );
        }

        let owner = match crate::homes::db::get_user(conn, &home_id) {
            Ok(Some(o)) => o,
            Ok(None) => return HttpResponse::NotFound().json(json!({"error": "home not found"})),
            Err(e) => {
                log::error!("[ota] home owner lookup failed: {e}");
                return HttpResponse::InternalServerError().finish();
            }
        };

        let login = login_or_blank(conn, &owner.id, &device_id);
        let unit = unit_or_none(conn, &device_id);
        let cfg = build_config_json(
            &login,
            unit.as_ref(),
            &device,
            &components,
            &wifi_ssid,
            &wifi_pass,
            &version,
        );
        let comp_count = cfg["components"].as_array().map(|a| a.len()).unwrap_or(0);

        // Compile the device's stored, editable sketch, seeding one from the
        // current components if none exists yet. In a managed sketch, regions
        // the user never edited follow their components first (a new pin,
        // active-low, a part added or removed), or a change made in the
        // component editor would never reach the device; hand-edited regions
        // and all the user's own code are compiled exactly as saved.
        let stored = db::get_sketch(conn, &device_id).ok().flatten();
        // A unit we sold starts out on its own board.
        let board_id = stored
            .as_ref()
            .map(|s| s.board.clone())
            .or_else(|| unit.as_ref().map(|u| u.board.clone()))
            .unwrap_or_else(|| boards::default_id().to_string());
        let mode = stored
            .as_ref()
            .map(|s| s.mode.clone())
            .unwrap_or_else(|| "managed".to_string());

        let generated = sketch::generate_regions(&cfg);

        // The generic image for the board, with the settings over MQTT, unless
        // this device needs something only a compile can give it: code its
        // owner wrote or edited, or its own login (a pending move off the
        // owner's). Those still compile until the sketch editor goes.
        let hand_written = match &stored {
            Some(s) if s.mode == "managed" => {
                let base = db::sketch_base(s);
                !regions::sync_tracked(&s.source, &generated, sketch::is_structural, base.as_ref()).kept.is_empty()
            }
            Some(_) => true,
            None => false,
        };
        let moving_login = crate::devices::migrate::pending(conn, &device_id).unwrap_or(true);
        if !body.force_compile && !hand_written && !moving_login && generic_fits_server() {
            if let Some(image) = super::release::for_board(&board_id) {
                return deliver_generic(conn, mqtt.get_ref(), &home_id, &device_id, &board_id, &cfg, image, body.deploy).await;
            }
            log::info!("[ota] build device={device_id}: no generic image for board {board_id}; compiling");
        }

        let source = match stored {
            Some(s) if s.mode == "managed" => {
                let base = db::sketch_base(&s);
                let synced = regions::sync_tracked(&s.source, &generated, sketch::is_structural, base.as_ref());
                if !synced.kept.is_empty() {
                    log::info!("[ota] build device={device_id}: kept hand-edited regions {:?}", synced.kept);
                }
                if synced.source != s.source || base.as_ref() != Some(&synced.base) {
                    db::save_sketch(conn, &device_id, &board_id, &sketch::masked(&synced.source), &mode, &synced.base).ok();
                }
                synced.source
            }
            Some(s) => s.source,
            None => {
                let seeded = sketch::render(&cfg);
                db::save_sketch(conn, &device_id, &board_id, &seeded, "managed", &regions::baseline(&generated)).ok();
                seeded
            }
        };
        // Always the current login: a sketch saved before device logins
        // carries the owner's, which must not ship again.
        let source = regions::replace_region(&source, "identity", &sketch::identity_block(&cfg));
        // The image has to report this build's version, or a successful update
        // looks like a rollback (see db::record_report).
        let source = match sketch::stamp_version(&source, &version) {
            Some(s) => s,
            None => {
                log::warn!(
                    "[ota] build device={device_id}: sketch has no identity .fwVersion; \
                     v{version} won't be reported by the device"
                );
                source
            }
        };
        // The only place the real secrets go in: the copy handed to the
        // compiler, never stored or sent back. The identity region was just
        // regenerated, so both lines are there.
        let source = sketch::with_secrets(&source, [&login.secret, &login.lan_key]).unwrap_or(source);
        let board = boards::resolve(Some(&board_id));
        let (benv, board_key) = (board.pio_env.clone(), board.id.clone());
        log::info!(
            "[ota] build queued device={device_id} version={version} board={board_id} env={benv} mode={mode} components={comp_count}"
        );

        // One build or update per device at a time, whichever client starts it:
        // a second one would race the first to the device. Checked and claimed
        // in one write transaction so two simultaneous requests can't both pass.
        let claimed = conn.immediate_transaction(|conn| {
            let busy = state::current(conn, &device_id)?;
            if !busy.is_idle() {
                return Ok(Err(busy.phase));
            }
            db::create_build(conn, &home_id, &device_id, &version, Some(&board_id)).map(Ok)
        });
        let build = match claimed {
            Ok(Ok(b)) => b,
            Ok(Err(phase)) => {
                let error = if phase == "building" {
                    "a build is already running for this device"
                } else {
                    "this device is being updated"
                };
                return HttpResponse::Conflict().json(json!({ "error": error, "phase": phase }));
            }
            Err(e) => {
                log::error!("[ota] db create_build: {e}");
                return HttpResponse::InternalServerError().finish();
            }
        };
        state::publish(conn, mqtt.get_ref(), &home_id, &device_id).await;

        (source, benv, board_key, build.id, home_id.clone(), version)
    };

    // Spawn compile in the background; publish outcome via MQTT.
    let pool_bg = pool.clone();
    let mqtt_bg = mqtt.clone();
    let dev_id = device_id.clone();
    let bid = build_id.clone();
    let uid = user_id.clone();
    let deploy = body.deploy;

    tokio::spawn(async move {
        let topic = format!("home/{uid}/builds/{bid}");
        let fw_src = firmware_src_dir();
        let out_dir = firmware_dir();
        let pio = pio_bin();

        let pio_build_dir = pio_build_dir(&fw_src);
        let artifact = PathBuf::from(&out_dir).join(format!("{bid}.bin"));
        // No outer timeout: time spent queued behind another build is fine, and
        // run_build kills pio itself if the compile hangs.
        // Once it's this build's turn, record it: clients switch from
        // "queued" to "compiling" with a typical-duration estimate.
        let (start_pool, start_mqtt) = (pool_bg.clone(), mqtt_bg.clone());
        let (start_bid, start_uid, start_dev) = (bid.clone(), uid.clone(), dev_id.clone());
        let on_start = move || {
            if let Ok(mut c) = start_pool.get() {
                db::mark_build_started(&mut c, &start_bid).ok();
                state::try_publish(&mut c, &start_mqtt, &start_uid, &start_dev);
            }
        };
        let build_result = tokio::task::spawn_blocking(move || {
            let roots = workspace::Roots::from_env(&pio_build_dir);
            run_build(&source, &benv, &board_key, &fw_src, &roots, &pio, &artifact, BUILD_TIMEOUT, COLD_BUILD_TIMEOUT, on_start)
        })
        .await;

        macro_rules! fail {
            ($msg:expr, $log:expr) => {{
                log::error!("[ota] build FAILED device={dev_id} build={bid}: {}", $msg);
                if let Ok(mut c) = pool_bg.get() {
                    db::finish_build(&mut c, &bid, "failed", None, None, None, Some($log)).ok();
                    state::publish(&mut c, &mqtt_bg, &uid, &dev_id).await;
                }
                let payload = json!({"status":"failed","error":$msg}).to_string();
                mqtt_bg.publish(&topic, QoS::AtMostOnce, false, payload.into_bytes()).await.ok();
                return;
            }};
        }

        let (success, logs, artifact) = match build_result {
            Err(e) => {
                let m = format!("build task panicked: {e}");
                fail!(m, "panic");
            }
            Ok(r) => r,
        };

        if !success {
            let tail: String = logs
                .lines()
                .rev()
                .take(40)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            log::error!("[ota] compile FAILED device={dev_id} build={bid}\n{tail}");
            if let Ok(mut c) = pool_bg.get() {
                db::finish_build(&mut c, &bid, "failed", None, None, None, Some(&logs)).ok();
                state::publish(&mut c, &mqtt_bg, &uid, &dev_id).await;
            }
            let payload = json!({"status":"failed","error":"compile error","log":tail}).to_string();
            mqtt_bg
                .publish(&topic, QoS::AtMostOnce, false, payload.into_bytes())
                .await
                .ok();
            return;
        }

        log::info!("[ota] compile succeeded device={dev_id} build={bid}");

        let data = match std::fs::read(&artifact) {
            Ok(d) => d,
            Err(_) => {
                fail!("artifact missing", "artifact missing");
            }
        };
        let sha = format!("{:x}", Sha256::digest(&data));
        let size = data.len() as i32;

        let artifact_str = artifact.to_string_lossy().to_string();

        let mut deployed = false;
        if let Ok(mut c) = pool_bg.get() {
            db::finish_build(
                &mut c,
                &bid,
                "success",
                Some(&sha),
                Some(size),
                Some(&artifact_str),
                Some(&logs),
            )
            .ok();
            if deploy {
                match db::get_build(&mut c, &bid).ok().flatten() {
                    Some(build) => match deploy_build(&mut c, &mqtt_bg, &uid, &dev_id, &build).await {
                        Ok(_) => deployed = true,
                        Err(e) => log::error!("[ota] deploy after build failed device={dev_id}: {e}"),
                    },
                    None => log::error!("[ota] build {bid} vanished before deploy"),
                }
            }
            if !deployed {
                state::publish(&mut c, &mqtt_bg, &uid, &dev_id).await;
            }
        }

        let payload = json!({
            "status": "success",
            "build_id": bid,
            "version": version,
            "sha256": sha,
            "size": size,
            "deployed": deployed,
        })
        .to_string();
        mqtt_bg
            .publish(&topic, QoS::AtMostOnce, false, payload.into_bytes())
            .await
            .ok();
    });

    HttpResponse::Ok().json(json!({ "build_id": build_id, "status": "building" }))
}

/// Whether this server's devices can run the generic image. It trusts only
/// our pinned roots for TLS (firmware/sketch/nexora_roots.h), like the units we
/// sell, so a server whose device broker is some other one keeps compiling.
fn generic_fits_server() -> bool {
    !device_mqtt_tls() || device_broker() == crate::defaults::DEVICE_BROKER
}

/// Updates a device without compiling: sends its settings, and the current
/// generic image for its board if it isn't already running it. The response
/// and the `builds/<id>` message are the same a compile gives, so clients
/// follow it the same way; `settingsOnly` says no firmware was sent.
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
) -> HttpResponse {
    let doc = super::settings::document(cfg);
    if let Err(e) = super::settings::payload(&doc) {
        return HttpResponse::BadRequest().json(json!({ "error": e }));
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
        Ok(Err(phase)) => {
            let error = if phase == "building" {
                "a build is already running for this device"
            } else {
                "this device is being updated"
            };
            return HttpResponse::Conflict().json(json!({ "error": error, "phase": phase }));
        }
        Err(e) => {
            log::error!("[ota] generic build row device={device_id}: {e}");
            return HttpResponse::InternalServerError().finish();
        }
    };

    // Settings first: a device updated from a compiled sketch boots the
    // generic image with nothing registered, and takes them from here.
    let rev = match super::settings::publish(mqtt, home_id, device_id, &doc).await {
        Ok(r) => r,
        Err(e) => {
            log::error!("[ota] settings publish device={device_id}: {e}");
            return HttpResponse::InternalServerError().json(json!({ "error": "could not send the settings" }));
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

    // A settings-only update has no build row; the id only pairs this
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
    HttpResponse::Ok().json(json!({
        "build_id": build_id,
        "status": "building",
        "settingsOnly": build.is_none(),
    }))
}

fn pio_build_dir(fw_src: &str) -> String {
    std::env::var("PLATFORMIO_BUILD_DIR").unwrap_or_else(|_| {
        PathBuf::from(fw_src)
            .join(".pio")
            .join("build")
            .to_string_lossy()
            .to_string()
    })
}

// Compile a concrete sketch `source` for PlatformIO env `benv` (of boards.json
// board `board`) and move the resulting image to `artifact`. `on_start` runs
// once the build holds the lock (it may have queued behind others). Returns
// (success, logs, artifact).
//
// Builds for one board share its workspace's sketch file (workspace.rs) and
// every build shares one PlatformIO output directory, so the image has to be
// moved out while BUILD_LOCK is still held — otherwise a second build can
// overwrite firmware.bin before this one collects it, and this build would be
// recorded (and flashed) with the other device's image.
#[allow(clippy::too_many_arguments)]
fn run_build(
    source: &str,
    benv: &str,
    board: &str,
    fw_src: &str,
    roots: &workspace::Roots,
    pio: &str,
    artifact: &std::path::Path,
    timeout: std::time::Duration,
    cold_timeout: std::time::Duration,
    on_start: impl FnOnce(),
) -> (bool, String, PathBuf) {
    let proto_dir = PathBuf::from(fw_src).join("protocols");

    if let Some(dir) = artifact.parent() {
        std::fs::create_dir_all(dir).ok();
    }

    let _guard = BUILD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    on_start();

    let ws = match workspace::workspace(fw_src, roots, board) {
        Ok(ws) => ws,
        Err(e) => return (false, format!("cannot prepare the {board} workspace: {e}"), PathBuf::new()),
    };
    let sketch_dir = ws.project.join("sketch");
    let sketch_path = sketch_dir.join("nexora_device.ino");
    let timeout = if ws.is_cold() { cold_timeout } else { timeout };

    // Write the exact source we intend to flash.
    if let Err(e) = std::fs::write(&sketch_path, source) {
        return (false, format!("cannot write sketch: {e}"), PathBuf::new());
    }

    // Stage NexoraAuxCloud.cpp next to the sketch when the source references it.
    let aux_staged = if source.contains("NexoraAuxCloud.h") {
        let src = proto_dir.join("NexoraAuxCloud.cpp");
        let dst = sketch_dir.join("NexoraAuxCloud.cpp");
        if src.exists() {
            std::fs::copy(&src, &dst).ok();
            Some(dst)
        } else {
            log::warn!("[ota] NexoraAuxCloud.cpp not found at {}", src.display());
            None
        }
    } else {
        None
    };

    log::info!("[ota] running: {pio} run -e {benv} in {}", ws.project.display());
    let make = || {
        let mut cmd = std::process::Command::new(pio);
        cmd.args(["run", "-e", benv])
            .current_dir(&ws.project)
            .env("PLATFORMIO_BUILD_DIR", &ws.build)
            .env("PLATFORMIO_CORE_DIR", &ws.core);
        cmd
    };
    let result = workspace::run_pio(make, timeout, run_with_timeout);

    // Clean up staged protocol file regardless of outcome.
    if let Some(p) = aux_staged {
        std::fs::remove_file(p).ok();
    }

    let (ok, logs) = match result {
        Ok(r) => r,
        Err(e) => return (false, format!("cannot run pio: {e}"), PathBuf::new()),
    };
    if !ok {
        return (false, logs, PathBuf::new());
    }

    let bin_src = ws.build.join(benv).join("firmware.bin");
    // rename is atomic on one filesystem; fall back to copy across mounts.
    let moved = std::fs::rename(&bin_src, artifact).is_ok()
        || (std::fs::copy(&bin_src, artifact).is_ok() && std::fs::remove_file(&bin_src).is_ok());
    if !moved {
        return (false, format!("{logs}\ncannot collect firmware.bin"), PathBuf::new());
    }
    (true, logs, artifact.to_path_buf())
}

/// Builds a blank sketch for each board in `NEXORA_PIO_WARMUP` (comma
/// separated boards.json ids), in the background, so the first real build
/// after a deploy doesn't download the toolchain and rebuild the board's
/// libraries (workspace.rs). Real builds queue behind it like behind any
/// other. Unset: nothing.
pub fn spawn_warm_up() {
    let boards_to_warm: Vec<String> = env_or("NEXORA_PIO_WARMUP", "")
        .split(',')
        .map(|b| b.trim().to_string())
        .filter(|b| !b.is_empty())
        .collect();
    if boards_to_warm.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        let (fw_src, pio) = (firmware_src_dir(), pio_bin());
        let build_dir = pio_build_dir(&fw_src);
        let roots = workspace::Roots::from_env(&build_dir);
        let cfg = json!({ "deviceId": "warm-up", "userId": "warm-up", "fwVersion": "0.0.0", "components": [] });
        let source = sketch::render(&cfg);
        for id in boards_to_warm {
            let board = boards::resolve(Some(&id));
            if board.id != id {
                log::warn!("[ota] warm-up: unknown board {id}");
                continue;
            }
            let artifact = std::env::temp_dir().join(format!("nexora-warm-up-{id}.bin"));
            let started = std::time::Instant::now();
            log::info!("[ota] warm-up: building {id}");
            let (ok, logs, _) = run_build(
                &source, &board.pio_env, &board.id, &fw_src, &roots, &pio, &artifact,
                COLD_BUILD_TIMEOUT, COLD_BUILD_TIMEOUT, || {},
            );
            std::fs::remove_file(&artifact).ok();
            if ok {
                log::info!("[ota] warm-up: {id} ready in {}s", started.elapsed().as_secs());
            } else {
                let tail: Vec<&str> = logs.lines().rev().take(20).collect();
                log::error!("[ota] warm-up: {id} failed:\n{}", tail.into_iter().rev().collect::<Vec<_>>().join("\n"));
            }
        }
    });
}

/// Builds a product's factory images (bootloader, partitions, app) into `out`
/// with the unit's pins, for the admin panel to flash over USB. Waits its turn
/// behind other builds. The server's broker settings go in too, so a unit
/// made against a test server talks to that server. `Err` is the log's tail.
pub(crate) fn build_product_images(env: &str, board: &str, pins: &[(&str, i64)], out: &std::path::Path) -> Result<(), String> {
    let fw_src = firmware_src_dir();
    let build_dir = pio_build_dir(&fw_src);
    let mut flags: Vec<String> = pins.iter().map(|(name, pin)| format!("-D{name}={pin}")).collect();
    flags.push(format!("-DNEXORA_PRODUCT_BROKER=\\\"{}\\\"", device_broker()));
    flags.push(format!("-DNEXORA_PRODUCT_MQTT_PORT={}", device_mqtt_port()));
    let _guard = BUILD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let ws = workspace::workspace(&fw_src, &workspace::Roots::from_env(&build_dir), board)
        .map_err(|e| format!("cannot prepare the {board} workspace: {e}"))?;
    let timeout = if ws.is_cold() { COLD_BUILD_TIMEOUT } else { BUILD_TIMEOUT };
    log::info!("[factory] building {env} with {}", flags.join(" "));
    let make = || {
        let mut cmd = std::process::Command::new(pio_bin());
        cmd.args(["run", "-e", env])
            .current_dir(&ws.project)
            .env("PLATFORMIO_BUILD_DIR", &ws.build)
            .env("PLATFORMIO_CORE_DIR", &ws.core)
            .env("PLATFORMIO_BUILD_FLAGS", flags.join(" "));
        cmd
    };
    let (ok, logs) = workspace::run_pio(make, timeout, run_with_timeout).map_err(|e| format!("cannot run pio: {e}"))?;
    if !ok {
        let tail: Vec<&str> = logs.lines().rev().take(40).collect();
        return Err(tail.into_iter().rev().collect::<Vec<_>>().join("\n"));
    }
    std::fs::create_dir_all(out).map_err(|e| e.to_string())?;
    for part in ["bootloader.bin", "partitions.bin", "firmware.bin"] {
        std::fs::copy(ws.build.join(env).join(part), out.join(part))
            .map_err(|e| format!("cannot collect {part}: {e}"))?;
    }
    Ok(())
}

/// Runs `cmd` to completion, or kills it (and everything it started) once
/// `timeout` passes. Returns (succeeded, stdout + stderr).
fn run_with_timeout(
    mut cmd: std::process::Command,
    timeout: std::time::Duration,
) -> std::io::Result<(bool, String)> {
    use std::io::Read;
    use std::os::unix::process::CommandExt;
    use std::process::Stdio;

    // Own process group, so a timeout can kill pio's compiler children too.
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0)
        .spawn()?;
    // Drain both pipes on their own threads; a full pipe would block pio.
    let drain = |mut r: Box<dyn Read + Send>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            r.read_to_end(&mut buf).ok();
            buf
        })
    };
    let out = drain(Box::new(child.stdout.take().expect("piped stdout")));
    let err = drain(Box::new(child.stderr.take().expect("piped stderr")));

    let deadline = std::time::Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break Some(status);
        }
        if std::time::Instant::now() >= deadline {
            // Signal the whole group (negative pid). Done via libc rather than
            // the kill binary, which slim runtime images don't include.
            // SAFETY: plain syscall; the group was created for this child.
            unsafe { libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL) };
            child.kill().ok();
            child.wait().ok();
            break None;
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    };

    let mut logs = String::from_utf8_lossy(&out.join().unwrap_or_default()).into_owned();
    logs.push_str(&String::from_utf8_lossy(&err.join().unwrap_or_default()));
    match status {
        Some(s) => Ok((s.success(), logs)),
        None => {
            logs.push_str(&format!("\nbuild killed: no result after {}s", timeout.as_secs()));
            Ok((false, logs))
        }
    }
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
    let manifest = json!({
        "build_id": build.id, "version": build.version, "url": url,
        "sha256": sha, "size": size, "signature": "", "expires": expires,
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

// ── Editable sketch API ────────────────────────────────────────────────────────

fn board_json(b: &Board) -> Value {
    json!({
        "id": b.id, "label": b.label, "chip": b.chip,
        "usbNative": b.usb_native, "defaultLedPin": b.default_led_pin,
    })
}

/// GET /devices/{id}/sketch — the device's editable source (seeded on first read).
pub async fn get_sketch_api(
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
    if let Err(r) = home.require_manage() {
        return r;
    }
    let device = match get_managed_device(conn, &device_id, &home.home_id) {
        Ok(Some(d)) => d,
        Ok(None) => return HttpResponse::NotFound().json(json!({"error": "device not found"})),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
    };

    let sketch = match db::get_sketch(conn, &device_id) {
        Ok(Some(s)) => s,
        Ok(None) => {
            // Seed a fresh managed sketch from the current components.
            let owner = owner_of!(home, conn);
            let cfg = current_cfg(conn, &owner, &device, &device_id);
            let source = sketch::render(&cfg);
            let base = regions::baseline(&sketch::generate_regions(&cfg));
            let board = default_board(conn, &device_id);
            match db::save_sketch(conn, &device_id, &board, &source, "managed", &base) {
                Ok(s) => s,
                Err(e) => {
                    log::error!("[ota] seed sketch: {e}");
                    return HttpResponse::InternalServerError().finish();
                }
            }
        }
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
    };

    HttpResponse::Ok().json(json!({
        "source": sketch::masked(&sketch.source),
        "board": sketch.board,
        "mode": sketch.mode,
        "managed_regions": regions::managed_ids(&sketch.source),
    }))
}

#[derive(Deserialize)]
pub struct SaveSketchBody {
    pub source: String,
}

/// PUT /devices/{id}/sketch — save user-edited source.
pub async fn save_sketch_api(
    pool: web::Data<DbPool>,
    body: web::Json<SaveSketchBody>,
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
    let Some(device) = get_managed_device(conn, &device_id, &home.home_id).ok().flatten() else {
        return HttpResponse::NotFound().json(json!({"error": "device not found"}));
    };
    if let Err(e) = regions::validate_balanced(&body.source) {
        return HttpResponse::BadRequest().json(json!({"error": e}));
    }
    // Preserve the existing board/mode; only the source changes.
    let stored = db::get_sketch(conn, &device_id).ok().flatten();
    let (board, mode) = stored
        .as_ref()
        .map(|s| (s.board.clone(), s.mode.clone()))
        .unwrap_or_else(|| (default_board(conn, &device_id), "managed".to_string()));
    // Regions the user changed by hand are theirs from now on; ones in step
    // with their components keep following them (see the build).
    let owner = owner_of!(home, conn);
    let generated = sketch::generate_regions(&current_cfg(conn, &owner, &device, &device_id));
    // Whatever the editor sent (a pasted secret, say), the stored copy is masked.
    let source = sketch::masked(&body.source);
    let base = regions::baseline_after_save(
        stored.as_ref().map_or("", |s| s.source.as_str()),
        &source,
        &generated,
        stored.as_ref().and_then(db::sketch_base).as_ref(),
    );
    match db::save_sketch(conn, &device_id, &board, &source, &mode, &base) {
        Ok(_) => HttpResponse::Ok().json(json!({"ok": true})),
        Err(e) => {
            log::error!("[ota] save sketch: {e}");
            HttpResponse::InternalServerError().finish()
        }
    }
}

/// POST /devices/{id}/sketch/merge-preview — merge current component regions into
/// the stored source and return the result WITHOUT saving (editor "sync" preview).
pub async fn merge_preview_api(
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
    if let Err(r) = home.require_manage() {
        return r;
    }
    let device = match get_managed_device(conn, &device_id, &home.home_id) {
        Ok(Some(d)) => d,
        Ok(None) => return HttpResponse::NotFound().json(json!({"error": "device not found"})),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
    };
    let owner = owner_of!(home, conn);
    let cfg = current_cfg(conn, &owner, &device, &device_id);
    let stored = db::get_sketch(conn, &device_id).ok().flatten();
    let current = stored.as_ref().map_or_else(|| sketch::render(&cfg), |s| sketch::masked(&s.source));
    let synced = regions::sync_tracked(
        &current,
        &sketch::generate_regions(&cfg),
        sketch::is_structural,
        stored.as_ref().and_then(db::sketch_base).as_ref(),
    );
    // `kept`: regions left as the user edited them instead of regenerated.
    HttpResponse::Ok().json(json!({ "source": synced.source, "changed": synced.source != current, "kept": synced.kept }))
}

#[derive(Deserialize)]
pub struct SketchSettingsBody {
    pub board: Option<String>,
    pub mode: Option<String>,
}

/// POST /devices/{id}/sketch/settings — set board and/or merge mode.
pub async fn sketch_settings_api(
    pool: web::Data<DbPool>,
    body: web::Json<SketchSettingsBody>,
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
    let device = match get_managed_device(conn, &device_id, &home.home_id) {
        Ok(Some(d)) => d,
        Ok(None) => return HttpResponse::NotFound().json(json!({"error": "device not found"})),
        Err(e) => {
            log::error!("{e}");
            return HttpResponse::InternalServerError().finish();
        }
    };
    // Ensure a row exists to update.
    if db::get_sketch(conn, &device_id).ok().flatten().is_none() {
        let owner = owner_of!(home, conn);
        let cfg = current_cfg(conn, &owner, &device, &device_id);
        let board = default_board(conn, &device_id);
        let base = regions::baseline(&sketch::generate_regions(&cfg));
        db::save_sketch(conn, &device_id, &board, &sketch::render(&cfg), "managed", &base).ok();
    }
    if let Some(board) = &body.board {
        if boards::get(board).is_none() {
            return HttpResponse::BadRequest().json(json!({"error": "unknown board"}));
        }
        db::set_sketch_board(conn, &device_id, board).ok();
    }
    if let Some(mode) = &body.mode {
        if mode != "managed" && mode != "custom" {
            return HttpResponse::BadRequest().json(json!({"error": "mode must be managed|custom"}));
        }
        db::set_sketch_mode(conn, &device_id, mode).ok();
    }
    HttpResponse::Ok().json(json!({"ok": true}))
}

/// GET /boards — the supported board registry for UI selectors.
pub async fn boards_api() -> HttpResponse {
    let list: Vec<Value> = boards::all().iter().map(board_json).collect();
    HttpResponse::Ok().json(json!({ "default": boards::default_id(), "boards": list }))
}

#[cfg(test)]
mod tests {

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

    use super::*;

    /// A stand-in for `pio run` that "compiles" by copying the sketch to the
    /// env's firmware.bin after a short delay, so concurrent builds overlap.
    fn fake_pio(dir: &std::path::Path) -> String {
        let path = dir.join("fake-pio");
        std::fs::write(
            &path,
            "#!/bin/sh\nsleep 0.05\nmkdir -p \"$PLATFORMIO_BUILD_DIR/$3\"\n\
             cp sketch/nexora_device.ino \"$PLATFORMIO_BUILD_DIR/$3/firmware.bin\"\n",
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path.to_string_lossy().to_string()
    }

    #[test]
    fn concurrent_builds_each_get_their_own_image() {
        let root = std::env::temp_dir().join(format!("nexora-build-{}", uuid::Uuid::new_v4()));
        let fw_src = root.join("fw");
        std::fs::create_dir_all(fw_src.join("sketch")).unwrap();
        let pio = fake_pio(&root);
        let fw_src = fw_src.to_string_lossy().to_string();
        let build_dir = root.join("pio_build").to_string_lossy().to_string();
        let roots = workspace::Roots { projects: root.join("ws"), cores: root.join("core"), builds: root.join("pio_build") };
        let out = root.join("out");

        let handles: Vec<_> = (0..8)
            .map(|i| {
                let (fw_src, build_dir, pio, roots) = (fw_src.clone(), build_dir.clone(), pio.clone(), roots.clone());
                let artifact = out.join(format!("build-{i}.bin"));
                std::thread::spawn(move || {
                    let source = format!("// device {i}\n");
                    let (ok, logs, path) = run_build(
                        &source, "c3_supermini", "c3_supermini", &fw_src, &roots, &pio, &artifact, BUILD_TIMEOUT, BUILD_TIMEOUT, || {},
                    );
                    assert!(ok, "build {i} failed: {logs}");
                    (i, std::fs::read_to_string(path).unwrap())
                })
            })
            .collect();

        for h in handles {
            let (i, image) = h.join().unwrap();
            assert_eq!(image, format!("// device {i}\n"), "build {i} got another build's image");
        }
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_failed_compile_produces_no_artifact() {
        let root = std::env::temp_dir().join(format!("nexora-build-{}", uuid::Uuid::new_v4()));
        let fw_src = root.join("fw");
        std::fs::create_dir_all(fw_src.join("sketch")).unwrap();
        let artifact = root.join("out").join("b.bin");
        let roots = workspace::Roots { projects: root.join("ws"), cores: root.join("core"), builds: root.join("pio_build") };
        let (ok, _, _) = run_build(
            "x",
            "c3_supermini",
            "c3_supermini",
            &fw_src.to_string_lossy(),
            &roots,
            "false",
            &artifact,
            BUILD_TIMEOUT,
            BUILD_TIMEOUT,
            || {},
        );
        assert!(!ok);
        assert!(!artifact.exists());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_hung_build_is_killed_with_its_children_and_frees_the_queue() {
        let root = std::env::temp_dir().join(format!("nexora-build-{}", uuid::Uuid::new_v4()));
        let fw_src = root.join("fw");
        std::fs::create_dir_all(fw_src.join("sketch")).unwrap();
        let marker = root.join("child-survived");
        let hung = root.join("hung-pio");
        std::fs::write(
            &hung,
            format!("#!/bin/sh\n(sleep 3; touch {}) &\nsleep 60\n", marker.display()),
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hung, std::fs::Permissions::from_mode(0o755)).unwrap();
        let fw = fw_src.to_string_lossy().to_string();
        let build_dir = root.join("pio_build").to_string_lossy().to_string();
        let roots = workspace::Roots { projects: root.join("ws"), cores: root.join("core"), builds: root.join("pio_build") };
        let one_sec = std::time::Duration::from_secs(1);

        let started = std::time::Instant::now();
        let (ok, logs, _) = run_build(
            "x",
            "c3_supermini",
            "c3_supermini",
            &fw,
            &roots,
            &hung.to_string_lossy(),
            &root.join("out/a.bin"),
            one_sec,
            one_sec,
            || {},
        );
        assert!(!ok);
        assert!(logs.contains("build killed"), "logs: {logs}");
        assert!(started.elapsed() < std::time::Duration::from_secs(3));

        // The lock is free: the next build runs immediately and succeeds.
        let (ok, logs, _) = run_build(
            "// next\n",
            "c3_supermini",
            "c3_supermini",
            &fw,
            &roots,
            &fake_pio(&root),
            &root.join("out/b.bin"),
            BUILD_TIMEOUT,
            BUILD_TIMEOUT,
            || {},
        );
        assert!(ok, "{logs}");

        std::thread::sleep(std::time::Duration::from_secs(4));
        assert!(!marker.exists(), "pio's child process outlived the kill");
        std::fs::remove_dir_all(root).ok();
    }
}
