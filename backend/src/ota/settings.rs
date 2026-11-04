//! A device's settings, delivered over MQTT instead of compiled in.
//!
//! A device on the generic image (firmware/sketch/generic.cpp) is configured
//! entirely by this document: its components, their startup rules, the
//! timezone and the status LED. It is published retained on
//! `home/<home>/devices/<device>/settings`, so a device that is offline gets it
//! on its next connect; the device saves it to NVS and restarts into it
//! (firmware/library/NexoraDevice/src/NexoraSettings.cpp), and reports the rev
//! it runs on `settings/applied`.
//!
//! Nothing secret about the device itself is in here (it has its login from
//! setup), but an AUX AC's cloud login is, so the topic is the device's and
//! the server's alone (devices::login::is_server_only_topic).

use rumqttc::{AsyncClient, QoS};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// The device's MQTT buffer is 4 KB and its NVS slot as large; this leaves
/// room for the topic and headers.
pub const MAX_BYTES: usize = 3072;

pub const SUFFIX: &str = "settings";

pub fn topic(home_id: &str, device_id: &str) -> String {
    format!("home/{home_id}/devices/{device_id}/{SUFFIX}")
}

/// The settings part of a build config (`web::build_config_json`): what the
/// generic image registers on boot. The same component entries the sketch
/// generator consumes, so both read one shape.
pub fn document(cfg: &Value) -> Value {
    json!({
        "statusLedPin": cfg.get("statusLedPin").cloned().unwrap_or(json!(-1)),
        "statusLedActiveLow": cfg.get("statusLedActiveLow").cloned().unwrap_or(json!(false)),
        "tz": cfg.get("tz").cloned().unwrap_or(json!("UTC0")),
        "components": cfg.get("components").cloned().unwrap_or(json!([])),
    })
}

/// A short hash of `doc`: the device compares it with the one it runs, so
/// resending the same settings (every reconnect, being retained) is a no-op.
pub fn rev(doc: &Value) -> String {
    let digest = Sha256::digest(doc.to_string().as_bytes());
    format!("{digest:x}")[..16].to_string()
}

/// What goes on the wire: `doc` with its `rev`. Err if the device couldn't
/// hold it.
pub fn payload(doc: &Value) -> Result<String, String> {
    let mut out = doc.clone();
    out["rev"] = json!(rev(doc));
    let s = out.to_string();
    if s.len() > MAX_BYTES {
        return Err(format!(
            "this device's settings are {} bytes, more than the {MAX_BYTES} a device can hold; \
             remove a component or some startup rules",
            s.len()
        ));
    }
    Ok(s)
}

/// Sends `doc` to the device, retained. Returns the rev sent.
pub async fn publish(mqtt: &AsyncClient, home_id: &str, device_id: &str, doc: &Value) -> Result<String, String> {
    let body = payload(doc)?;
    mqtt.publish(topic(home_id, device_id), QoS::AtLeastOnce, true, body.into_bytes())
        .await
        .map_err(|e| e.to_string())?;
    Ok(rev(doc))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> Value {
        json!({
            "userId": "h.d", "deviceId": "d", "broker": "b", "fwVersion": "1",
            "statusLedPin": 8, "statusLedActiveLow": true, "tz": "UTC0",
            "components": [{ "type": "toggle", "key": "led", "pin": 4, "activeLow": false }],
        })
    }

    #[test]
    fn the_document_holds_settings_and_nothing_about_the_login() {
        let doc = document(&cfg());
        assert_eq!(doc["components"][0]["key"], "led");
        assert_eq!(doc["statusLedPin"], 8);
        for k in ["userId", "deviceId", "broker", "fwVersion"] {
            assert!(doc.get(k).is_none(), "{k} leaked into settings");
        }
    }

    #[test]
    fn the_rev_follows_the_settings_and_only_them() {
        let a = document(&cfg());
        let mut other_version = cfg();
        other_version["fwVersion"] = json!("2");
        assert_eq!(rev(&a), rev(&document(&other_version)), "a new version is not new settings");
        let mut moved = cfg();
        moved["components"][0]["pin"] = json!(5);
        assert_ne!(rev(&a), rev(&document(&moved)));
        assert_eq!(rev(&a).len(), 16);
    }

    #[test]
    fn the_payload_carries_its_rev_and_refuses_what_a_device_cant_hold() {
        let doc = document(&cfg());
        let p: Value = serde_json::from_str(&payload(&doc).unwrap()).unwrap();
        assert_eq!(p["rev"], rev(&doc));
        assert_eq!(p["components"], doc["components"]);

        let mut big = cfg();
        big["components"][0]["startup"] = json!({ "rules": vec![json!({"from":"00:00","to":"01:00","value":"x".repeat(100)}); 40] });
        assert!(payload(&document(&big)).is_err());
    }
}
