//! Signing OTA manifests, with keys that can be rotated without touching a
//! device.
//!
//! A device applies an update only if its manifest is signed by one of the
//! Ed25519 keys whose public halves are built into its firmware
//! (`firmware/keys/ota_public_key.h`, NexoraOTA.cpp). The server signs with
//! every key in `NEXORA_OTA_SIGNING_KEY`: one or more 32-byte seeds, base64,
//! comma separated (scripts/gen_ota_keys.sh prints the line). Manifests carry
//! `signature` (the first key's, for single-key firmware) and `signatures`
//! (every key's).
//!
//! Rotating, with no USB flash:
//! 1. add a new key to both the header and NEXORA_OTA_SIGNING_KEY;
//! 2. devices update as usual, onto firmware that trusts both;
//! 3. once no device trusts the old key alone ([`key_report`]: each device
//!    reports the keys it trusts on `ota/keys`), remove it from both.
//!
//! Firmware must trust only keys the server signs with, or a device built
//! then would refuse every update after it: builds are refused otherwise
//! ([`check`]).

use base64::{Engine, engine::general_purpose::STANDARD as B64};
use diesel::prelude::*;
use ed25519_dalek::{Signer, SigningKey};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::OnceLock;

use crate::schema::{device_ota_keys, managed_devices};

/// Whether the server can sign updates for the firmware it builds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    /// The server signs with every key the firmware trusts.
    Ok,
    /// No signing key: manifests go out unsigned, and firmware with a public
    /// key would refuse them.
    NoKey,
    /// No public key in the firmware source (builds fail to compile anyway).
    NoPublicKey,
    /// The firmware trusts a key the server doesn't sign with.
    Mismatch,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Status::Ok => "ok",
            Status::NoKey => "no_signing_key",
            Status::NoPublicKey => "no_public_key",
            Status::Mismatch => "key_mismatch",
        }
    }
}

/// A key's short id: the first 4 bytes of its public key, in hex. Devices
/// report theirs the same way (NexoraOTA::trustedKeyIds).
pub fn key_id(public: &[u8; 32]) -> String {
    public[..4].iter().map(|b| format!("{b:02x}")).collect()
}

fn parse_seeds(list: &str) -> Option<Vec<SigningKey>> {
    list.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            let seed: [u8; 32] = B64.decode(s).ok()?.try_into().ok()?;
            Some(SigningKey::from_bytes(&seed))
        })
        .collect::<Option<Vec<_>>>()
        .filter(|keys| !keys.is_empty())
}

fn signing_keys() -> &'static [SigningKey] {
    static KEYS: OnceLock<Vec<SigningKey>> = OnceLock::new();
    KEYS.get_or_init(|| {
        let Some(raw) = std::env::var("NEXORA_OTA_SIGNING_KEY").ok().filter(|s| !s.trim().is_empty()) else {
            return Vec::new();
        };
        parse_seeds(&raw).unwrap_or_else(|| {
            log::error!("[ota] NEXORA_OTA_SIGNING_KEY isn't base64 32-byte Ed25519 seeds: updates go out unsigned");
            Vec::new()
        })
    })
}

/// What the device checks the signatures over (NexoraOTA::handleCommand).
pub fn canonical(version: &str, url: &str, sha256: &str, size: i64, expires: i64) -> String {
    format!("{version}\n{url}\n{sha256}\n{size}\n{expires}")
}

fn sign_with(keys: &[SigningKey], canonical: &str) -> Vec<String> {
    keys.iter().map(|k| B64.encode(k.sign(canonical.as_bytes()).to_bytes())).collect()
}

/// The manifest's signatures (base64), one per signing key, the first key's
/// first. Empty without a key.
pub fn sign_manifest(version: &str, url: &str, sha256: &str, size: i64, expires: i64) -> Vec<String> {
    sign_with(signing_keys(), &canonical(version, url, sha256, size, expires))
}

/// The public keys a firmware header declares: `NEXORA_OTA_PUBLIC_KEYS[][32]
/// = { {0x.., …}, … }`, or the older single `NEXORA_OTA_PUBLIC_KEY[32] =
/// { 0x.., … }`. None unless every key has 32 bytes.
pub fn header_public_keys(header: &str) -> Option<Vec<[u8; 32]>> {
    // Without comments: gen_ota_keys.sh notes each key's id after it.
    let header: String = header
        .lines()
        .map(|l| l.split_once("//").map_or(l, |(code, _)| code))
        .collect::<Vec<_>>()
        .join("\n");
    let start = header.find("NEXORA_OTA_PUBLIC_KEY")?;
    let body = &header[start..];
    let open = body.find('{')?;
    let bytes: Vec<u8> = {
        // The array, through its last closing brace before the `;`.
        let end = body[open..].find("};").map(|e| open + e)?;
        body[open..end]
            .split(|c: char| c == ',' || c == '{' || c == '}' || c.is_whitespace())
            .filter(|s| !s.is_empty())
            .map(|s| u8::from_str_radix(s.trim_start_matches("0x").trim_start_matches("0X"), 16).ok())
            .collect::<Option<_>>()?
    };
    if bytes.is_empty() || bytes.len() % 32 != 0 {
        return None;
    }
    Some(bytes.chunks(32).map(|c| c.try_into().expect("32-byte chunk")).collect())
}

fn public_keys(keys: &[SigningKey]) -> BTreeSet<[u8; 32]> {
    keys.iter().map(|k| k.verifying_key().to_bytes()).collect()
}

fn status_for(keys: &[SigningKey], fw_src: &Path) -> Status {
    let header = std::fs::read_to_string(fw_src.join("keys").join("ota_public_key.h")).ok();
    let Some(trusted) = header.as_deref().and_then(header_public_keys) else { return Status::NoPublicKey };
    if keys.is_empty() {
        return Status::NoKey;
    }
    let signed = public_keys(keys);
    if trusted.iter().all(|k| signed.contains(k)) { Status::Ok } else { Status::Mismatch }
}

/// Whether the server can sign updates for firmware built from `fw_src`.
pub fn status(fw_src: &Path) -> Status {
    status_for(signing_keys(), fw_src)
}

/// `Err` (the reason) when firmware built from `fw_src` could end up refusing
/// the server's updates: it trusts a key the server doesn't sign with.
pub fn check(fw_src: &Path) -> Result<(), String> {
    match status(fw_src) {
        Status::Ok | Status::NoPublicKey => Ok(()),
        Status::NoKey => Err("NEXORA_OTA_SIGNING_KEY isn't set, but the firmware checks update signatures \
             (firmware/keys/ota_public_key.h): a device built now would refuse every update. \
             Set the keys that pair with that header (scripts/gen_ota_keys.sh)."
            .into()),
        Status::Mismatch => Err("firmware/keys/ota_public_key.h trusts a key NEXORA_OTA_SIGNING_KEY doesn't sign \
             with: a device built now could refuse updates. Every key in the header needs its seed in \
             NEXORA_OTA_SIGNING_KEY (scripts/gen_ota_keys.sh)."
            .into()),
    }
}

// ── What devices trust ────────────────────────────────────────────────────────

/// A device's report of the keys it trusts (`ota/keys`: comma-separated key
/// ids, retained). Ignored for a device the home no longer has.
pub fn record_device_keys(conn: &mut SqliteConnection, home_id: &str, device_id: &str, payload: &str) -> QueryResult<()> {
    let ids: Vec<&str> = payload
        .split(',')
        .map(str::trim)
        .filter(|s| s.len() == 8 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .collect();
    let known: bool = diesel::select(diesel::dsl::exists(
        managed_devices::table.filter(managed_devices::id.eq(device_id)).filter(managed_devices::user_id.eq(home_id)),
    ))
    .get_result(conn)?;
    if !known || ids.is_empty() {
        return Ok(());
    }
    diesel::replace_into(device_ota_keys::table)
        .values((
            device_ota_keys::device_id.eq(device_id),
            device_ota_keys::home_id.eq(home_id),
            device_ota_keys::key_ids.eq(ids.join(",").to_ascii_lowercase()),
            device_ota_keys::updated_at.eq(chrono::Utc::now().naive_utc()),
        ))
        .execute(conn)?;
    Ok(())
}

/// For each key the server signs with: how many devices it alone keeps
/// updatable (they trust no other signing key). A key can be retired when its
/// count is 0. `unsignable` counts devices that trust none of the server's
/// keys: they can't be updated without USB.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct KeyReport {
    pub signing: Vec<String>,
    pub only_trust: BTreeMap<String, usize>,
    pub unsignable: usize,
    /// Devices that reported their keys (older firmware doesn't).
    pub reporting: usize,
}

fn report_for(signing: &[String], devices: &[String]) -> KeyReport {
    let signing_set: BTreeSet<&str> = signing.iter().map(String::as_str).collect();
    let mut only_trust: BTreeMap<String, usize> = signing.iter().map(|k| (k.clone(), 0)).collect();
    let mut unsignable = 0;
    for trusted in devices {
        let usable: Vec<&str> = trusted.split(',').filter(|k| signing_set.contains(k)).collect();
        match usable.as_slice() {
            [] => unsignable += 1,
            [one] => *only_trust.get_mut(*one).expect("a signing key") += 1,
            _ => {}
        }
    }
    KeyReport { signing: signing.to_vec(), only_trust, unsignable, reporting: devices.len() }
}

pub fn key_report(conn: &mut SqliteConnection) -> QueryResult<KeyReport> {
    let signing: Vec<String> = signing_keys().iter().map(|k| key_id(&k.verifying_key().to_bytes())).collect();
    let devices: Vec<String> = device_ota_keys::table.select(device_ota_keys::key_ids).load(conn)?;
    Ok(report_for(&signing, &devices))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signature, Verifier};

    fn key(n: u8) -> SigningKey {
        SigningKey::from_bytes(&[n; 32])
    }

    fn hex_list(k: &SigningKey) -> String {
        k.verifying_key().to_bytes().iter().map(|b| format!("0x{b:02x}")).collect::<Vec<_>>().join(", ")
    }

    /// The header scripts/gen_ota_keys.sh writes.
    fn header_for(keys: &[&SigningKey]) -> String {
        // Exactly as the script writes it, id comment included.
        let rows: Vec<String> = keys
            .iter()
            .map(|k| format!("  {{ {} }},  // {}", hex_list(k), key_id(&k.verifying_key().to_bytes())))
            .collect();
        format!(
            "#pragma once\n#include <stdint.h>\nstatic const uint8_t NEXORA_OTA_PUBLIC_KEYS[][32] = {{\n{}\n}};\n\
             #define NEXORA_OTA_PUBLIC_KEY_COUNT (sizeof(NEXORA_OTA_PUBLIC_KEYS) / 32)\n\
             #define NEXORA_OTA_PUBLIC_KEY (NEXORA_OTA_PUBLIC_KEYS[0])\n",
            rows.join("\n")
        )
    }

    /// The older single-key header (what devices were first built with).
    fn old_header_for(k: &SigningKey) -> String {
        format!("#pragma once\n#include <stdint.h>\nstatic const uint8_t NEXORA_OTA_PUBLIC_KEY[32] = {{\n  {},\n}};\n", hex_list(k))
    }

    #[test]
    fn signs_what_the_device_checks_with_every_key() {
        let (a, b) = (key(7), key(8));
        let c = canonical("2026.1104.1", "https://x/firmware/b/binary?token=t", "abc", 1234, 1_800_000_000);
        assert_eq!(c, "2026.1104.1\nhttps://x/firmware/b/binary?token=t\nabc\n1234\n1800000000");
        let sigs = sign_with(&[a.clone(), b.clone()], &c);
        assert_eq!(sigs.len(), 2);
        for (k, s) in [(&a, &sigs[0]), (&b, &sigs[1])] {
            let raw = B64.decode(s).unwrap();
            assert_eq!(raw.len(), 64, "what NexoraOTA's b64decode expects");
            let sig = Signature::from_bytes(&raw.try_into().unwrap());
            assert!(k.verifying_key().verify(c.as_bytes(), &sig).is_ok());
            assert!(k.verifying_key().verify(b"other", &sig).is_err());
        }
    }

    #[test]
    fn reads_one_or_more_seeds() {
        let (a, b) = (key(3), key(4));
        let list = format!("{}, {}", B64.encode(a.to_bytes()), B64.encode(b.to_bytes()));
        let parsed = parse_seeds(&list).unwrap();
        assert_eq!(public_keys(&parsed), public_keys(&[a.clone(), b]));
        assert_eq!(parse_seeds(&B64.encode(a.to_bytes())).unwrap().len(), 1);
        assert!(parse_seeds("not base64!").is_none());
        assert!(parse_seeds(&B64.encode([1u8; 16])).is_none(), "too short");
        assert!(parse_seeds(" , ").is_none());
    }

    #[test]
    fn reads_both_header_formats() {
        let (a, b) = (key(9), key(10));
        let pa = a.verifying_key().to_bytes();
        let pb = b.verifying_key().to_bytes();
        assert_eq!(header_public_keys(&header_for(&[&a, &b])), Some(vec![pa, pb]));
        assert_eq!(header_public_keys(&header_for(&[&a])), Some(vec![pa]));
        assert_eq!(header_public_keys(&old_header_for(&a)), Some(vec![pa]));
        assert_eq!(header_public_keys("static const uint8_t NEXORA_OTA_PUBLIC_KEY[32] = { 0x01, 0x02 };"), None);
        assert_eq!(header_public_keys("no array here"), None);
    }

    #[test]
    fn the_tracked_production_header_parses() {
        // CI builds every release image with it: one the backend can't read
        // would leave /health and the startup check blind.
        let header = include_str!("../../../firmware/keys/ota_public_key.production.h");
        assert!(header_public_keys(header).is_some_and(|k| !k.is_empty()));
    }

    #[test]
    fn builds_are_refused_when_the_firmware_trusts_a_key_the_server_cant_sign_with() {
        let dir = std::env::temp_dir().join(format!("nexora-sign-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("keys")).unwrap();
        let (a, b) = (key(1), key(2));
        let write = |h: String| std::fs::write(dir.join("keys/ota_public_key.h"), h).unwrap();
        assert_eq!(status_for(&[a.clone()], &dir), Status::NoPublicKey);
        write(old_header_for(&a));
        assert_eq!(status_for(&[a.clone()], &dir), Status::Ok);
        assert_eq!(status_for(&[b.clone()], &dir), Status::Mismatch);
        assert_eq!(status_for(&[], &dir), Status::NoKey);
        // Rotating: the server holds both before the firmware trusts both...
        assert_eq!(status_for(&[a.clone(), b.clone()], &dir), Status::Ok, "an extra signing key is fine");
        write(header_for(&[&a, &b]));
        assert_eq!(status_for(&[a.clone(), b.clone()], &dir), Status::Ok);
        // ...and must not drop one the firmware still trusts.
        assert_eq!(status_for(&[b.clone()], &dir), Status::Mismatch);
        write(header_for(&[&b]));
        assert_eq!(status_for(&[b], &dir), Status::Ok, "old key retired from both");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn says_which_keys_devices_still_need() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        // Mid-rotation: old "aaaa0000", new "bbbb0000".
        let r = report_for(
            &s(&["aaaa0000", "bbbb0000"]),
            &s(&["aaaa0000", "aaaa0000,bbbb0000", "aaaa0000", "bbbb0000", "cccc0000"]),
        );
        assert_eq!(r.only_trust["aaaa0000"], 2, "two devices still need the old key");
        assert_eq!(r.only_trust["bbbb0000"], 1);
        assert_eq!((r.unsignable, r.reporting), (1, 5));
        // Everyone updated: the old key can go.
        let r = report_for(&s(&["aaaa0000", "bbbb0000"]), &s(&["aaaa0000,bbbb0000", "bbbb0000"]));
        assert_eq!(r.only_trust["aaaa0000"], 0);
        assert_eq!(key_id(&[0xab; 32]), "abababab");
    }
}
