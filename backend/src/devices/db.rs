use chrono::{NaiveDateTime, Utc};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;

use super::models::{DeviceState, NewSensorReading, SensorReading, UpsertDeviceState};
use crate::schema::{device_states, sensor_readings};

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

// Insert one sensor reading. History is bounded by devices::ingest::prune_readings,
// which runs periodically instead of on every insert.
pub fn insert_sensor_reading(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    topic: &str,
    value: f64,
) -> Result<(), diesel::result::Error> {
    let rec = NewSensorReading {
        user_id: user_id.to_string(),
        device_id: device_id.to_string(),
        topic: topic.to_string(),
        value,
    };
    diesel::insert_into(sensor_readings::table)
        .values(&rec)
        .execute(conn)?;
    Ok(())
}

pub fn get_sensor_readings(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    topic: &str,
    since: Option<NaiveDateTime>,
    limit: i64,
) -> Result<Vec<SensorReading>, diesel::result::Error> {
    let mut q = sensor_readings::table
        .filter(
            sensor_readings::user_id
                .eq(user_id)
                .and(sensor_readings::device_id.eq(device_id))
                .and(sensor_readings::topic.eq(topic)),
        )
        .order((
            sensor_readings::recorded_at.desc(),
            sensor_readings::id.desc(),
        ))
        .into_boxed();
    if let Some(since_dt) = since {
        q = q.filter(sensor_readings::recorded_at.ge(since_dt));
    }
    // Newest first so the limit cuts the oldest readings (a topic can briefly
    // hold more than the limit between prunes), then back to oldest first.
    let mut rows = q.limit(limit).load::<SensorReading>(conn)?;
    rows.reverse();
    Ok(rows)
}
