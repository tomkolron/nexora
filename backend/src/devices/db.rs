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

// Insert a sensor reading, then prune to the newest 5000 per (device, topic).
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
    // Keep only the newest 5000 readings per (device_id, topic) to bound storage.
    diesel::sql_query(
        "DELETE FROM sensor_readings WHERE user_id = ? AND device_id = ? AND topic = ? \
         AND id NOT IN (SELECT id FROM sensor_readings WHERE user_id = ? AND device_id = ? AND topic = ? \
         ORDER BY recorded_at DESC LIMIT 5000)"
    )
    .bind::<diesel::sql_types::Text, _>(user_id)
    .bind::<diesel::sql_types::Text, _>(device_id)
    .bind::<diesel::sql_types::Text, _>(topic)
    .bind::<diesel::sql_types::Text, _>(user_id)
    .bind::<diesel::sql_types::Text, _>(device_id)
    .bind::<diesel::sql_types::Text, _>(topic)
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
        .order(sensor_readings::recorded_at.asc())
        .into_boxed();
    if let Some(since_dt) = since {
        q = q.filter(sensor_readings::recorded_at.ge(since_dt));
    }
    q.limit(limit).load::<SensorReading>(conn)
}
