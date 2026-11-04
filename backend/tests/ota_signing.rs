//! OTA manifests are signed so a device accepts them: each signature verifies
//! with one of the public keys built into its firmware, over exactly the
//! fields NexoraOTA::handleCommand checks (version, url, sha256, size,
//! expires). With two keys (mid-rotation) both sign, and the server can say
//! which devices still need the old one.

mod common;

use base64::{Engine, engine::general_purpose::STANDARD as B64};
use common::*;
use ed25519_dalek::{Signature, SigningKey, Verifier};
use nexora::ota::models::FirmwareBuild;
use serde_json::{Value, json};

fn old_key() -> SigningKey {
    SigningKey::from_bytes(&[42u8; 32])
}
fn new_key() -> SigningKey {
    SigningKey::from_bytes(&[43u8; 32])
}

/// Mid-rotation: the server holds the old key and the new one.
fn with_keys() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        init_env();
        // SAFETY: set before anything in this binary reads them.
        unsafe {
            std::env::set_var(
                "NEXORA_OTA_SIGNING_KEY",
                format!("{},{}", B64.encode(old_key().to_bytes()), B64.encode(new_key().to_bytes())),
            );
        }
    });
}

fn verifies(key: &SigningKey, canonical: &str, sig_b64: &str) -> bool {
    let Ok(raw) = B64.decode(sig_b64) else { return false };
    let Ok(raw) = <[u8; 64]>::try_from(raw) else { return false };
    key.verifying_key().verify(canonical.as_bytes(), &Signature::from_bytes(&raw)).is_ok()
}

#[test]
fn manifests_carry_signatures_the_device_accepts() {
    with_keys();
    let build = FirmwareBuild {
        id: "b1".into(),
        user_id: "home".into(),
        device_id: "dev".into(),
        version: "2026.1104.120000".into(),
        status: "success".into(),
        sha256: Some("ab".repeat(32)),
        size: Some(1_234_567),
        artifact_path: None,
        log: None,
        created_at: chrono::Utc::now().naive_utc(),
        board: Some("c3_supermini".into()),
        started_at: None,
        finished_at: None,
    };
    let (topic, payload) = nexora::ota::auto::manifest("home", "dev", &build);
    assert_eq!(topic, "home/home/devices/dev/ota/cmd");
    let m: Value = serde_json::from_slice(&payload).unwrap();

    // What the device checks, built the way it builds it.
    let canonical = format!(
        "{}\n{}\n{}\n{}\n{}",
        m["version"].as_str().unwrap(),
        m["url"].as_str().unwrap(),
        m["sha256"].as_str().unwrap(),
        m["size"].as_u64().unwrap(),
        m["expires"].as_u64().unwrap(),
    );
    // Firmware that trusts only the old key (built before the rotation) reads
    // `signature`; newer firmware tries every one in `signatures`.
    assert!(verifies(&old_key(), &canonical, m["signature"].as_str().unwrap()));
    let sigs: Vec<&str> = m["signatures"].as_array().unwrap().iter().map(|s| s.as_str().unwrap()).collect();
    assert_eq!(sigs.len(), 2);
    assert!(sigs.iter().any(|s| verifies(&old_key(), &canonical, s)), "devices on the old key accept it");
    assert!(sigs.iter().any(|s| verifies(&new_key(), &canonical, s)), "devices on the new key accept it");

    // A wrong signature is refused: any field changed in transit, or a key
    // the firmware doesn't trust.
    let tampered = canonical.replace("1234567", "1234568");
    assert!(!sigs.iter().any(|s| verifies(&old_key(), &tampered, s) || verifies(&new_key(), &tampered, s)));
    let stranger = SigningKey::from_bytes(&[7u8; 32]);
    assert!(!sigs.iter().any(|s| verifies(&stranger, &canonical, s)), "only its pairs accept it");
    let forged = B64.encode(stranger.sign(canonical.as_bytes()).to_bytes());
    assert!(!verifies(&old_key(), &canonical, &forged) && !verifies(&new_key(), &canonical, &forged));
}

use ed25519_dalek::Signer;

#[actix_web::test]
async fn the_server_says_which_devices_still_need_the_old_key() {
    with_keys();
    let ctx = Ctx::new();
    let app = app!(ctx);
    let owner = ctx.user("olivia");
    let room = send(&app, "POST", "/templates", As::Bearer(&owner), Some(&json!({"name": "Hall"}))).await.1["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut devices = Vec::new();
    for name in ["a", "b", "c"] {
        let (s, d) = send(&app, "POST", "/devices", As::Bearer(&owner), Some(&json!({"name": name, "template_id": room}))).await;
        assert_eq!(s, 201);
        devices.push(d["id"].as_str().unwrap().to_string());
    }
    let id = |k: &SigningKey| nexora::ota::signing::key_id(&k.verifying_key().to_bytes());
    let (old, new) = (id(&old_key()), id(&new_key()));
    // As devices report on ota/keys: one not updated yet, two updated.
    for (device, keys) in [(&devices[0], old.clone()), (&devices[1], format!("{old},{new}")), (&devices[2], format!("{old},{new}"))] {
        nexora::ota::signing::record_device_keys(&mut ctx.conn(), &owner.id, device, &keys).unwrap();
    }
    // A report for a device the home doesn't have is ignored.
    nexora::ota::signing::record_device_keys(&mut ctx.conn(), &owner.id, "not-a-device", &old).unwrap();

    let admin = ctx.app_admin();
    let (s, r) = send(&app, "GET", "/admin/ota-keys", As::Bearer(&admin), None).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!(r["signing"], json!([old, new]));
    assert_eq!(r["only_trust"][&old], 1, "one device still needs the old key: keep it");
    assert_eq!(r["only_trust"][&new], 0);
    assert_eq!((r["unsignable"].clone(), r["reporting"].clone()), (json!(0), json!(3)));

    // It updates: the old key can be retired.
    nexora::ota::signing::record_device_keys(&mut ctx.conn(), &owner.id, &devices[0], &format!("{old},{new}")).unwrap();
    let (_, r) = send(&app, "GET", "/admin/ota-keys", As::Bearer(&admin), None).await;
    assert_eq!(r["only_trust"][&old], 0);

    // Only app admins see it.
    assert_eq!(send(&app, "GET", "/admin/ota-keys", As::Bearer(&owner), None).await.0, 404);
}
