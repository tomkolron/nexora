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

pub mod factory_image;
pub mod admin;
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
    /// The status LED's pin when a unit doesn't say otherwise.
    #[serde(rename = "ledPin")]
    pub led_pin: i64,
    pub components: Vec<ModelComponent>,
    /// A wall panel: its factory firmware carries the unit's setup code (it
    /// shows it on its screen; it has no label to scan), and claiming one
    /// makes it the home's wall panel (panel::mark).
    #[serde(default)]
    pub panel: bool,
}

/// The pins a unit was built with, by component key, plus `led`. Missing
/// keys take the model's defaults.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, Deserialize)]
pub struct UnitPins(pub std::collections::BTreeMap<String, i64>);

impl UnitPins {
    pub fn parse(json: Option<&str>) -> Self {
        json.and_then(|j| serde_json::from_str(j).ok()).unwrap_or_default()
    }

    pub fn get(&self, key: &str) -> Option<i64> {
        self.0.get(key).copied()
    }
}

/// Which outputs are active low (on = pin low), by toggle key, plus `led`.
/// Missing keys take the model's defaults.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, Deserialize)]
pub struct ActiveLow(pub std::collections::BTreeMap<String, bool>);

impl ActiveLow {
    pub fn parse(json: Option<&str>) -> Self {
        json.and_then(|j| serde_json::from_str(j).ok()).unwrap_or_default()
    }

    pub fn get(&self, key: &str) -> Option<bool> {
        self.0.get(key).copied()
    }
}

/// The status LED is active low unless a unit says otherwise (the C3
/// SuperMini's is).
pub const LED_ACTIVE_LOW: bool = true;

/// Highest GPIO number we accept for a board's chip.
pub fn max_gpio(chip: &str) -> i64 {
    match chip {
        "esp32c3" => 21,
        "esp32s3" => 48,
        _ => 39,
    }
}

impl Model {
    /// The model's components with a unit's own pins and polarity (only a
    /// toggle has one).
    pub fn components_with(&self, pins: &UnitPins, low: &ActiveLow) -> Vec<ModelComponent> {
        self.components
            .iter()
            .map(|c| ModelComponent {
                pin: pins.get(&c.key).unwrap_or(c.pin),
                active_low: if c.kind == "toggle" { low.get(&c.key).unwrap_or(c.active_low) } else { false },
                ..c.clone()
            })
            .collect()
    }

    /// Every polarity set, defaults filled in, after checking only toggles
    /// and the LED are named.
    pub fn check_active_low(&self, low: &ActiveLow) -> Result<ActiveLow, String> {
        for key in low.0.keys() {
            let toggle = self.components.iter().any(|c| &c.key == key && c.kind == "toggle");
            if key != "led" && !toggle {
                return Err(format!("{key} can't be active low: only on/off outputs and the LED can."));
            }
        }
        let mut all: std::collections::BTreeMap<String, bool> = self
            .components_with(&UnitPins::default(), low)
            .into_iter()
            .filter(|c| c.kind == "toggle")
            .map(|c| (c.key, c.active_low))
            .collect();
        all.insert("led".into(), low.get("led").unwrap_or(LED_ACTIVE_LOW));
        Ok(ActiveLow(all))
    }

    pub fn led_with(&self, pins: &UnitPins) -> i64 {
        pins.get("led").unwrap_or(self.led_pin)
    }

    /// Every pin set, defaults filled in: what a unit's firmware is built with.
    pub fn resolve_pins(&self, pins: &UnitPins) -> UnitPins {
        let mut all: std::collections::BTreeMap<String, i64> =
            self.components_with(pins, &ActiveLow::default()).into_iter().map(|c| (c.key, c.pin)).collect();
        all.insert("led".into(), self.led_with(pins));
        UnitPins(all)
    }

    /// Checks pins chosen in the admin panel: only this model's keys, real
    /// GPIOs for its chip, and no pin used twice.
    pub fn check_pins(&self, pins: &UnitPins, chip: &str) -> Result<UnitPins, String> {
        for key in pins.0.keys() {
            if key != "led" && !self.components.iter().any(|c| &c.key == key) {
                return Err(format!("{} has no part called {key}.", self.name));
            }
        }
        let all = self.resolve_pins(pins);
        let max = max_gpio(chip);
        let mut seen = std::collections::BTreeMap::new();
        for (key, pin) in &all.0 {
            // A unit with no status LED (the wall panel's GPIOs drive its screen).
            if key == "led" && *pin == -1 {
                continue;
            }
            if !(0..=max).contains(pin) {
                return Err(format!("{key}: GPIO {pin} doesn't exist on this board (0–{max})."));
            }
            if let Some(other) = seen.insert(*pin, key.clone()) {
                return Err(format!("{key} and {other} can't share GPIO {pin}."));
            }
        }
        Ok(all)
    }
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

    #[test]
    fn the_wall_panel_is_a_panel_on_its_board_with_no_led() {
        let m = model("wall_panel").expect("wall_panel in products.json");
        assert!(m.panel);
        let board = crate::ota::boards::resolve(Some(&m.board));
        assert_eq!(board.id, "crowpanel_5", "its board is in boards.json");
        let pins = m.check_pins(&UnitPins::default(), &board.chip).expect("no LED is allowed");
        assert_eq!(pins.get("led"), Some(-1));
        assert!(model("smart_socket").is_some_and(|s| !s.panel));
    }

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
