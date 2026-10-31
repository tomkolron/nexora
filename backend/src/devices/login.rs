//! Device logins. Every device logs in to MQTT as itself,
//! `<home id>.<device id>` with its own secret, and may only use its own
//! topics (`home/<home id>/devices/<device id>/…`). A secret pulled out of
//! one device's flash, or read by an admin in its sketch, reaches that one
//! device, not the home. LAN control is signed with a per-home key, also not
//! the owner's password.
//!
//! Older devices that log in with the owner's account still work (that's the
//! owner's own login); they move over when rebuilt or set up again.

use diesel::prelude::*;
use rand::RngCore;

use crate::schema::{device_logins, home_lan_keys, managed_devices};

pub struct DeviceLogin {
    pub user: String,
    pub secret: String,
    pub lan_key: String,
}

fn random_secret() -> String {
    let mut bytes = [0u8; 24];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn username(home_id: &str, device_id: &str) -> String {
    format!("{home_id}.{device_id}")
}

/// `<home id>.<device id>` back into its parts.
pub fn parse_username(username: &str) -> Option<(&str, &str)> {
    username.split_once('.').filter(|(h, d)| !h.is_empty() && !d.is_empty())
}

/// The home's LAN key, made the first time it's needed.
pub fn lan_key(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<String> {
    let existing: Option<String> =
        home_lan_keys::table.find(home_id).select(home_lan_keys::lan_key).first(conn).optional()?;
    if let Some(k) = existing {
        return Ok(k);
    }
    let key = random_secret();
    diesel::insert_into(home_lan_keys::table)
        .values((home_lan_keys::home_id.eq(home_id), home_lan_keys::lan_key.eq(&key)))
        .on_conflict_do_nothing()
        .execute(conn)?;
    home_lan_keys::table.find(home_id).select(home_lan_keys::lan_key).first(conn)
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
    let existing: Option<String> = device_logins::table
        .find(device_id)
        .filter(device_logins::home_id.eq(home_id))
        .select(device_logins::secret)
        .first(conn)
        .optional()?;
    let secret = match existing {
        Some(s) => s,
        None => {
            let s = random_secret();
            diesel::replace_into(device_logins::table)
                .values((
                    device_logins::device_id.eq(device_id),
                    device_logins::home_id.eq(home_id),
                    device_logins::secret.eq(&s),
                ))
                .execute(conn)?;
            s
        }
    };
    Ok(Some(DeviceLogin { user: username(home_id, device_id), secret, lan_key: lan_key(conn, home_id)? }))
}

/// Whether `username`/`password` is a device's current login.
pub fn check(conn: &mut SqliteConnection, username: &str, password: &str) -> QueryResult<bool> {
    let Some((home_id, device_id)) = parse_username(username) else { return Ok(false) };
    let stored: Option<String> = device_logins::table
        .find(device_id)
        .filter(device_logins::home_id.eq(home_id))
        .select(device_logins::secret)
        .first(conn)
        .optional()?;
    Ok(stored.is_some_and(|s| constant_time_eq(s.as_bytes(), password.as_bytes())))
}

/// Ends a device's login (decommissioned: it's being wiped, and may go to
/// someone else). Setting it up again makes a new one.
pub fn revoke(conn: &mut SqliteConnection, device_id: &str) -> QueryResult<usize> {
    diesel::delete(device_logins::table.find(device_id)).execute(conn)
}

/// What a device's login may touch: its own topics only.
pub fn acl(username: &str, topic: &str) -> bool {
    parse_username(username).is_some_and(|(home, device)| topic.starts_with(&format!("home/{home}/devices/{device}/")))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}
