//! Board registry.
//!
//! The JSON (`backend/src/ota/boards.json`) is embedded at compile time so the
//! build service and the `/boards` API always agree. It lives inside the crate
//! (not `firmware/`) so it's present in the backend Docker build context. Keep
//! the `pioEnv` values in sync with `firmware/platformio.ini`.

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Offsets {
    pub bootloader: String,
    pub partitions: String,
    pub app: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Board {
    pub id: String,
    pub label: String,
    #[serde(rename = "pioEnv")]
    pub pio_env: String,
    pub chip: String,
    #[serde(rename = "usbNative")]
    pub usb_native: bool,
    #[serde(rename = "defaultLedPin")]
    pub default_led_pin: i64,
    #[serde(rename = "flashBaud")]
    pub flash_baud: u32,
    pub offsets: Offsets,
}

#[derive(Debug, Clone, Deserialize)]
struct Registry {
    default: String,
    boards: Vec<Board>,
}

const BOARDS_JSON: &str = include_str!("boards.json");

fn registry() -> &'static Registry {
    static REG: OnceLock<Registry> = OnceLock::new();
    REG.get_or_init(|| {
        serde_json::from_str(BOARDS_JSON).expect("firmware/boards/boards.json is valid")
    })
}

/// All known boards (for the `/boards` API and UI selectors).
pub fn all() -> &'static [Board] {
    &registry().boards
}

/// The default board id (used when a device has no explicit selection).
pub fn default_id() -> &'static str {
    &registry().default
}

/// Look up a board by id.
pub fn get(id: &str) -> Option<&'static Board> {
    registry().boards.iter().find(|b| b.id == id)
}

/// Resolve a possibly-unknown id to a concrete board, falling back to the default.
/// Guarantees a valid PlatformIO env so a build never runs against a bad `-e`.
pub fn resolve(id: Option<&str>) -> &'static Board {
    id.and_then(get)
        .or_else(|| get(default_id()))
        .unwrap_or_else(|| &registry().boards[0])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_json_parses_and_default_exists() {
        assert!(!all().is_empty());
        assert!(get(default_id()).is_some());
    }

    #[test]
    fn resolve_falls_back_to_default() {
        assert_eq!(resolve(Some("nope")).id, default_id());
        assert_eq!(resolve(None).id, default_id());
        assert_eq!(resolve(Some("esp32s3")).pio_env, "esp32s3");
    }
}
