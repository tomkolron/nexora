//! Products we sell and the units we make of them.
//!
//! Every unit is registered at the factory under its chip's MAC (the serial)
//! with a one-time setup code that goes on its QR label. Scanning the label
//! opens `/setup?c=<code>`: whoever enters the code first adds the unit to
//! their home. That creates the device and its components in a room of their
//! choice, laid out to match the factory firmware, so the unit works as soon
//! as it gets Wi-Fi over Bluetooth. The unit stays that home's until the home
//! decommissions it; deleting the device isn't enough, so nobody can take
//! over a unit that's in someone's home.

pub mod db;
pub mod web;

use std::sync::OnceLock;

use rand::Rng;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Deserialize)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub board: String,
    #[serde(rename = "pioEnv")]
    pub pio_env: String,
    pub components: Vec<ModelComponent>,
}

/// One part of a product, as its factory firmware registers it.
#[derive(Debug, Clone, Deserialize)]
pub struct ModelComponent {
    #[serde(rename = "type")]
    pub kind: String,
    pub key: String,
    pub pin: i64,
    #[serde(rename = "activeLow", default)]
    pub active_low: bool,
}

impl ModelComponent {
    /// The component's config in the room, tied to `device_id` so several
    /// units in one room each drive their own tile.
    pub fn config(&self, device_id: &str) -> Value {
        let mut cfg = json!({ "pin": self.pin, "deviceId": device_id });
        if self.kind == "toggle" {
            cfg["activeLow"] = json!(self.active_low);
        }
        cfg
    }
}

#[derive(Deserialize)]
struct Catalog {
    models: Vec<Model>,
}

pub fn catalog() -> &'static [Model] {
    static CATALOG: OnceLock<Vec<Model>> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str::<Catalog>(include_str!("products.json"))
            .expect("products.json is valid")
            .models
    })
}

pub fn model(id: &str) -> Option<&'static Model> {
    catalog().iter().find(|m| m.id == id)
}

/// Crockford base32: no I, L, O or U, so a code read off a label can't be
/// mistyped into another valid one.
const CODE_ALPHABET: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/// 12 characters = 60 bits. Lookups are throttled, and even a leaked hash
/// is impractical to reverse.
pub const CODE_LEN: usize = 12;

pub fn new_code() -> String {
    let mut rng = rand::rngs::OsRng;
    (0..CODE_LEN)
        .map(|_| CODE_ALPHABET[rng.gen_range(0..CODE_ALPHABET.len())] as char)
        .collect()
}

/// The code as typed or scanned → its canonical form, or None if it can't be
/// one. Case, spaces and dashes don't matter; O, I and L read as 0, 1, 1.
pub fn normalize_code(input: &str) -> Option<String> {
    let code: String = input
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        })
        .collect();
    (code.len() == CODE_LEN && code.bytes().all(|b| CODE_ALPHABET.contains(&b))).then_some(code)
}

/// `ABCD-EFGH-JKMN`, as printed under the QR code.
pub fn format_code(code: &str) -> String {
    code.as_bytes()
        .chunks(4)
        .map(|c| std::str::from_utf8(c).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("-")
}

pub fn hash_code(code: &str) -> String {
    Sha256::digest(code.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// `AA:BB:CC:DD:EE:FF` / `aabbccddeeff` → `AABBCCDDEEFF`.
pub fn normalize_mac(input: &str) -> Option<String> {
    let mac: String = input
        .chars()
        .filter(|c| !matches!(c, ':' | '-' | ' '))
        .map(|c| c.to_ascii_uppercase())
        .collect();
    (mac.len() == 12 && mac.chars().all(|c| c.is_ascii_hexdigit())).then_some(mac)
}

/// The name the unit advertises over Bluetooth while it waits for Wi-Fi:
/// "Nexora " + the last 3 bytes of its MAC (see NexoraDevice::bleName).
pub fn ble_name(serial: &str) -> String {
    format!("Nexora {}", &serial[serial.len().saturating_sub(6)..])
}

pub fn setup_url(code: &str) -> String {
    let base = std::env::var("FRONTEND_URL").unwrap_or_else(|_| "http://localhost:3000".into());
    format!("{}/setup?c={code}", base.trim_end_matches('/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_loads() {
        assert!(model("smart_socket").is_some());
        assert!(model("smart_dimmer").is_some());
        assert!(model("toaster").is_none());
    }

    #[test]
    fn codes_round_trip() {
        let code = new_code();
        assert_eq!(code.len(), CODE_LEN);
        assert_eq!(normalize_code(&code).as_deref(), Some(code.as_str()));
        let printed = format_code(&code);
        assert_eq!(printed.len(), CODE_LEN + 2);
        assert_eq!(normalize_code(&printed.to_lowercase()).as_deref(), Some(code.as_str()));
    }

    #[test]
    fn codes_forgive_lookalikes() {
        assert_eq!(normalize_code("o1il-abcd-efgh").as_deref(), Some("0111ABCDEFGH"));
        assert_eq!(normalize_code("ABCD EFGH JKMN").as_deref(), Some("ABCDEFGHJKMN"));
        assert_eq!(normalize_code("ABCDEFGHJKM"), None, "too short");
        assert_eq!(normalize_code("ABCDEFGHJKMU"), None, "U isn't a code character");
    }

    #[test]
    fn macs_and_ble_names() {
        assert_eq!(normalize_mac("aa:bb:cc:dd:ee:0f").as_deref(), Some("AABBCCDDEE0F"));
        assert_eq!(normalize_mac("AABBCCDDEE"), None);
        assert_eq!(normalize_mac("AABBCCDDEEGG"), None);
        assert_eq!(ble_name("AABBCCDDEE0F"), "Nexora DDEE0F");
    }

    #[test]
    fn toggle_configs_carry_active_low() {
        let socket = &model("smart_socket").unwrap().components[0];
        let cfg = socket.config("dev-1");
        assert_eq!(cfg["deviceId"], "dev-1");
        assert!(cfg.get("activeLow").is_some());
        let dimmer = &model("smart_dimmer").unwrap().components[0];
        assert!(dimmer.config("dev-1").get("activeLow").is_none());
    }
}
