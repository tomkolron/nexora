use chrono::{NaiveDateTime, Utc};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;

use diesel::sql_types::{BigInt, Double, Integer, Text};

use super::models::{DeviceState, SensorReading, UpsertDeviceState};
use crate::schema::{device_states, sensor_series};

pub fn upsert_device_state(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    state: &str,
) -> Result<(), diesel::result::Error> {
    let record = UpsertDeviceState {
        user_id: user_id.to_string(),
        device_id: device_id.to_string(),
        state: state.to_string(),
        updated_at: Utc::now().naive_utc(),
    };
    diesel::replace_into(device_states::table)
        .values(&record)
        .execute(conn)?;
    Ok(())
}

pub fn get_device_states_for_device(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
) -> Result<Vec<DeviceState>, diesel::result::Error> {
    let prefix = format!("{}/", device_id);
    device_states::table
        .filter(
            device_states::user_id
                .eq(user_id)
                .and(device_states::device_id.like(format!("{}%", prefix))),
        )
        .load::<DeviceState>(conn)
}

/// Raw readings are kept this long, then only as 5-minute means
/// (devices::ingest::prune_readings).
pub const RAW_WINDOW_S: i64 = 24 * 3600;
/// Width of one stored mean.
pub const BUCKET_S: i64 = 300;
/// How far back means are kept: the chart's longest range.
pub const HISTORY_S: i64 = 7 * 24 * 3600;

const INSERT_READING: &str = "INSERT INTO sensor_readings (series_id, recorded_at, value)
     SELECT id, CAST(strftime('%s', 'now') AS INTEGER), ? FROM sensor_series
     WHERE user_id = ? AND device_id = ? AND topic = ?";

// Insert one sensor reading, creating its series on first use. History is
// bounded by devices::ingest::prune_readings, which runs periodically instead
// of on every insert.
pub fn insert_sensor_reading(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    topic: &str,
    value: f64,
) -> Result<(), diesel::result::Error> {
    let insert = || {
        diesel::sql_query(INSERT_READING)
            .bind::<Double, _>(value)
            .bind::<Text, _>(user_id)
            .bind::<Text, _>(device_id)
            .bind::<Text, _>(topic)
    };
    if insert().execute(conn)? == 0 {
        diesel::insert_into(sensor_series::table)
            .values((
                sensor_series::user_id.eq(user_id),
                sensor_series::device_id.eq(device_id),
                sensor_series::topic.eq(topic),
            ))
            .on_conflict_do_nothing()
            .execute(conn)?;
        insert().execute(conn)?;
    }
    Ok(())
}

#[derive(QueryableByName)]
struct Point {
    #[diesel(sql_type = Integer)]
    id: i32,
    #[diesel(sql_type = BigInt)]
    t: i64,
    #[diesel(sql_type = Double)]
    value: f64,
}

/// The chart's history of one topic, oldest first, at most `limit` points
/// (the newest). A range reaching past the raw window comes back as 5-minute
/// means throughout, so a week's chart fits the limit.
pub fn get_sensor_readings(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    topic: &str,
    since: Option<NaiveDateTime>,
    limit: i64,
) -> Result<Vec<SensorReading>, diesel::result::Error> {
    let Some(series) = sensor_series::table
        .filter(
            sensor_series::user_id
                .eq(user_id)
                .and(sensor_series::device_id.eq(device_id))
                .and(sensor_series::topic.eq(topic)),
        )
        .select(sensor_series::id)
        .first::<i32>(conn)
        .optional()?
    else {
        return Ok(Vec::new());
    };
    let since = since.map(|d| d.and_utc().timestamp());
    let averaged = since.is_some_and(|s| s < Utc::now().timestamp() - RAW_WINDOW_S);
    let raw = if averaged {
        "SELECT MIN(id) AS id, recorded_at / 300 * 300 + 150 AS t, AVG(value) AS value
         FROM sensor_readings WHERE series_id = ?1 AND recorded_at >= ?2
         GROUP BY recorded_at / 300"
    } else {
        "SELECT id, recorded_at AS t, value
         FROM sensor_readings WHERE series_id = ?1 AND recorded_at >= ?2"
    };
    // Newest first so the limit cuts the oldest points, then back to oldest first.
    let sql = format!(
        "SELECT id, t, value FROM (
           {raw}
           UNION ALL
           SELECT 0 AS id, bucket + 150 AS t, value
           FROM sensor_rollups WHERE series_id = ?1 AND bucket + 150 >= ?2
         ) ORDER BY t DESC, id DESC LIMIT ?3"
    );
    let mut points = diesel::sql_query(sql)
        .bind::<Integer, _>(series)
        .bind::<BigInt, _>(since.unwrap_or(i64::MIN))
        .bind::<BigInt, _>(limit)
        .load::<Point>(conn)?;
    points.reverse();
    Ok(points
        .into_iter()
        .map(|p| SensorReading {
            id: p.id,
            user_id: user_id.to_string(),
            device_id: device_id.to_string(),
            topic: topic.to_string(),
            value: p.value,
            recorded_at: chrono::DateTime::from_timestamp(p.t, 0).unwrap_or_default().naive_utc(),
        })
        .collect())
}
