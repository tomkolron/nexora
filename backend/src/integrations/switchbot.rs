use base64::{engine::general_purpose::STANDARD as B64, Engine};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::time::{SystemTime, UNIX_EPOCH};

const BASE_URL: &str = "https://api.switch-bot.com/v1.1";

fn sign_request(token: &str, secret: &str) -> (String, String, String) {
    let t = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .to_string();
    let nonce = uuid::Uuid::new_v4().to_string();
    let data = format!("{}{}{}", token, t, nonce);

    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC key error");
    mac.update(data.as_bytes());
    let sign = B64.encode(mac.finalize().into_bytes());

    (sign, t, nonce)
}

fn auth_headers(token: &str, secret: &str) -> reqwest::header::HeaderMap {
    let (sign, t, nonce) = sign_request(token, secret);
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert("Authorization", token.parse().unwrap());
    headers.insert("sign", sign.parse().unwrap());
    headers.insert("t", t.parse().unwrap());
    headers.insert("nonce", nonce.parse().unwrap());
    headers.insert("Content-Type", "application/json".parse().unwrap());
    headers
}

#[derive(Debug, Clone)]
pub struct SwitchBotDevice {
    pub device_id: String,
    pub device_name: String,
    pub device_type: String,
}

// Map SwitchBot device types to Nexora component kinds.
pub fn nexora_kind(device_type: &str) -> &'static str {
    match device_type {
        "Bot" | "Plug" | "Plug Mini (US)" | "Plug Mini (JP)"
        | "Color Bulb" | "Strip Light" | "Ceiling Light"
        | "Ceiling Light Pro" | "Curtain" | "Curtain3"
        | "Blind Tilt" | "Lock" | "Lock Pro" => "toggle",
        "Meter" | "Meter Plus (US)" | "Meter Plus (JP)"
        | "Outdoor Meter" | "Hub 2" | "WoIOSensor" => "sensor",
        "Motion Sensor" | "Contact Sensor" => "sensor",
        "Humidifier" | "Evaporative Humidifier" => "toggle",
        _ => "toggle",
    }
}

pub async fn list_devices(token: &str, secret: &str) -> Result<Vec<SwitchBotDevice>, String> {
    let client = reqwest::Client::new();
    let resp = client
        .get(format!("{BASE_URL}/devices"))
        .headers(auth_headers(token, secret))
        .send()
        .await
        .map_err(|e| format!("request failed: {e}"))?;

    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("json parse failed: {e}"))?;

    if body["statusCode"] != 100 {
        return Err(format!(
            "SwitchBot API error: {}",
            body["message"].as_str().unwrap_or("unknown")
        ));
    }

    let devices = body["body"]["deviceList"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|d| {
            Some(SwitchBotDevice {
                device_id: d["deviceId"].as_str()?.to_string(),
                device_name: d["deviceName"].as_str()?.to_string(),
                device_type: d["deviceType"].as_str()?.to_string(),
            })
        })
        .collect();

    Ok(devices)
}

pub async fn get_device_state(
    token: &str,
    secret: &str,
    device_id: &str,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::new();
    let resp = client
        .get(format!("{BASE_URL}/devices/{device_id}/status"))
        .headers(auth_headers(token, secret))
        .send()
        .await
        .map_err(|e| format!("request failed: {e}"))?;

    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("json parse failed: {e}"))?;

    if body["statusCode"] != 100 {
        return Err(format!(
            "SwitchBot status error: {}",
            body["message"].as_str().unwrap_or("unknown")
        ));
    }

    Ok(body["body"].clone())
}

pub async fn send_command(
    token: &str,
    secret: &str,
    device_id: &str,
    command: &str,
) -> Result<(), String> {
    // "ON" / "OFF" → turnOn / turnOff; passthrough anything else verbatim
    let sb_command = match command {
        "ON" | "on" => "turnOn",
        "OFF" | "off" => "turnOff",
        other => other,
    };

    let payload = serde_json::json!({
        "command": sb_command,
        "parameter": "default",
        "commandType": "command"
    });

    let client = reqwest::Client::new();
    let resp = client
        .post(format!("{BASE_URL}/devices/{device_id}/commands"))
        .headers(auth_headers(token, secret))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("request failed: {e}"))?;

    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("json parse failed: {e}"))?;

    if body["statusCode"] != 100 {
        return Err(format!(
            "SwitchBot command error: {}",
            body["message"].as_str().unwrap_or("unknown")
        ));
    }

    Ok(())
}

/// Extract a human-readable state string from a SwitchBot status body.
/// Returns e.g. "ON", "OFF", or a JSON string for sensors.
pub fn extract_state(device_type: &str, status: &serde_json::Value) -> String {
    match nexora_kind(device_type) {
        "toggle" => {
            let power = status["power"].as_str().unwrap_or("off");
            if power.eq_ignore_ascii_case("on") { "ON".to_string() } else { "OFF".to_string() }
        }
        _ => {
            // For sensors, store the whole status body as JSON so the frontend can pick fields
            status.to_string()
        }
    }
}
