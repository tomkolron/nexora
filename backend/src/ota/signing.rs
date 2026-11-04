//! Signing OTA manifests.
//!
//! A device applies an update only if its manifest is signed with the
//! Ed25519 key whose public half is built into its firmware
//! (`firmware/keys/ota_public_key.h`, NexoraOTA.cpp). The server signs with
//! `NEXORA_OTA_SIGNING_KEY` (the key's 32-byte seed, base64; made by
//! scripts/gen_ota_keys.sh). The two must be a pair: firmware built with a
//! public key the server can't sign for would refuse every update after it,
//! so builds are refused when they don't match ([`check`]).

use base64::{Engine, engine::general_purpose::STANDARD as B64};
use ed25519_dalek::{Signer, SigningKey};
use std::path::Path;
use std::sync::OnceLock;

/// Whether the server can sign updates for the firmware it builds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    /// The signing key and the firmware's public key are a pair.
    Ok,
    /// No signing key: manifests go out unsigned, and firmware with a public
    /// key would refuse them.
    NoKey,
    /// No public key in the firmware source (builds fail to compile anyway).
    NoPublicKey,
    /// The signing key isn't the firmware's public key's pair.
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

fn parse_seed(b64: &str) -> Option<SigningKey> {
    let seed: [u8; 32] = B64.decode(b64.trim()).ok()?.try_into().ok()?;
    Some(SigningKey::from_bytes(&seed))
}

fn signing_key() -> Option<&'static SigningKey> {
    static KEY: OnceLock<Option<SigningKey>> = OnceLock::new();
    KEY.get_or_init(|| {
        let raw = std::env::var("NEXORA_OTA_SIGNING_KEY").ok().filter(|s| !s.trim().is_empty())?;
        let key = parse_seed(&raw);
        if key.is_none() {
            log::error!("[ota] NEXORA_OTA_SIGNING_KEY isn't a base64 32-byte Ed25519 seed: updates go out unsigned");
        }
        key
    })
    .as_ref()
}

/// What the device checks the signature over (NexoraOTA::handleCommand).
pub fn canonical(version: &str, url: &str, sha256: &str, size: i64, expires: i64) -> String {
    format!("{version}\n{url}\n{sha256}\n{size}\n{expires}")
}

fn sign_with(key: &SigningKey, canonical: &str) -> String {
    B64.encode(key.sign(canonical.as_bytes()).to_bytes())
}

/// The manifest's signature (base64), or "" without a signing key.
pub fn sign_manifest(version: &str, url: &str, sha256: &str, size: i64, expires: i64) -> String {
    signing_key()
        .map(|k| sign_with(k, &canonical(version, url, sha256, size, expires)))
        .unwrap_or_default()
}

/// The 32-byte public key a firmware header declares
/// (`NEXORA_OTA_PUBLIC_KEY[32] = { 0x.., … }`).
pub fn header_public_key(header: &str) -> Option<[u8; 32]> {
    let body = header.split_once('{')?.1.split_once('}')?.0;
    let bytes: Vec<u8> = body
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| u8::from_str_radix(s.trim_start_matches("0x").trim_start_matches("0X"), 16).ok())
        .collect::<Option<_>>()?;
    bytes.try_into().ok()
}

fn status_for(key: Option<&SigningKey>, fw_src: &Path) -> Status {
    let header = std::fs::read_to_string(fw_src.join("keys").join("ota_public_key.h")).ok();
    let Some(public) = header.as_deref().and_then(header_public_key) else { return Status::NoPublicKey };
    match key {
        None => Status::NoKey,
        Some(k) if k.verifying_key().to_bytes() == public => Status::Ok,
        Some(_) => Status::Mismatch,
    }
}

/// Whether the server can sign updates for firmware built from `fw_src`.
pub fn status(fw_src: &Path) -> Status {
    status_for(signing_key(), fw_src)
}

/// `Err` (the reason) when firmware built from `fw_src` would refuse the
/// server's updates: it has a public key, and the server can't sign for it.
pub fn check(fw_src: &Path) -> Result<(), String> {
    match status(fw_src) {
        Status::Ok | Status::NoPublicKey => Ok(()),
        Status::NoKey => Err("NEXORA_OTA_SIGNING_KEY isn't set, but the firmware checks update signatures \
             (firmware/keys/ota_public_key.h): a device built now would refuse every update. \
             Set the key that pairs with that header (scripts/gen_ota_keys.sh)."
            .into()),
        Status::Mismatch => Err("NEXORA_OTA_SIGNING_KEY doesn't pair with firmware/keys/ota_public_key.h: \
             a device built now would refuse every update. Use the matching pair (scripts/gen_ota_keys.sh)."
            .into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signature, Verifier};

    fn key(n: u8) -> SigningKey {
        SigningKey::from_bytes(&[n; 32])
    }

    fn header_for(k: &SigningKey) -> String {
        let bytes: Vec<String> = k.verifying_key().to_bytes().iter().map(|b| format!("0x{b:02x}")).collect();
        format!(
            "#pragma once\n#include <stdint.h>\nstatic const uint8_t NEXORA_OTA_PUBLIC_KEY[32] = {{\n  {},\n}};\n",
            bytes.join(", ")
        )
    }

    #[test]
    fn signs_what_the_device_checks() {
        let k = key(7);
        let c = canonical("2026.1104.1", "https://x/firmware/b/binary?token=t", "abc", 1234, 1_800_000_000);
        assert_eq!(c, "2026.1104.1\nhttps://x/firmware/b/binary?token=t\nabc\n1234\n1800000000");
        let sig = B64.decode(sign_with(&k, &c)).unwrap();
        assert_eq!(sig.len(), 64, "what NexoraOTA's b64decode expects");
        let sig = Signature::from_bytes(&sig.try_into().unwrap());
        assert!(k.verifying_key().verify(c.as_bytes(), &sig).is_ok());
        assert!(k.verifying_key().verify(b"other", &sig).is_err());
    }

    #[test]
    fn reads_the_seed_gen_ota_keys_prints() {
        let k = key(3);
        let parsed = parse_seed(&B64.encode(k.to_bytes())).unwrap();
        assert_eq!(parsed.verifying_key(), k.verifying_key());
        assert!(parse_seed("not base64!").is_none());
        assert!(parse_seed(&B64.encode([1u8; 16])).is_none(), "too short");
    }

    #[test]
    fn reads_the_header_gen_ota_keys_writes() {
        let k = key(9);
        assert_eq!(header_public_key(&header_for(&k)), Some(k.verifying_key().to_bytes()));
        assert_eq!(header_public_key("static const uint8_t K[32] = { 0x01, 0x02 };"), None, "too short");
        assert_eq!(header_public_key("no array here"), None);
    }

    #[test]
    fn builds_are_refused_only_when_the_server_cant_sign_for_them() {
        let dir = std::env::temp_dir().join(format!("nexora-sign-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("keys")).unwrap();
        assert_eq!(status_for(Some(&key(1)), &dir), Status::NoPublicKey);
        std::fs::write(dir.join("keys/ota_public_key.h"), header_for(&key(1))).unwrap();
        assert_eq!(status_for(Some(&key(1)), &dir), Status::Ok);
        assert_eq!(status_for(Some(&key(2)), &dir), Status::Mismatch);
        assert_eq!(status_for(None, &dir), Status::NoKey);
        std::fs::remove_dir_all(dir).ok();
    }
}
