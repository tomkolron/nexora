//! Sensor-history benchmark: a realistic database filled to the retention
//! limit, then the periodic cleanup and the real batched writer timed on it.
//!
//!   BENCH_DB=/tmp/sensor-bench.db cargo test --release --test sensor_bench -- --ignored --nocapture
//!
//! Leaves the database file behind for EXPLAIN QUERY PLAN / size checks.

use std::time::Instant;

use diesel::connection::SimpleConnection;
use diesel::prelude::*;
use diesel_migrations::MigrationHarness;
use nexora::devices::db::{BUCKET_S, HISTORY_S, RAW_WINDOW_S, get_sensor_readings};
use nexora::devices::ingest::{self, ChartedTopics, Incoming};

const HOMES: usize = 100;
const DEVICES_PER_HOME: usize = 3;
const TOPICS: [&str; 3] = ["temp", "hum", "co2"];
/// Firmware default (NexoraConfig::sensorIntervalMs).
const INTERVAL_S: i64 = 15;
const BATCHES: usize = 100;
const BATCH: usize = 500;

fn seed(conn: &mut SqliteConnection) {
    let mut sql = String::from("BEGIN;");
    for h in 0..HOMES {
        sql += &format!(
            "INSERT INTO users (id, name, email, mqtt_secret, created_at)
               VALUES ('home-{h:04}-6f1c2b9e', 'H', 'h{h}@x', 's', '2026-01-01 00:00:00');
             INSERT INTO templates (id, user_id, name, position, created_at, updated_at)
               VALUES ('room-{h}', 'home-{h:04}-6f1c2b9e', 'Room', 0, '2026-01-01 00:00:00', '2026-01-01 00:00:00');"
        );
        for t in TOPICS {
            sql += &format!(
                "INSERT INTO template_components
                   (id, template_id, component_type, label, topic_suffix, config,
                    grid_x, grid_y, grid_w, grid_h, created_at, updated_at)
                 VALUES ('c-{h}-{t}', 'room-{h}', 'gauge', '{t}', '{t}', '{{}}', 0, 0, 2, 2,
                         '2026-01-01 00:00:00', '2026-01-01 00:00:00');"
            );
        }
    }
    sql += "CREATE TEMP TABLE bench_series (u TEXT, d TEXT, t TEXT);";
    for h in 0..HOMES {
        for d in 0..DEVICES_PER_HOME {
            for t in TOPICS {
                sql += &format!(
                    "INSERT INTO bench_series VALUES ('home-{h:04}-6f1c2b9e', 'dev-{h:04}-{d}-a81f30c2', '{t}');"
                );
            }
        }
    }
    sql += "COMMIT;";
    conn.batch_execute(&sql).unwrap();
}

/// History as it stands just before a cleanup is due: a day of raw readings,
/// 5-minute means back to a week, plus the 10 minutes written since the last
/// cleanup at both ends.
fn fill(conn: &mut SqliteConnection, now: i64) {
    let raw = (RAW_WINDOW_S + 600) / INTERVAL_S;
    let means = (HISTORY_S - RAW_WINDOW_S + 600) / BUCKET_S;
    let means_end = (now - RAW_WINDOW_S - 600) / BUCKET_S * BUCKET_S;
    conn.batch_execute(&format!(
        "BEGIN;
         INSERT INTO sensor_series (user_id, device_id, topic) SELECT u, d, t FROM bench_series;
         WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {means})
         INSERT INTO sensor_rollups (series_id, bucket, value, samples)
         SELECT s.id, {means_end} - ({means} - i) * {BUCKET_S}, 20 + (abs(random()) % 1000) / 100.0, 20
         FROM n, sensor_series s ORDER BY i, s.id;
         WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {last})
         INSERT INTO sensor_readings (series_id, recorded_at, value)
         SELECT s.id, {now} - ({last} - i) * {INTERVAL_S}, 20 + (abs(random()) % 1000) / 100.0
         FROM n, sensor_series s ORDER BY i, s.id;
         COMMIT;",
        last = raw - 1
    ))
    .unwrap();
}

#[test]
#[ignore]
fn sensor_history_bench() {
    let path = std::env::var("BENCH_DB").unwrap_or_else(|_| "/tmp/sensor-bench.db".into());
    for suffix in ["", "-wal", "-shm"] {
        std::fs::remove_file(format!("{path}{suffix}")).ok();
    }
    unsafe { std::env::set_var("DATABASE_URL", &path) };
    let mut conn = nexora::db::establish_dedicated().unwrap();
    conn.run_pending_migrations(nexora::db::MIGRATIONS).unwrap();
    seed(&mut conn);
    // To compare against a plain time index (what the cleanup could use instead).
    if std::env::var("BENCH_TIME_INDEX").is_ok() {
        conn.batch_execute("CREATE INDEX bench_time ON sensor_readings (recorded_at);").unwrap();
    }
    let now = chrono::Utc::now().timestamp();

    let t = Instant::now();
    fill(&mut conn, now);
    conn.batch_execute("PRAGMA wal_checkpoint(TRUNCATE);").unwrap();
    let size = std::fs::metadata(&path).unwrap().len();
    println!("fill: {:.1}s, file {:.1} MB", t.elapsed().as_secs_f64(), size as f64 / 1e6);

    if std::env::var("BENCH_TIME_INDEX").is_ok() {
        // The same cleanup, driven by the plain time index instead.
        let cutoff = (now - RAW_WINDOW_S) / BUCKET_S * BUCKET_S;
        let t = Instant::now();
        conn.batch_execute(&format!(
            "BEGIN IMMEDIATE;
             INSERT INTO sensor_rollups (series_id, bucket, value, samples)
             SELECT series_id, recorded_at / 300 * 300, AVG(value), COUNT(*)
             FROM sensor_readings INDEXED BY bench_time WHERE recorded_at < {cutoff}
             GROUP BY series_id, recorded_at / 300
             ON CONFLICT (series_id, bucket) DO UPDATE SET samples = samples + excluded.samples;
             DELETE FROM sensor_readings INDEXED BY bench_time WHERE recorded_at < {cutoff};
             DELETE FROM sensor_rollups WHERE bucket < {};
             COMMIT;",
            now - HISTORY_S
        ))
        .unwrap();
        println!("cleanup via time index: {:.0} ms", t.elapsed().as_secs_f64() * 1e3);
    }
    let t = Instant::now();
    let n = ingest::prune_readings(&mut conn, now).unwrap();
    println!("cleanup: {:.0} ms, {n} rows removed", t.elapsed().as_secs_f64() * 1e3);
    let t = Instant::now();
    let n = ingest::prune_readings(&mut conn, now).unwrap();
    println!("cleanup again (nothing due): {:.0} ms, {n} rows", t.elapsed().as_secs_f64() * 1e3);

    // The chart's two heaviest requests, for one series.
    let home = "home-0042-6f1c2b9e";
    let dev = "dev-0042-1-a81f30c2";
    for (label, secs) in [("24h", RAW_WINDOW_S - 60), ("7d", HISTORY_S)] {
        let since = (chrono::Utc::now() - chrono::Duration::seconds(secs)).naive_utc();
        let t = Instant::now();
        let rows = get_sensor_readings(&mut conn, home, dev, "temp", Some(since), 5000).unwrap();
        println!("chart {label}: {} points in {:.2} ms", rows.len(), t.elapsed().as_secs_f64() * 1e3);
    }

    // The real writer path: batches of sensor messages from random devices.
    let mut charted = ChartedTopics::default();
    let mut rng = 0x2545f4914f6cdd1du64;
    let batches: Vec<Vec<Incoming>> = (0..BATCHES)
        .map(|_| {
            (0..BATCH)
                .map(|_| {
                    rng ^= rng << 13;
                    rng ^= rng >> 7;
                    rng ^= rng << 17;
                    let h = (rng % HOMES as u64) as usize;
                    let d = ((rng >> 16) % DEVICES_PER_HOME as u64) as usize;
                    let topic = TOPICS[((rng >> 32) % TOPICS.len() as u64) as usize];
                    let value = format!("{:.2}", 20.0 + (rng >> 40) as f64 % 1000.0 / 100.0);
                    Incoming::parse(
                        &format!("home/home-{h:04}-6f1c2b9e/devices/dev-{h:04}-{d}-a81f30c2/{topic}"),
                        value.as_bytes(),
                    )
                    .unwrap()
                })
                .collect()
        })
        .collect();
    ingest::write_batch(&mut conn, &batches[0], &mut charted).unwrap(); // warm the charted cache
    let t = Instant::now();
    for b in &batches[1..] {
        ingest::write_batch(&mut conn, b, &mut charted).unwrap();
    }
    let secs = t.elapsed().as_secs_f64();
    let msgs = (BATCHES - 1) * BATCH;
    println!(
        "writer: {msgs} messages in {:.2}s = {:.0} msg/s ({:.2} ms per {BATCH}-message batch)",
        secs,
        msgs as f64 / secs,
        secs * 1e3 / (BATCHES - 1) as f64
    );
}
