//! Persisting what devices publish.
//!
//! The MQTT event loop must never wait on the database: if it does, the 30 s
//! keepalive can lapse during a slow write, the broker drops the backend, and
//! everything published until the reconnect is lost. So the loop only parses
//! the topic and hands the message to a bounded channel; a dedicated thread
//! drains it in batches, one transaction per batch, on its own connection so
//! it never waits behind request handlers for one from the pool.

use std::collections::HashSet;
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender, TrySendError, sync_channel};
use std::time::{Duration, Instant};

use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::{AsyncClient, QoS};

use super::db::{insert_sensor_reading, upsert_device_state};
use crate::schema::{template_components, templates};

/// Messages buffered while the writer is busy. Beyond this the event loop drops
/// rather than blocks.
const QUEUE_CAPACITY: usize = 10_000;
/// Most messages written in one transaction.
const MAX_BATCH: usize = 500;
/// History kept per (device, topic).
pub const READINGS_PER_TOPIC: i64 = 5000;
/// Tries per batch before it is dropped (waits 0.25 s, 0.5 s, 1 s, 2 s between).
const WRITE_ATTEMPTS: u32 = 5;
const PRUNE_EVERY: Duration = Duration::from_secs(600);
/// How long the set of charted topics is reused before re-reading it.
const CHARTED_TTL: Duration = Duration::from_secs(60);
/// Component types whose values are kept as history (rendered by SensorChart).
const CHARTED_TYPES: [&str; 2] = ["gauge", "sensor"];

#[derive(Debug, Clone, PartialEq)]
pub struct Incoming {
    pub user_id: String,
    pub device_id: String,
    pub suffix: String,
    pub payload: String,
    /// Delivered from the broker's retained store (on (re)subscribe) rather
    /// than published just now. Set by the event loop; parse() leaves it false.
    pub retained: bool,
}

impl Incoming {
    /// Parses `home/{user}/devices/{device}/{suffix…}`.
    pub fn parse(topic: &str, payload: &[u8]) -> Option<Self> {
        let parts: Vec<&str> = topic.splitn(5, '/').collect();
        if parts.len() != 5 || parts[0] != "home" || parts[2] != "devices" {
            return None;
        }
        Some(Self {
            user_id: parts[1].to_string(),
            device_id: parts[3].to_string(),
            suffix: parts[4].to_string(),
            payload: std::str::from_utf8(payload).unwrap_or("").trim().to_string(),
            retained: false,
        })
    }
}

#[derive(Clone)]
pub struct IngestQueue(SyncSender<Incoming>);

impl IngestQueue {
    /// Never blocks. Returns false if the message was dropped.
    pub fn push(&self, msg: Incoming) -> bool {
        match self.0.try_send(msg) {
            Ok(()) => true,
            Err(TrySendError::Full(m)) => {
                log::warn!("[ingest] queue full — dropped {}/{}", m.device_id, m.suffix);
                false
            }
            Err(TrySendError::Disconnected(_)) => {
                log::error!("[ingest] writer thread is gone");
                false
            }
        }
    }
}

/// Starts the writer thread and returns the queue the event loop feeds.
pub fn start(mqtt: AsyncClient) -> IngestQueue {
    let (tx, rx) = sync_channel(QUEUE_CAPACITY);
    std::thread::Builder::new()
        .name("mqtt-ingest".into())
        .spawn(move || run_writer(rx, mqtt))
        .expect("spawn mqtt-ingest thread");
    IngestQueue(tx)
}

/// Opens the writer's connection, retrying until it succeeds. Messages keep
/// queueing meanwhile; the bounded channel is the back-pressure.
fn connect() -> SqliteConnection {
    let mut delay = Duration::from_millis(500);
    loop {
        match crate::db::establish_dedicated() {
            Ok(c) => return c,
            Err(e) => {
                log::error!("[ingest] cannot open the database, retrying in {delay:?}: {e}");
                std::thread::sleep(delay);
                delay = (delay * 2).min(Duration::from_secs(10));
            }
        }
    }
}

fn run_writer(rx: Receiver<Incoming>, mqtt: AsyncClient) {
    let mut conn = connect();
    let mut charted = ChartedTopics::default();
    let mut last_prune = Instant::now() - PRUNE_EVERY;
    loop {
        let first = match rx.recv_timeout(Duration::from_secs(30)) {
            Ok(m) => Some(m),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        let mut batch: Vec<Incoming> = first.into_iter().collect();
        while batch.len() < MAX_BATCH {
            match rx.try_recv() {
                Ok(m) => batch.push(m),
                Err(_) => break,
            }
        }

        if !batch.is_empty() {
            let online = write_with_retry(&mut conn, &batch, &mut charted);
            for (user_id, device_id) in online {
                deliver_waiting_build(&mut conn, &mqtt, &user_id, &device_id);
            }
            // A device being moved off the owner's login sent its key: send it
            // its own login (devices::migrate).
            for m in batch.iter().filter(|m| m.suffix == "keys") {
                crate::devices::migrate::key_received(&mut conn, &mqtt, &m.user_id, &m.device_id, &m.payload);
            }
            // An OTA report can end an update (or fail it): tell every client.
            let mut reported = HashSet::new();
            for m in batch.iter().filter(|m| m.suffix == "fw" || m.suffix == "ota/status") {
                if reported.insert((&m.user_id, &m.device_id)) {
                    crate::ota::state::try_publish(&mut conn, &mqtt, &m.user_id, &m.device_id);
                }
            }
        }

        if last_prune.elapsed() >= PRUNE_EVERY {
            match prune_readings(&mut conn, READINGS_PER_TOPIC) {
                Ok(n) if n > 0 => log::info!("[ingest] pruned {n} old sensor readings"),
                Ok(_) => {}
                Err(e) => log::error!("[ingest] prune failed: {e}"),
            }
            last_prune = Instant::now();
        }
    }
}

/// Retries a batch whose transaction failed (the database stayed locked past
/// busy_timeout) instead of dropping it at the first try.
fn write_with_retry(
    conn: &mut SqliteConnection,
    batch: &[Incoming],
    charted: &mut ChartedTopics,
) -> Vec<(String, String)> {
    let mut delay = Duration::from_millis(250);
    for attempt in 1..=WRITE_ATTEMPTS {
        match write_batch(conn, batch, charted) {
            Ok(online) => return online,
            Err(e) if attempt < WRITE_ATTEMPTS => {
                log::warn!("[ingest] batch of {} failed, retrying in {delay:?}: {e}", batch.len());
                std::thread::sleep(delay);
                delay *= 2;
            }
            Err(e) => log::error!("[ingest] batch of {} dropped: {e}", batch.len()),
        }
    }
    Vec::new()
}

/// Writes one batch in a single transaction. Returns the devices that reported
/// "online", in order, so a waiting build can be delivered after the commit.
/// A message that fails on its own is logged and skipped; Err means the
/// transaction itself failed and nothing was written.
///
/// BEGIN IMMEDIATE takes the write lock up front, so a database locked past
/// busy_timeout fails here as Err (and is retried) rather than inside
/// write_one, where it would be logged per message and the batch lost.
pub fn write_batch(
    conn: &mut SqliteConnection,
    batch: &[Incoming],
    charted: &mut ChartedTopics,
) -> QueryResult<Vec<(String, String)>> {
    let now = chrono::Utc::now().naive_utc();
    let online = conn.immediate_transaction(|conn| {
        let mut online = Vec::new();
        let mut seen = HashSet::new();
        for m in batch {
            if let Err(e) = write_one(conn, m, charted, now) {
                log::error!("[ingest] {}/{}: {e}", m.device_id, m.suffix);
            }
            if m.suffix == "status" && m.payload == "online" {
                online.push((m.user_id.clone(), m.device_id.clone()));
            }
            if !m.retained && crate::health::db::is_from_device(&m.suffix, &m.payload) {
                seen.insert((m.user_id.as_str(), m.device_id.as_str()));
            }
        }
        // Once per device per batch, not per message.
        for (user_id, device_id) in seen {
            if let Err(e) = crate::health::db::touch_seen(conn, user_id, device_id, now) {
                log::error!("[ingest] {device_id} last-seen: {e}");
            }
        }
        Ok::<_, diesel::result::Error>(online)
    })?;
    // After the commit, so a batch that's retried doesn't log its lines twice.
    record_logs(batch, now);
    Ok(online)
}

/// Keeps what devices published on `log` (devices::logs). A retained line is
/// an old one replayed, not news.
fn record_logs(batch: &[Incoming], now: chrono::NaiveDateTime) {
    for m in batch.iter().filter(|m| m.suffix == "log" && !m.retained && !m.payload.is_empty()) {
        crate::devices::logs::record(&m.user_id, &m.device_id, &m.payload, now);
    }
}

fn write_one(
    conn: &mut SqliteConnection,
    m: &Incoming,
    charted: &mut ChartedTopics,
    now: chrono::NaiveDateTime,
) -> QueryResult<()> {
    // OTA reports (fw / ota/status) feed device_firmware + ota_events.
    if crate::ota::db::record_report(conn, &m.user_id, &m.device_id, &m.suffix, &m.payload)? {
        return Ok(());
    }
    // Connection status and the health heartbeat feed device_health.
    if crate::health::db::observe(conn, m, now)? {
        return Ok(());
    }
    // A device's key for sealing its new logins (devices/login.rs); keys/new
    // is the server's own sealed copy for it.
    if m.suffix == "keys" {
        return crate::devices::login::set_device_key(conn, &m.user_id, &m.device_id, &m.payload);
    }
    if m.suffix.starts_with("keys/") {
        return Ok(());
    }
    // The OTA signing keys its firmware trusts (ota/signing.rs).
    if m.suffix == "ota/keys" {
        return crate::ota::signing::record_device_keys(conn, &m.user_id, &m.device_id, &m.payload);
    }
    // Kept for the monitoring panel by write_batch, once the batch commits.
    if m.suffix == "log" {
        log::debug!("[device] {}: {}", m.device_id, m.payload);
        return Ok(());
    }
    // ota/cmd and ota/state are the backend's own messages and debug is the
    // app asking the device for its system info (we subscribe to home/#), not
    // device state — storing ota/cmd would sync a download token to clients.
    // ping and restart are likewise requests *to* the device.
    if m.suffix == "status"
        || m.suffix == "pong"
        || m.suffix == "ota/cmd"
        || m.suffix == "ota/state"
        || m.suffix == "debug"
        || m.suffix == "restart"
        || m.suffix == "ping"
        || m.suffix.starts_with("bridge/")
        // presence/cfg is the backend's own retained scanner setting.
        || m.suffix.starts_with("presence/")
        // The backend's own retained settings (they can hold an AUX login),
        // and the device's echo of which it runs.
        || m.suffix == crate::ota::settings::SUFFIX
        || m.suffix == "settings/applied"
        || m.payload.is_empty()
    {
        return Ok(());
    }
    let key = format!("{}/{}", m.device_id, m.suffix);
    upsert_device_state(conn, &m.user_id, &key, &m.payload)?;
    if let Ok(val) = m.payload.parse::<f64>() {
        if charted.contains(conn, &m.user_id, &m.suffix) {
            insert_sensor_reading(conn, &m.user_id, &m.device_id, &m.suffix, val)?;
        }
    }
    Ok(())
}

fn deliver_waiting_build(
    conn: &mut SqliteConnection,
    mqtt: &AsyncClient,
    user_id: &str,
    device_id: &str,
) {
    let Ok(Some(build)) = crate::ota::auto::plan(conn, user_id, device_id) else {
        return;
    };
    let (topic, payload) = crate::ota::auto::manifest(user_id, device_id, &build);
    match mqtt.try_publish(&topic, QoS::AtLeastOnce, false, payload) {
        Ok(()) => {
            crate::ota::auto::record(conn, user_id, device_id, &build).ok();
            crate::ota::state::try_publish(conn, mqtt, user_id, device_id);
            log::info!("[ota] auto-triggered v{} → device={device_id}", build.version);
        }
        Err(e) => log::error!("[ota] auto-trigger publish failed for device={device_id}: {e}"),
    }
}

/// The (user, topic suffix) pairs that belong to charted components. Anything
/// else numeric — toggles, dimmer levels, AC setpoints — is state, not history.
#[derive(Default)]
pub struct ChartedTopics {
    set: HashSet<(String, String)>,
    loaded_at: Option<Instant>,
}

impl ChartedTopics {
    fn contains(&mut self, conn: &mut SqliteConnection, user_id: &str, suffix: &str) -> bool {
        let stale = self.loaded_at.is_none_or(|t| t.elapsed() >= CHARTED_TTL);
        if stale {
            match load_charted(conn) {
                Ok(set) => {
                    self.set = set;
                    self.loaded_at = Some(Instant::now());
                }
                Err(e) => log::error!("[ingest] loading charted topics: {e}"),
            }
        }
        self.set.contains(&(user_id.to_string(), suffix.to_string()))
    }
}

fn load_charted(conn: &mut SqliteConnection) -> QueryResult<HashSet<(String, String)>> {
    Ok(template_components::table
        .inner_join(templates::table.on(template_components::template_id.eq(templates::id)))
        .filter(template_components::component_type.eq_any(CHARTED_TYPES))
        .select((templates::user_id, template_components::topic_suffix))
        .load::<(String, String)>(conn)?
        .into_iter()
        .collect())
}

/// Keeps the newest `keep` readings per (user, device, topic).
pub fn prune_readings(conn: &mut SqliteConnection, keep: i64) -> QueryResult<usize> {
    diesel::sql_query(
        "DELETE FROM sensor_readings WHERE id IN (
           SELECT id FROM (
             SELECT id, ROW_NUMBER() OVER (
               PARTITION BY user_id, device_id, topic ORDER BY recorded_at DESC, id DESC
             ) AS rn
             FROM sensor_readings
           ) WHERE rn > ?
         )",
    )
    .bind::<diesel::sql_types::BigInt, _>(keep)
    .execute(conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{device_states, sensor_readings};
    use diesel::connection::SimpleConnection;
    use diesel_migrations::MigrationHarness;

    fn test_conn() -> SqliteConnection {
        let mut conn = SqliteConnection::establish(":memory:").unwrap();
        conn.run_pending_migrations(crate::db::MIGRATIONS).unwrap();
        conn.batch_execute(
            "INSERT INTO users (id, name, email, mqtt_secret, created_at)
               VALUES ('u1', 'T', 't@x', 's', '2026-01-01 00:00:00');
             INSERT INTO templates (id, user_id, name, position, created_at, updated_at)
               VALUES ('r1', 'u1', 'Room', 0, '2026-01-01 00:00:00', '2026-01-01 00:00:00');
             INSERT INTO template_components
                 (id, template_id, component_type, label, topic_suffix, config,
                  grid_x, grid_y, grid_w, grid_h, created_at, updated_at)
               VALUES
                 ('c1', 'r1', 'gauge',  'Temp', 'temp', '{}', 0, 0, 2, 2, '2026-01-01 00:00:00', '2026-01-01 00:00:00'),
                 ('c2', 'r1', 'toggle', 'Lamp', 'lamp', '{}', 0, 0, 2, 2, '2026-01-01 00:00:00', '2026-01-01 00:00:00');",
        )
        .unwrap();
        conn
    }

    fn msg(suffix: &str, payload: &str) -> Incoming {
        Incoming::parse(&format!("home/u1/devices/d1/{suffix}"), payload.as_bytes()).unwrap()
    }

    fn readings(conn: &mut SqliteConnection, topic: &str) -> i64 {
        sensor_readings::table
            .filter(sensor_readings::topic.eq(topic))
            .count()
            .get_result(conn)
            .unwrap()
    }

    fn state(conn: &mut SqliteConnection, key: &str) -> Option<String> {
        device_states::table
            .filter(device_states::device_id.eq(key))
            .select(device_states::state)
            .first(conn)
            .ok()
    }

    #[test]
    fn parses_device_topics_and_ignores_others() {
        let m = Incoming::parse("home/u1/devices/d1/ac/temp", b" 22.5 \n").unwrap();
        assert_eq!((m.user_id.as_str(), m.device_id.as_str()), ("u1", "d1"));
        assert_eq!((m.suffix.as_str(), m.payload.as_str()), ("ac/temp", "22.5"));
        assert!(Incoming::parse("home/u1/builds/b1", b"{}").is_none());
        assert!(Incoming::parse("other/u1/devices/d1/x", b"1").is_none());
    }

    #[test]
    fn gauges_keep_history_and_toggles_only_keep_state() {
        let mut conn = test_conn();
        let mut charted = ChartedTopics::default();
        write_batch(&mut conn, &[msg("temp", "21.5"), msg("lamp", "1")], &mut charted).unwrap();

        assert_eq!(readings(&mut conn, "temp"), 1);
        assert_eq!(readings(&mut conn, "lamp"), 0, "a toggle flip is not sensor history");
        assert_eq!(state(&mut conn, "d1/lamp").as_deref(), Some("1"));
        assert_eq!(state(&mut conn, "d1/temp").as_deref(), Some("21.5"));
    }

    #[test]
    fn control_topics_are_not_stored_and_online_is_reported() {
        let mut conn = test_conn();
        let mut charted = ChartedTopics::default();
        let online = write_batch(
            &mut conn,
            &[
                msg("status", "online"),
                msg("pong", "1"),
                msg("ping", "1"),
                msg("bridge/res", "{}"),
                msg("log", "hi"),
                msg("ota/cmd", r#"{"url":"https://x/firmware/b/binary?token=t"}"#),
                msg("ota/state", r#"{"phase":"building"}"#),
                msg("debug", "1"),
                msg("restart", "1"),
                msg("health", r#"{"rssi":-60,"uptime":5}"#),
            ],
            &mut charted,
        )
        .unwrap();
        assert_eq!(online, vec![("u1".to_string(), "d1".to_string())]);
        let n: i64 = device_states::table.count().get_result(&mut conn).unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn one_bad_message_does_not_lose_the_rest_of_the_batch() {
        let mut conn = test_conn();
        let mut charted = ChartedTopics::default();
        // Malformed OTA status still records (as "unknown"); the point is that
        // every message after it in the batch is written too.
        write_batch(
            &mut conn,
            &[msg("ota/status", "not json"), msg("temp", "20"), msg("temp", "21")],
            &mut charted,
        )
        .unwrap();
        assert_eq!(readings(&mut conn, "temp"), 2);
    }

    #[test]
    fn prune_keeps_the_newest_readings_per_topic() {
        let mut conn = test_conn();
        for i in 0..10 {
            conn.batch_execute(&format!(
                "INSERT INTO sensor_readings (user_id, device_id, topic, value, recorded_at)
                 VALUES ('u1', 'd1', 'temp', {i}, '2026-01-01 00:00:{i:02}'),
                        ('u1', 'd2', 'temp', {i}, '2026-01-01 00:00:{i:02}');"
            ))
            .unwrap();
        }
        let removed = prune_readings(&mut conn, 3).unwrap();
        assert_eq!(removed, 14);
        let kept: Vec<f64> = sensor_readings::table
            .filter(sensor_readings::device_id.eq("d1"))
            .order(sensor_readings::value.asc())
            .select(sensor_readings::value)
            .load(&mut conn)
            .unwrap();
        assert_eq!(kept, vec![7.0, 8.0, 9.0]);
    }

    #[test]
    fn a_capped_history_query_returns_the_newest_readings_in_order() {
        let mut conn = test_conn();
        for i in 0..10 {
            conn.batch_execute(&format!(
                "INSERT INTO sensor_readings (user_id, device_id, topic, value, recorded_at)
                 VALUES ('u1', 'd1', 'temp', {i}, '2026-01-01 00:00:{i:02}');"
            ))
            .unwrap();
        }
        let rows = crate::devices::db::get_sensor_readings(&mut conn, "u1", "d1", "temp", None, 3)
            .unwrap();
        let values: Vec<f64> = rows.iter().map(|r| r.value).collect();
        assert_eq!(values, vec![7.0, 8.0, 9.0]);
    }

    #[test]
    fn a_locked_database_fails_the_batch_so_it_can_be_retried() {
        let path = std::env::temp_dir().join(format!("nexora-ingest-{}.db", uuid::Uuid::new_v4()));
        let url = path.to_string_lossy().to_string();
        let mut other = SqliteConnection::establish(&url).unwrap();
        other.batch_execute("PRAGMA journal_mode = WAL;").unwrap();
        other.run_pending_migrations(crate::db::MIGRATIONS).unwrap();
        let mut conn = SqliteConnection::establish(&url).unwrap();
        conn.batch_execute("PRAGMA busy_timeout = 100;").unwrap();
        let mut charted = ChartedTopics::default();

        // Another writer holds the lock past busy_timeout.
        other.batch_execute("BEGIN IMMEDIATE;").unwrap();
        assert!(write_batch(&mut conn, &[msg("lamp", "1")], &mut charted).is_err());
        other.batch_execute("COMMIT;").unwrap();

        // Once it's released, the retry writes the batch.
        write_batch(&mut conn, &[msg("lamp", "1")], &mut charted).unwrap();
        assert_eq!(state(&mut conn, "d1/lamp").as_deref(), Some("1"));
        for suffix in ["", "-wal", "-shm"] {
            std::fs::remove_file(format!("{url}{suffix}")).ok();
        }
    }
}
