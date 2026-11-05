//! Device logins. Every device logs in to MQTT as itself,
//! `<home id>.<device id>` with its own secret and its device id as client id,
//! and may only use its own topics (`home/<home id>/devices/<device id>/…`).
//! A secret pulled out of one device's flash, or handed to an admin to set it
//! up, reaches that one device, not the home. LAN control is signed with the
//! device's own LAN key, also not the owner's password.
//!
//! Rotation: the owner and admins are the only people ever given a device's
//! login (setup, the QR claim). When an admin loses that role, `rotate_home`
//! gives every device in the home a new secret and LAN key, sealed with the
//! device's own key (`keys`, which only the device may publish and only the
//! server may read) and kept for it on `keys/new`. A device that was offline
//! still holds an older secret: with it, it may log in as
//! `<home id>.<device id>~rekey` (client id `<device id>~rekey`), which can
//! only read `keys/new`. So can an ex-admin, who can't unseal it. Its first
//! login with the new secret ends the old ones.
//!
//! Older devices that log in with the owner's account are moved over by an
//! automatic update (`devices::migrate`).

use std::collections::BTreeMap;

use aes_gcm::{
    Aes256Gcm, Key, Nonce,
    aead::{Aead, AeadCore, KeyInit, OsRng, Payload},
};
use diesel::prelude::*;
use rand::RngCore;
use rumqttc::{AsyncClient, QoS};
use serde_json::json;

use crate::schema::{device_logins, device_migrations, managed_devices, retired_device_logins};

pub const REKEY: &str = "~rekey";
/// Older secrets kept for a device that hasn't picked up its new ones (it can
/// miss a rotation or two while offline).
const MAX_PREV: usize = 4;

pub struct DeviceLogin {
    pub user: String,
    pub secret: String,
    pub lan_key: String,
}

fn random_hex(len: usize) -> String {
    let mut bytes = vec![0u8; len];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex(&bytes)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

fn random_secret() -> String {
    random_hex(24)
}

pub fn username(home_id: &str, device_id: &str) -> String {
    format!("{home_id}.{device_id}")
}

/// `<home id>.<device id>` back into its parts.
pub fn parse_username(username: &str) -> Option<(&str, &str)> {
    username
        .split_once('.')
        .filter(|(h, d)| !h.is_empty() && !d.is_empty() && !d.contains('~'))
}

/// `<home id>.<device id>~rekey` back into its parts.
pub fn parse_rekey(username: &str) -> Option<(&str, &str)> {
    parse_username(username.strip_suffix(REKEY)?)
}

/// A device login or a rekey login (anything but a person's account).
pub fn is_device(username: &str) -> bool {
    parse_username(username).is_some() || parse_rekey(username).is_some()
}

fn keys_topic(home_id: &str, device_id: &str) -> String {
    format!("home/{home_id}/devices/{device_id}/keys/new")
}

/// The device's login, made the first time it's needed. None when `device_id`
/// isn't a device of `home_id`.
pub fn for_device(conn: &mut SqliteConnection, home_id: &str, device_id: &str) -> QueryResult<Option<DeviceLogin>> {
    let in_home: bool = diesel::select(diesel::dsl::exists(
        managed_devices::table.filter(managed_devices::id.eq(device_id)).filter(managed_devices::user_id.eq(home_id)),
    ))
    .get_result(conn)?;
    if !in_home {
        return Ok(None);
    }
    let existing: Option<(String, String)> = device_logins::table
        .find(device_id)
        .filter(device_logins::home_id.eq(home_id))
        .select((device_logins::secret, device_logins::lan_key))
        .first(conn)
        .optional()?;
    let (secret, lan_key) = match existing {
        Some((s, k)) if !k.is_empty() => (s, k),
        Some((s, _)) => {
            let k = random_secret();
            diesel::update(device_logins::table.find(device_id)).set(device_logins::lan_key.eq(&k)).execute(conn)?;
            (s, k)
        }
        None => {
            let (s, k) = (random_secret(), random_secret());
            diesel::replace_into(device_logins::table)
                .values((
                    device_logins::device_id.eq(device_id),
                    device_logins::home_id.eq(home_id),
                    device_logins::secret.eq(&s),
                    device_logins::lan_key.eq(&k),
                ))
                .execute(conn)?;
            (s, k)
        }
    };
    Ok(Some(DeviceLogin { user: username(home_id, device_id), secret, lan_key }))
}

// ── Removing a device ─────────────────────────────────────────────────────────
//
// A device removed from its home (decommissioned or deleted) is told to wipe
// its settings and go back into setup mode, so it can be set up again (from
// its QR label, or over Bluetooth). The wipe is a retained `nvs_clear` on its
// own topic, and its login is kept, in `retired_device_logins`, allowed only
// to read that: so it gets the wipe whenever it next connects, including when
// it was offline at the time. Revoking the login outright, as before, meant a
// device that missed the one message could never get it.

/// How long a removed device can still log in to fetch its wipe.
pub const RETIRED_FOR_DAYS: i64 = 30;

pub fn nvs_clear_topic(home_id: &str, device_id: &str) -> String {
    format!("home/{home_id}/devices/{device_id}/nvs_clear")
}

/// Moves the device's login to the retired ones (call before the device row
/// goes: its login is deleted with it), and drops retired logins past their
/// time. Returns those dropped, as (home, device), so their retained wipes can
/// be cleared.
pub fn retire(conn: &mut SqliteConnection, home_id: &str, device_id: &str) -> QueryResult<Vec<(String, String)>> {
    conn.transaction(|conn| {
        let secret: Option<String> = device_logins::table
            .find(device_id)
            .filter(device_logins::home_id.eq(home_id))
            .select(device_logins::secret)
            .first(conn)
            .optional()?;
        if let Some(secret) = secret {
            diesel::replace_into(retired_device_logins::table)
                .values((
                    retired_device_logins::device_id.eq(device_id),
                    retired_device_logins::home_id.eq(home_id),
                    retired_device_logins::secret.eq(&secret),
                    retired_device_logins::retired_at.eq(chrono::Utc::now().naive_utc()),
                ))
                .execute(conn)?;
            diesel::delete(device_logins::table.find(device_id)).execute(conn)?;
        }
        let cutoff = chrono::Utc::now().naive_utc() - chrono::Duration::days(RETIRED_FOR_DAYS);
        let expired: Vec<(String, String)> = retired_device_logins::table
            .filter(retired_device_logins::retired_at.lt(cutoff))
            .select((retired_device_logins::home_id, retired_device_logins::device_id))
            .load(conn)?;
        diesel::delete(retired_device_logins::table.filter(retired_device_logins::retired_at.lt(cutoff))).execute(conn)?;
        Ok(expired)
    })
}

/// The device is being set up again under the same id: its retired login is
/// dropped. True when it had one, so the caller clears its retained wipe
/// (or the device would wipe itself again on connecting).
pub fn unretire(conn: &mut SqliteConnection, device_id: &str) -> QueryResult<bool> {
    Ok(diesel::delete(retired_device_logins::table.find(device_id)).execute(conn)? > 0)
}

/// Clears the retained wipe on a device's topic.
pub async fn clear_wipe(mqtt: &AsyncClient, home_id: &str, device_id: &str) {
    mqtt.publish(nvs_clear_topic(home_id, device_id), QoS::AtLeastOnce, true, Vec::<u8>::new()).await.ok();
}

/// Whether `username`/`password` from `clientid` is a removed device's login,
/// still within its time.
pub fn check_retired(conn: &mut SqliteConnection, username: &str, password: &str, clientid: Option<&str>) -> QueryResult<bool> {
    let Some((home_id, device_id)) = parse_username(username) else { return Ok(false) };
    if clientid != Some(device_id) {
        return Ok(false);
    }
    let cutoff = chrono::Utc::now().naive_utc() - chrono::Duration::days(RETIRED_FOR_DAYS);
    let stored: Option<String> = retired_device_logins::table
        .find(device_id)
        .filter(retired_device_logins::home_id.eq(home_id))
        .filter(retired_device_logins::retired_at.ge(cutoff))
        .select(retired_device_logins::secret)
        .first(conn)
        .optional()?;
    Ok(stored.is_some_and(|s| constant_time_eq(s.as_bytes(), password.as_bytes())))
}

/// Whether `username` is a removed device's (it then gets [`retired_acl`]).
pub fn is_retired(conn: &mut SqliteConnection, username: &str) -> QueryResult<bool> {
    let Some((home_id, device_id)) = parse_username(username) else { return Ok(false) };
    diesel::select(diesel::dsl::exists(
        retired_device_logins::table
            .filter(retired_device_logins::device_id.eq(device_id))
            .filter(retired_device_logins::home_id.eq(home_id)),
    ))
    .get_result(conn)
}

/// A removed device may only read its own wipe, from its own client id.
pub fn retired_acl(username: &str, clientid: Option<&str>, topic: &str, acc: i32) -> bool {
    let Some((home, device)) = parse_username(username) else { return false };
    (acc == 1 || acc == 4) && clientid == Some(device) && topic == nvs_clear_topic(home, device)
}

/// Every LAN key in the home, by device: for the owner's apps.
pub fn lan_keys(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<BTreeMap<String, String>> {
    let rows: Vec<(String, String)> = device_logins::table
        .filter(device_logins::home_id.eq(home_id))
        .filter(device_logins::lan_key.ne(""))
        .select((device_logins::device_id, device_logins::lan_key))
        .load(conn)?;
    Ok(rows.into_iter().collect())
}

/// Whether `username`/`password` from `clientid` is a device's current login.
/// The client id must be the device's: a second session with the same login
/// then replaces the first at the broker, so a login that leaked can't sit
/// beside the device unnoticed, and is cut off by the device's next login.
pub fn check(conn: &mut SqliteConnection, username: &str, password: &str, clientid: Option<&str>) -> QueryResult<bool> {
    let Some((home_id, device_id)) = parse_username(username) else { return Ok(false) };
    if clientid != Some(device_id) {
        return Ok(false);
    }
    let stored: Option<String> = device_logins::table
        .find(device_id)
        .filter(device_logins::home_id.eq(home_id))
        .select(device_logins::secret)
        .first(conn)
        .optional()?;
    Ok(stored.is_some_and(|s| constant_time_eq(s.as_bytes(), password.as_bytes())))
}

/// Whether `username`/`password` may fetch the device's new secrets: any of
/// its older secrets, or the current one.
pub fn check_rekey(conn: &mut SqliteConnection, username: &str, password: &str, clientid: Option<&str>) -> QueryResult<bool> {
    let Some((home_id, device_id)) = parse_rekey(username) else { return Ok(false) };
    if clientid != Some(format!("{device_id}{REKEY}").as_str()) {
        return Ok(false);
    }
    let stored: Option<(String, Option<String>)> = device_logins::table
        .find(device_id)
        .filter(device_logins::home_id.eq(home_id))
        .select((device_logins::secret, device_logins::prev_secrets))
        .first(conn)
        .optional()?;
    let Some((secret, prev)) = stored else { return Ok(false) };
    Ok(std::iter::once(secret.as_str())
        .chain(prev.as_deref().unwrap_or("").lines())
        .any(|s| !s.is_empty() && constant_time_eq(s.as_bytes(), password.as_bytes())))
}

/// The device just logged in with its current secret: its older ones end, the
/// sealed copy it no longer needs is cleared, and it no longer needs moving
/// off the owner's login.
pub fn confirm(conn: &mut SqliteConnection, mqtt: &AsyncClient, username: &str) -> QueryResult<()> {
    let Some((home_id, device_id)) = parse_username(username) else { return Ok(()) };
    let ended = diesel::update(
        device_logins::table.find(device_id).filter(device_logins::prev_secrets.is_not_null()),
    )
    .set(device_logins::prev_secrets.eq(None::<String>))
    .execute(conn)?;
    if ended > 0 {
        mqtt.try_publish(keys_topic(home_id, device_id), QoS::AtLeastOnce, true, Vec::new()).ok();
        log::info!("[login] device={device_id} picked up its new login");
    }
    // A move off the owner's login is done: its sealed login can go too.
    let moved = diesel::delete(device_migrations::table.find(device_id)).execute(conn)?;
    if moved > 0 && ended == 0 {
        mqtt.try_publish(keys_topic(home_id, device_id), QoS::AtLeastOnce, true, Vec::new()).ok();
        log::info!("[login] device={device_id} moved to its own login");
    }
    Ok(())
}

/// Ends a device's login (decommissioned: it's being wiped, and may go to
/// someone else). Setting it up again makes a new one.
pub fn revoke(conn: &mut SqliteConnection, device_id: &str) -> QueryResult<usize> {
    diesel::delete(device_logins::table.find(device_id)).execute(conn)
}

/// Whether the device has a new login it hasn't logged in with yet.
pub fn pending(conn: &mut SqliteConnection, username: &str) -> QueryResult<bool> {
    let Some((home_id, device_id)) = parse_username(username) else { return Ok(false) };
    let prev: Option<Option<String>> = device_logins::table
        .find(device_id)
        .filter(device_logins::home_id.eq(home_id))
        .select(device_logins::prev_secrets)
        .first(conn)
        .optional()?;
    Ok(matches!(prev, Some(Some(_))))
}

/// What a device's login may touch: its own topics only, from its own client
/// id. It may send its key on `keys` but never read it back, and only read
/// `keys/new`. A rekey login may only read `keys/new`.
///
/// While a new login is `pending`, the device's login may only do its key
/// exchange. The broker checks passwords only when a client connects, so a
/// session opened with the old secret (by an ex-admin, say) would otherwise
/// keep its access; this way it can do nothing but fetch what it can't open,
/// and the device's own next login, from the same client id, replaces it.
pub fn acl(username: &str, clientid: Option<&str>, topic: &str, acc: i32, pending: bool) -> bool {
    let read = acc == 1 || acc == 4;
    if let Some((home, device)) = parse_rekey(username) {
        return read && clientid == Some(format!("{device}{REKEY}").as_str()) && topic == keys_topic(home, device);
    }
    let Some((home, device)) = parse_username(username) else { return false };
    if clientid != Some(device) {
        return false;
    }
    let Some(sub) = topic.strip_prefix(&format!("home/{home}/devices/{device}/")) else { return false };
    match sub {
        "keys" => acc == 2,
        "keys/new" => read,
        _ => !pending && !sub.starts_with("keys/"),
    }
}

/// Whether `topic` is a device's key exchange, which no person's login may
/// touch, the owner's included.
pub fn is_key_topic(topic: &str) -> bool {
    matches!(device_sub(topic), Some(sub) if sub == "keys" || sub.starts_with("keys/"))
}

/// Whether `topic` is between a device and the server alone: its key exchange,
/// and the settings the server sends it (which can hold a cloud AC's login).
/// No person's login may touch these, the owner's included.
pub fn is_server_only_topic(topic: &str) -> bool {
    is_key_topic(topic) || device_sub(topic) == Some(crate::ota::settings::SUFFIX)
}

/// A device still on its home owner's login (set up before device logins)
/// doing its own key exchange and reading its settings, from its own client
/// id: how it is moved to its own login without new firmware (migrate.rs).
/// The same rules as a device login has for these topics.
pub fn owner_device_acl(username: &str, clientid: Option<&str>, topic: &str, acc: i32) -> bool {
    let read = acc == 1 || acc == 4;
    let mut parts = topic.splitn(5, '/');
    let (Some("home"), Some(home), Some("devices"), Some(device), Some(sub)) =
        (parts.next(), parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    if home != username || clientid != Some(device) {
        return false;
    }
    match sub {
        "keys" => acc == 2,
        "keys/new" => read,
        s if s == crate::ota::settings::SUFFIX => read,
        _ => false,
    }
}

/// `device_id`'s current login sealed to its key, for its `keys/new`: None if
/// it hasn't sent a key (or isn't in the home).
pub fn seal_current(conn: &mut SqliteConnection, home_id: &str, device_id: &str) -> QueryResult<Option<Sealed>> {
    let Some(login) = for_device(conn, home_id, device_id)? else { return Ok(None) };
    let key: Option<Option<String>> = device_logins::table
        .find(device_id)
        .select(device_logins::device_key)
        .first(conn)
        .optional()?;
    let Some(Some(key)) = key else { return Ok(None) };
    let plain = json!({ "user": login.user, "secret": login.secret, "lan_key": login.lan_key }).to_string();
    Ok(seal(&key, device_id, &plain).map(|payload| Sealed { topic: keys_topic(home_id, device_id), payload }))
}

/// The part of a device topic after `home/<home>/devices/<device>/`.
fn device_sub(topic: &str) -> Option<&str> {
    let mut parts = topic.splitn(5, '/');
    match (parts.next(), parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some("home"), Some(_), Some("devices"), Some(_), Some(sub)) => Some(sub),
        _ => None,
    }
}

/// A device sent its key (it does on every connect). The first one counts:
/// a different one later is logged, not taken, so a leaked login can't swap
/// in a key of its own once the device has sent the real one.
pub fn set_device_key(conn: &mut SqliteConnection, home_id: &str, device_id: &str, key_hex: &str) -> QueryResult<()> {
    let key_hex = key_hex.trim().to_ascii_lowercase();
    if unhex(&key_hex).is_none_or(|k| k.len() != 32) {
        log::warn!("[login] device={device_id} sent a malformed key");
        return Ok(());
    }
    let stored: Option<Option<String>> = device_logins::table
        .find(device_id)
        .filter(device_logins::home_id.eq(home_id))
        .select(device_logins::device_key)
        .first(conn)
        .optional()?;
    match stored {
        None => {}
        Some(None) => {
            diesel::update(device_logins::table.find(device_id)).set(device_logins::device_key.eq(&key_hex)).execute(conn)?;
        }
        Some(Some(k)) if k == key_hex => {}
        Some(Some(_)) => log::warn!("[login] device={device_id} sent a key other than the one on record; kept the first"),
    }
    Ok(())
}

/// `plain` sealed with the device's key (AES-256-GCM, bound to its id):
/// `{"n": nonce, "c": ciphertext and tag}`, both hex.
pub fn seal(key_hex: &str, device_id: &str, plain: &str) -> Option<String> {
    let key = unhex(key_hex).filter(|k| k.len() == 32)?;
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let sealed = cipher.encrypt(&nonce, Payload { msg: plain.as_bytes(), aad: device_id.as_bytes() }).ok()?;
    Some(json!({ "n": hex(&nonce), "c": hex(&sealed) }).to_string())
}

/// Inverse of `seal`, for tests (the device does this in firmware).
pub fn unseal(key_hex: &str, device_id: &str, sealed: &str) -> Option<String> {
    let key = unhex(key_hex).filter(|k| k.len() == 32)?;
    let v: serde_json::Value = serde_json::from_str(sealed).ok()?;
    let nonce = unhex(v["n"].as_str()?).filter(|n| n.len() == 12)?;
    let data = unhex(v["c"].as_str()?)?;
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    let plain = cipher.decrypt(Nonce::from_slice(&nonce), Payload { msg: &data, aad: device_id.as_bytes() }).ok()?;
    String::from_utf8(plain).ok()
}

/// A new login sealed for one device, to be kept for it on `topic`.
pub struct Sealed {
    pub topic: String,
    pub payload: String,
}

/// Gives every device in the home a new secret and LAN key, after someone who
/// may have been given them lost access. Each is sealed to the device, for
/// `deliver` to keep on its `keys/new`; its older secrets can fetch it until
/// it logs in with the new one. A device that never sent its key can't be
/// sent new ones and keeps its login (logged).
pub fn rotate_home(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<Vec<Sealed>> {
    let rows: Vec<(String, String, Option<String>, Option<String>)> = device_logins::table
        .filter(device_logins::home_id.eq(home_id))
        .select((device_logins::device_id, device_logins::secret, device_logins::prev_secrets, device_logins::device_key))
        .load(conn)?;
    let mut rotated = Vec::new();
    for (device_id, secret, prev, device_key) in rows {
        let Some(device_key) = device_key else {
            log::warn!("[login] device={device_id} never sent its key: its login can't be rotated");
            continue;
        };
        let (new_secret, new_lan_key) = (random_secret(), random_secret());
        let plain = json!({ "user": username(home_id, &device_id), "secret": new_secret, "lan_key": new_lan_key }).to_string();
        let Some(sealed) = seal(&device_key, &device_id, &plain) else {
            log::error!("[login] device={device_id}: its key on record is unusable");
            continue;
        };
        let mut older: Vec<&str> = std::iter::once(secret.as_str()).chain(prev.as_deref().unwrap_or("").lines()).collect();
        older.truncate(MAX_PREV);
        diesel::update(device_logins::table.find(&device_id))
            .set((
                device_logins::secret.eq(&new_secret),
                device_logins::lan_key.eq(&new_lan_key),
                device_logins::prev_secrets.eq(older.join("\n")),
            ))
            .execute(conn)?;
        rotated.push(Sealed { topic: keys_topic(home_id, &device_id), payload: sealed });
    }
    log::info!("[login] rotated {} device login(s) in home {home_id}", rotated.len());
    Ok(rotated)
}

/// Keeps each sealed login for its device (retained). Waits for room in the
/// client's queue rather than dropping any: a device whose old login is
/// already refused and finds nothing on `keys/new` would be locked out.
pub async fn deliver(mqtt: &AsyncClient, sealed: Vec<Sealed>) {
    for s in sealed {
        if let Err(e) = mqtt.publish(&s.topic, QoS::AtLeastOnce, true, s.payload).await {
            log::error!("[login] keeping a new login on {} failed: {e}", s.topic);
        }
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sealed_logins_open_only_with_the_devices_key_and_id() {
        let key = random_hex(32);
        let sealed = seal(&key, "lamp", "{\"secret\":\"s\"}").unwrap();
        assert_eq!(unseal(&key, "lamp", &sealed).as_deref(), Some("{\"secret\":\"s\"}"));
        assert!(unseal(&key, "fan", &sealed).is_none(), "bound to the device");
        assert!(unseal(&random_hex(32), "lamp", &sealed).is_none());
        assert!(seal("abcd", "lamp", "x").is_none());
    }

    #[test]
    fn device_logins_reach_only_their_own_topics_and_key_exchange_one_way() {
        let (u, r) = ("h.lamp", "h.lamp~rekey");
        let t = |s: &str| format!("home/h/devices/lamp/{s}");
        assert!(acl(u, Some("lamp"), &t("relay"), 2, false));
        assert!(!acl(u, Some("other"), &t("relay"), 2, false), "only from its own client id");
        assert!(acl(u, Some("lamp"), &t("keys"), 2, false));
        assert!(!acl(u, Some("lamp"), &t("keys"), 1, false), "can't read its key back");
        assert!(acl(u, Some("lamp"), &t("keys/new"), 4, false));
        assert!(!acl(u, Some("lamp"), &t("keys/new"), 2, false));
        assert!(acl(r, Some("lamp~rekey"), &t("keys/new"), 1, false));
        assert!(!acl(r, Some("lamp~rekey"), &t("relay"), 1, false), "rekey: keys/new only");
        assert!(!acl(r, Some("lamp~rekey"), &t("keys/new"), 2, false));
        assert!(!acl(r, Some("lamp"), &t("keys/new"), 1, false));
        // A new login is waiting: the key exchange and nothing else.
        assert!(!acl(u, Some("lamp"), &t("relay"), 2, true));
        assert!(!acl(u, Some("lamp"), &t("relay_cmd"), 1, true));
        assert!(acl(u, Some("lamp"), &t("keys/new"), 1, true) && acl(u, Some("lamp"), &t("keys"), 2, true));
        assert!(is_key_topic(&t("keys")) && is_key_topic(&t("keys/new")) && !is_key_topic(&t("keyset")));
        assert!(is_server_only_topic(&t("settings")) && is_server_only_topic(&t("keys")));
        assert!(!is_server_only_topic(&t("settings/applied")) && !is_server_only_topic(&t("led")));
    }
}
