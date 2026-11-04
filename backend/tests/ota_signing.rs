//! OTA manifests are signed so a device accepts them: the signature verifies
//! with the public key built into its firmware, over exactly the fields
//! NexoraOTA::handleCommand checks (version, url, sha256, size, expires).

use base64::{Engine, engine::general_purpose::STANDARD as B64};
use ed25519_dalek::{Signature, SigningKey, Verifier};
use nexora::ota::models::FirmwareBuild;
use serde_json::Value;

fn key() -> SigningKey {
    SigningKey::from_bytes(&[42u8; 32])
}

#[test]
fn manifests_carry_a_signature_the_device_accepts() {
    // SAFETY: this test binary's only test; set before anything reads it.
    unsafe {
        std::env::set_var("NEXORA_OTA_SIGNING_KEY", B64.encode(key().to_bytes()));
        // The manifest's download token is signed with it.
        std::env::set_var("SESSION_SECRET_KEY", "test-secret-test-secret-test-secret");
    }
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
    let sig = B64.decode(m["signature"].as_str().unwrap()).expect("base64 signature");
    assert_eq!(sig.len(), 64);
    let sig = Signature::from_bytes(&sig.try_into().unwrap());
    assert!(key().verifying_key().verify(canonical.as_bytes(), &sig).is_ok(), "the device would reject it");

    // Any field changed in transit fails.
    let tampered = canonical.replace("1234567", "1234568");
    assert!(key().verifying_key().verify(tampered.as_bytes(), &sig).is_err());
    let other = SigningKey::from_bytes(&[7u8; 32]);
    assert!(other.verifying_key().verify(canonical.as_bytes(), &sig).is_err(), "only its pair accepts it");
}
