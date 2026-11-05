//! Moving devices off the owner's login. Devices set up before device logins
//! log in to MQTT with the owner's account, so their flash holds the owner's
//! password. When one connects that way (the owner's login, its own device id
//! as client id) it is updated to the generic image, like any update. That
//! image sends the device's key on every connect, even on the owner's login
//! (`login::owner_device_acl` lets it); once it has, the server seals the
//! device's own login to that key on its `keys/new` (`key_received`), and the
//! device saves it and restarts. Its first login as itself ends the move
//! (`login::confirm`). No firmware is compiled for it.
//!
//! Only devices this server has built or sent firmware for: a
//! device running firmware flashed some other way isn't overwritten.

use actix_web::web;
use chrono::Utc;
use diesel::prelude::*;
use rumqttc::AsyncClient;

use crate::db::DbPool;
use crate::schema::{device_migrations, managed_devices};

/// Builds tried per device before leaving it to the owner.
pub const MAX_ATTEMPTS: i32 = 3;
/// Time between tries, so a device reconnecting in a loop doesn't queue a
/// build each time.
const RETRY_AFTER: chrono::Duration = chrono::Duration::hours(6);

/// Whether `device_id`, just logged in with the owner's account of `home_id`,
/// should be rebuilt now; if so the try is recorded.
pub fn due(conn: &mut SqliteConnection, home_id: &str, device_id: &str) -> QueryResult<bool> {
    let in_home: bool = diesel::select(diesel::dsl::exists(
        managed_devices::table.filter(managed_devices::id.eq(device_id)).filter(managed_devices::user_id.eq(home_id)),
    ))
    .get_result(conn)?;
    if !in_home {
        return Ok(false);
    }
    let ours = crate::ota::db::latest_success_build(conn, device_id)?.is_some();
    if !ours {
        return Ok(false);
    }
    let now = Utc::now().naive_utc();
    conn.immediate_transaction(|conn| {
        let row: Option<(i32, Option<chrono::NaiveDateTime>)> = device_migrations::table
            .find(device_id)
            .select((device_migrations::attempts, device_migrations::last_attempt_at))
            .first(conn)
            .optional()?;
        let attempts = match row {
            Some((n, _)) if n >= MAX_ATTEMPTS => return Ok(false),
            Some((_, Some(at))) if now - at < RETRY_AFTER => return Ok(false),
            Some((n, _)) => n,
            None => 0,
        };
        diesel::replace_into(device_migrations::table)
            .values((
                device_migrations::device_id.eq(device_id),
                device_migrations::home_id.eq(home_id),
                device_migrations::attempts.eq(attempts + 1),
                device_migrations::last_attempt_at.eq(now),
            ))
            .execute(conn)?;
        Ok(true)
    })
}

/// Whether `device_id` is being moved off the owner's login (it has logged
/// in as the owner and not yet as itself).
pub fn pending(conn: &mut SqliteConnection, device_id: &str) -> QueryResult<bool> {
    diesel::select(diesel::dsl::exists(device_migrations::table.find(device_id))).get_result(conn)
}

/// Called when the owner's login connects with `clientid`: if that's one of
/// the home's devices due a move, updates it in the background.
pub fn seen(pool: &web::Data<DbPool>, mqtt: &web::Data<AsyncClient>, home_id: &str, clientid: &str) {
    let Ok(mut conn) = pool.get() else { return };
    match due(&mut conn, home_id, clientid) {
        Ok(true) => {}
        Ok(false) => return,
        Err(e) => {
            log::error!("[migrate] device={clientid}: {e}");
            return;
        }
    }
    drop(conn);
    log::info!("[migrate] device={clientid} logs in as the owner: updating it to move it to its own login");
    let (pool, mqtt) = (pool.clone(), mqtt.clone());
    let (home_id, device_id) = (home_id.to_string(), clientid.to_string());
    actix_web::rt::spawn(async move {
        let body = crate::ota::web::BuildBody { deploy: true, ..Default::default() };
        let res = crate::ota::web::start_build(pool, mqtt, home_id, device_id.clone(), body).await;
        if !res.status().is_success() {
            log::warn!("[migrate] device={device_id}: update not started ({})", res.status());
        }
    });
}

/// A device sent its key on `keys`. If it's being moved off the owner's login,
/// its own login is sealed to that key and kept on its `keys/new`.
pub fn key_received(conn: &mut SqliteConnection, mqtt: &AsyncClient, home_id: &str, device_id: &str, key_hex: &str) {
    match pending(conn, device_id) {
        Ok(true) => {}
        Ok(false) => return,
        Err(e) => {
            log::error!("[migrate] device={device_id}: {e}");
            return;
        }
    }
    let sealed = (|| {
        // Its login may not exist yet (it was set up with the owner's), and
        // ingest only records a key for a device that has one.
        crate::devices::login::for_device(conn, home_id, device_id)?;
        crate::devices::login::set_device_key(conn, home_id, device_id, key_hex)?;
        crate::devices::login::seal_current(conn, home_id, device_id)
    })();
    match sealed {
        Ok(Some(s)) => {
            log::info!("[migrate] device={device_id}: its own login is waiting for it on keys/new");
            mqtt.try_publish(s.topic, rumqttc::QoS::AtLeastOnce, true, s.payload).ok();
        }
        Ok(None) => log::warn!("[migrate] device={device_id}: no usable key to seal its login to"),
        Err(e) => log::error!("[migrate] device={device_id}: {e}"),
    }
}
