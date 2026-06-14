use actix_web::{web, HttpRequest, HttpResponse};
use rumqttc::{AsyncClient, QoS};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

use crate::db::DbPool;
use crate::templates::db::{get_managed_device, list_components};
use crate::templates::models::{ManagedDevice, TemplateComponent};
use crate::users::require_auth;
use crate::users::models::User;
use super::db;

// ── env helpers ───────────────────────────────────────────────────────────────

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}
fn build_script() -> String { env_or("NEXORA_BUILD_SCRIPT", "../firmware/build/build_local.py") }
fn firmware_dir() -> String { env_or("NEXORA_FIRMWARE_DIR", "/tmp/nexora_ota") }
fn firmware_base_url() -> String { env_or("NEXORA_FIRMWARE_BASE_URL", "https://127.0.0.1:8443") }
fn device_broker() -> String { env_or("NEXORA_DEVICE_BROKER", "iot.trackbudget.app") }
fn device_mqtt_port() -> u16 { env_or("NEXORA_DEVICE_MQTT_PORT", "8883").parse().unwrap_or(8883) }
fn build_env() -> String { env_or("NEXORA_BUILD_ENV", "c3_supermini") }
fn status_led_pin() -> i64 { env_or("NEXORA_STATUS_LED_PIN", "-1").parse().unwrap_or(-1) }
fn device_mqtt_tls() -> bool { env_or("NEXORA_DEVICE_MQTT_TLS", "true") != "false" }

// ── Build: generate config from components + compile ───────────────────────────

#[derive(Deserialize)]
pub struct BuildBody {
    pub wifi_ssid: String,
    pub wifi_pass: String,
    pub version: Option<String>,
}

/// Turn the device's components into the build config build_local.py expects.
/// Components without a `pin` in their config are skipped (nothing to drive).
fn build_config_json(
    user: &User,
    device: &ManagedDevice,
    components: &[TemplateComponent],
    wifi_ssid: &str,
    wifi_pass: &str,
    version: &str,
) -> Value {
    let mut comps = Vec::new();
    for c in components {
        let cfg: Value = serde_json::from_str(&c.config).unwrap_or(json!({}));
        let pin = cfg.get("pin").and_then(|p| p.as_i64());
        let Some(pin) = pin else { continue };
        let mut entry = json!({ "type": c.component_type, "key": c.topic_suffix, "pin": pin });
        if c.component_type == "toggle" {
            entry["activeLow"] = json!(cfg.get("activeLow").and_then(|b| b.as_bool()).unwrap_or(false));
        }
        if c.component_type == "sensor" || c.component_type == "gauge" {
            entry["sensorType"] = json!(cfg.get("sensorType").and_then(|s| s.as_str()).unwrap_or("analog"));
        }
        comps.push(entry);
    }

    json!({
        "wifiSsid": wifi_ssid,
        "wifiPass": wifi_pass,
        "broker": device_broker(),
        "mqttPort": device_mqtt_port(),
        "userId": user.id,
        "mqttSecret": user.mqtt_secret,
        "deviceId": device.id,
        "fwVersion": version,
        "mqttTls": device_mqtt_tls(),
        "statusLedPin": status_led_pin(),
        "statusLedActiveLow": true,
        "components": comps,
    })
}

pub async fn build_firmware_api(
    pool: web::Data<DbPool>,
    body: web::Json<BuildBody>,
    path: web::Path<String>,
    req: HttpRequest,
) -> HttpResponse {
    let device_id = path.into_inner();
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) { Ok(u) => u, Err(r) => return r };

    let device = match get_managed_device(conn, &device_id, &user.id) {
        Ok(Some(d)) => d,
        Ok(None) => return HttpResponse::NotFound().json(json!({"error": "device not found"})),
        Err(e) => { log::error!("{e}"); return HttpResponse::InternalServerError().finish(); }
    };
    let components = list_components(conn, &device.template_id).unwrap_or_default();

    let version = body.version.clone().unwrap_or_else(|| {
        format!("0.0.{}", chrono::Utc::now().timestamp() % 100000)
    });

    let cfg = build_config_json(&user, &device, &components, &body.wifi_ssid, &body.wifi_pass, &version);

    let build = match db::create_build(conn, &user.id, &device_id, &version) {
        Ok(b) => b,
        Err(e) => { log::error!("{e}"); return HttpResponse::InternalServerError().finish(); }
    };

    // Write the build config to a temp file and invoke the (local) build service.
    let out_dir = firmware_dir();
    std::fs::create_dir_all(&out_dir).ok();
    let cfg_path = PathBuf::from(&out_dir).join(format!("{}.config.json", build.id));
    if std::fs::write(&cfg_path, serde_json::to_vec_pretty(&cfg).unwrap()).is_err() {
        return HttpResponse::InternalServerError().json(json!({"error": "cannot write build config"}));
    }

    let python = env_or("NEXORA_PYTHON", "python3");
    let script = build_script();
    let benv = build_env();
    let out_dir_c = out_dir.clone();
    let cfg_path_c = cfg_path.clone();
    let python_c = python.clone();
    let output = tokio::task::spawn_blocking(move || {
        std::process::Command::new(&python_c)
            .arg(&script)
            .arg("--config").arg(&cfg_path_c)
            .arg("--out").arg(&out_dir_c)
            .arg("--env").arg(&benv)
            .output()
    }).await;

    let output = match output {
        Ok(Ok(o)) => o,
        Ok(Err(e)) => {
            let msg = format!("could not run build: {e} (python='{}', script='{}')", python, build_script());
            log::error!("{msg}");
            db::finish_build(conn, &build.id, "failed", None, None, None, Some(&msg)).ok();
            return HttpResponse::InternalServerError().json(json!({"error": msg}));
        }
        Err(e) => {
            let msg = format!("build task failed: {e}");
            log::error!("{msg}");
            db::finish_build(conn, &build.id, "failed", None, None, None, Some(&msg)).ok();
            return HttpResponse::InternalServerError().json(json!({"error": msg}));
        }
    };

    let logs = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    if !output.status.success() {
        db::finish_build(conn, &build.id, "failed", None, None, None, Some(&logs)).ok();
        return HttpResponse::UnprocessableEntity().json(json!({"error": "build failed", "log": logs}));
    }

    // build_local.py wrote firmware.bin + build.json to out_dir. Read + rename per build.
    let meta: Value = std::fs::read_to_string(PathBuf::from(&out_dir).join("build.json"))
        .ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(json!({}));
    let sha = meta.get("sha256").and_then(|v| v.as_str()).map(str::to_string);
    let size = meta.get("size").and_then(|v| v.as_i64()).map(|n| n as i32);

    let artifact = PathBuf::from(&out_dir).join(format!("{}.bin", build.id));
    if std::fs::rename(PathBuf::from(&out_dir).join("firmware.bin"), &artifact).is_err() {
        db::finish_build(conn, &build.id, "failed", None, None, None, Some("artifact missing")).ok();
        return HttpResponse::InternalServerError().json(json!({"error": "artifact missing"}));
    }
    let artifact_str = artifact.to_string_lossy().to_string();

    db::finish_build(conn, &build.id, "success", sha.as_deref(), size, Some(&artifact_str), Some(&logs)).ok();

    HttpResponse::Ok().json(json!({
        "build_id": build.id, "version": version, "sha256": sha, "size": size,
        "components": cfg["components"],
    }))
}

// ── Upload: register a pre-built .bin as a build (no compiler needed) ──────────

#[derive(Deserialize)]
pub struct UploadQuery {
    pub version: Option<String>,
}

/// Accept a raw firmware .bin (Content-Type: application/octet-stream) and store
/// it as a successful build. Lets you OTA-test without the on-device build service
/// (e.g. the dockerized dev backend has no toolchain — build the .bin with `pio`
/// on the host, upload it here, then trigger).
pub async fn upload_firmware_api(
    pool: web::Data<DbPool>,
    body: web::Bytes,
    q: web::Query<UploadQuery>,
    path: web::Path<String>,
    req: HttpRequest,
) -> HttpResponse {
    let device_id = path.into_inner();
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) { Ok(u) => u, Err(r) => return r };
    if get_managed_device(conn, &device_id, &user.id).ok().flatten().is_none() {
        return HttpResponse::NotFound().json(json!({"error": "device not found"}));
    }
    if body.is_empty() {
        return HttpResponse::BadRequest().json(json!({"error": "empty firmware body"}));
    }

    let version = q.version.clone().unwrap_or_else(|| {
        format!("0.0.{}", chrono::Utc::now().timestamp() % 100000)
    });
    let build = match db::create_build(conn, &user.id, &device_id, &version) {
        Ok(b) => b,
        Err(e) => { log::error!("{e}"); return HttpResponse::InternalServerError().finish(); }
    };

    let out_dir = firmware_dir();
    std::fs::create_dir_all(&out_dir).ok();
    let artifact = PathBuf::from(&out_dir).join(format!("{}.bin", build.id));
    if std::fs::write(&artifact, &body).is_err() {
        db::finish_build(conn, &build.id, "failed", None, None, None, Some("write failed")).ok();
        return HttpResponse::InternalServerError().json(json!({"error": "cannot store firmware"}));
    }

    let sha = format!("{:x}", Sha256::digest(&body));
    let size = body.len() as i32;
    let artifact_str = artifact.to_string_lossy().to_string();
    db::finish_build(conn, &build.id, "success", Some(&sha), Some(size), Some(&artifact_str), Some("uploaded")).ok();

    HttpResponse::Ok().json(json!({
        "build_id": build.id, "version": version, "sha256": sha, "size": size,
    }))
}

// ── Trigger: publish the OTA manifest to the device over MQTT ───────────────────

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
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) { Ok(u) => u, Err(r) => return r };

    if get_managed_device(conn, &device_id, &user.id).ok().flatten().is_none() {
        return HttpResponse::NotFound().json(json!({"error": "device not found"}));
    }

    let build = match &body.build_id {
        Some(id) => db::get_build(conn, id).ok().flatten(),
        None => db::latest_success_build(conn, &device_id).ok().flatten(),
    };
    let Some(build) = build else {
        return HttpResponse::BadRequest().json(json!({"error": "no successful build to deploy"}));
    };
    if build.device_id != device_id || build.user_id != user.id {
        return HttpResponse::Forbidden().finish();
    }
    let (Some(sha), Some(size)) = (build.sha256.clone(), build.size) else {
        return HttpResponse::BadRequest().json(json!({"error": "build has no artifact"}));
    };

    let url = format!("{}/firmware/{}/binary", firmware_base_url().trim_end_matches('/'), build.id);
    let expires = chrono::Utc::now().timestamp() + 3600;
    let manifest = json!({
        "build_id": build.id, "version": build.version, "url": url,
        "sha256": sha, "size": size, "signature": "", "expires": expires,
    });
    let topic = format!("home/{}/devices/{}/ota/cmd", user.id, device_id);

    match mqtt.publish(&topic, QoS::AtLeastOnce, false, manifest.to_string().as_bytes()).await {
        Ok(_) => {
            db::set_target(conn, &device_id, &build.version).ok();
            db::insert_event(conn, &device_id, &user.id, &build.version, "triggered", Some(&url)).ok();
            HttpResponse::Ok().json(json!({"ok": true, "version": build.version, "url": url}))
        }
        Err(e) => { log::error!("MQTT publish failed: {e}");
            HttpResponse::InternalServerError().json(json!({"error": "publish failed"})) }
    }
}

// ── Status (for the dashboard) ─────────────────────────────────────────────────

pub async fn ota_status_api(
    pool: web::Data<DbPool>,
    path: web::Path<String>,
    req: HttpRequest,
) -> HttpResponse {
    let device_id = path.into_inner();
    let conn = &mut pool.get().expect("db");
    let user = match require_auth(&req, conn) { Ok(u) => u, Err(r) => return r };
    if get_managed_device(conn, &device_id, &user.id).ok().flatten().is_none() {
        return HttpResponse::NotFound().finish();
    }
    let fw = db::get_device_firmware(conn, &device_id).ok().flatten();
    let events = db::recent_events(conn, &device_id, 20).unwrap_or_default();
    HttpResponse::Ok().json(json!({ "firmware": fw, "events": events }))
}

// ── Firmware download (prod path; local demo serves via the HTTPS file server) ──

pub async fn download_firmware_api(path: web::Path<String>) -> HttpResponse {
    let build_id = path.into_inner();
    // Guard against path traversal.
    if !build_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return HttpResponse::BadRequest().finish();
    }
    let file = PathBuf::from(firmware_dir()).join(format!("{}.bin", build_id));
    match std::fs::read(&file) {
        Ok(bytes) => HttpResponse::Ok().content_type("application/octet-stream").body(bytes),
        Err(_) => HttpResponse::NotFound().finish(),
    }
}
