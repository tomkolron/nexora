//! A new unit's firmware for the factory panel, without compiling: the board's
//! CI-built generic image (ota::release) with the unit's factory settings
//! written into it.
//!
//! The generic image reserves a block for them (`s_factory` in
//! firmware/sketch/generic.cpp): a marker, then NUL-terminated JSON of the
//! same shape as the settings the server sends, plus the broker. A unit runs
//! them until its home sends its own. Writing into the image changes its
//! bytes, so the image's checksum and SHA-256 (which the bootloader checks)
//! are recomputed. The panel flashes this over USB; updates later go over the
//! air with the plain generic image and settings, like any device.

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{ActiveLow, LED_ACTIVE_LOW, Model, UnitPins};

/// Must match NEXORA_FACTORY_MARKER and the size of `s_factory` in generic.cpp.
pub const MARKER: &[u8] = b"NXFACTORY1:";
pub const BLOCK_BYTES: usize = 1024;

/// What a unit of `m` with these pins runs until its home sends settings: its
/// components laid out as a claim lays them out, its LED, and the server it
/// was made on.
pub fn factory_settings(m: &Model, pins: &UnitPins, low: &ActiveLow, broker: &str, mqtt_port: u16) -> Value {
    let components: Vec<Value> = m
        .components_with(pins, low)
        .into_iter()
        .map(|c| {
            let mut entry = json!({ "type": c.kind, "key": c.key, "pin": c.pin });
            if c.kind == "toggle" {
                entry["activeLow"] = json!(c.active_low);
            }
            entry
        })
        .collect();
    json!({
        "statusLedPin": m.led_with(pins),
        "statusLedActiveLow": low.get("led").unwrap_or(LED_ACTIVE_LOW),
        "tz": "UTC0",
        "components": components,
        "broker": broker,
        "mqttPort": mqtt_port,
    })
}

/// Where an ESP32 app image's checksum byte is, after checking the image's
/// layout, its checksum and its appended SHA-256 are all as esptool wrote them.
fn checksum_at(image: &[u8]) -> Result<usize, String> {
    if image.len() < 24 || image[0] != 0xE9 {
        return Err("not an ESP32 app image".into());
    }
    if image[23] != 1 {
        return Err("the image has no appended SHA-256".into());
    }
    let segments = image[1] as usize;
    let mut pos = 24;
    for _ in 0..segments {
        let len = image
            .get(pos + 4..pos + 8)
            .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize)
            .ok_or("truncated segment header")?;
        pos += 8 + len;
        if pos > image.len() {
            return Err("truncated segment".into());
        }
    }
    // esptool pads so the checksum byte is the last of a 16-byte block.
    let at = pos + (15 - pos % 16);
    if at + 33 > image.len() {
        return Err("truncated checksum or hash".into());
    }
    Ok(at)
}

fn checksum(image: &[u8]) -> u8 {
    let mut sum = 0xEFu8;
    let mut pos = 24;
    for _ in 0..image[1] {
        let len = u32::from_le_bytes([image[pos + 4], image[pos + 5], image[pos + 6], image[pos + 7]]) as usize;
        sum = image[pos + 8..pos + 8 + len].iter().fold(sum, |s, b| s ^ b);
        pos += 8 + len;
    }
    sum
}

fn verify(image: &[u8]) -> Result<usize, String> {
    let at = checksum_at(image)?;
    if image[at] != checksum(image) {
        return Err("the image's checksum doesn't match".into());
    }
    if Sha256::digest(&image[..=at]).as_slice() != &image[at + 1..at + 33] {
        return Err("the image's SHA-256 doesn't match".into());
    }
    Ok(at)
}

/// `image` with `settings` written into its factory block, checksum and hash
/// redone. Err if the image isn't a sound generic image or the settings don't fit.
pub fn patch(image: &[u8], settings: &Value) -> Result<Vec<u8>, String> {
    let at = verify(image)?;
    let found: Vec<usize> = image.windows(MARKER.len()).enumerate().filter(|(_, w)| *w == MARKER).map(|(i, _)| i).collect();
    let [start] = found[..] else {
        return Err(format!("expected one factory block in the image, found {}", found.len()));
    };
    let body = settings.to_string();
    let room = BLOCK_BYTES - MARKER.len() - 1; // and the NUL
    if body.len() > room {
        return Err(format!("factory settings are {} bytes; the block holds {room}", body.len()));
    }
    let from = start + MARKER.len();
    let block = from..start + BLOCK_BYTES;
    if block.end > at || image[block.clone()].iter().any(|&b| b != 0) {
        return Err("the image's factory block isn't empty".into());
    }
    let mut out = image.to_vec();
    out[from..from + body.len()].copy_from_slice(body.as_bytes());
    out[at] = checksum(&out);
    let hash = Sha256::digest(&out[..=at]);
    out[at + 1..at + 33].copy_from_slice(&hash);
    verify(&out)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A minimal app image as esptool lays one out: header, one segment
    /// holding an empty factory block, padding, checksum, SHA-256.
    fn image() -> Vec<u8> {
        let mut data = b"code".to_vec();
        data.extend_from_slice(MARKER);
        data.resize(4 + BLOCK_BYTES, 0);
        data.extend_from_slice(b"more");
        let mut img = vec![0xE9, 1, 2, 0x20, 0, 0, 0, 0];
        img.resize(24, 0);
        img[23] = 1;
        img.extend_from_slice(&0x3C00_0000u32.to_le_bytes());
        img.extend_from_slice(&(data.len() as u32).to_le_bytes());
        img.extend_from_slice(&data);
        while img.len() % 16 != 15 {
            img.push(0);
        }
        img.push(checksum(&img));
        let hash = Sha256::digest(&img);
        img.extend_from_slice(&hash);
        img
    }

    #[test]
    fn settings_go_into_the_block_and_the_image_stays_valid() {
        let img = image();
        assert!(verify(&img).is_ok(), "fixture is sound");
        let settings = json!({ "components": [{ "type": "toggle", "key": "power", "pin": 5 }] });
        let out = patch(&img, &settings).unwrap();
        assert_eq!(out.len(), img.len());
        assert!(verify(&out).is_ok(), "checksum and hash redone");
        let s = String::from_utf8_lossy(&out);
        assert!(s.contains(&format!("NXFACTORY1:{settings}\0")), "after the marker, NUL-terminated");
    }

    #[test]
    fn refuses_a_tampered_image_a_patched_one_or_oversized_settings() {
        let mut bad = image();
        bad[40] ^= 1;
        assert!(patch(&bad, &json!({})).is_err(), "checksum no longer matches");
        let once = patch(&image(), &json!({ "a": 1 })).unwrap();
        assert!(patch(&once, &json!({ "a": 2 })).is_err(), "block already written");
        assert!(patch(&image(), &json!({ "x": "y".repeat(BLOCK_BYTES) })).is_err());
    }

    /// Run with NEXORA_FACTORY_TEST_IMAGE=<a real generic firmware.bin> to
    /// write <that>.factory.bin, for `esptool.py image_info` to check.
    #[test]
    fn patches_a_real_image_when_given_one() {
        let Ok(path) = std::env::var("NEXORA_FACTORY_TEST_IMAGE") else { return };
        let img = std::fs::read(&path).unwrap();
        let settings = json!({ "statusLedPin": 8, "components": [{ "type": "toggle", "key": "power", "pin": 4, "activeLow": false }] });
        let out = patch(&img, &settings).unwrap();
        std::fs::write(format!("{path}.factory.bin"), out).unwrap();
    }
}
