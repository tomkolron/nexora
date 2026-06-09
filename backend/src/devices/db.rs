use chrono::Utc;
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;

use crate::schema::device_states;
use super::models::{DeviceState, UpsertDeviceState};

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

pub fn get_device_states(
    conn: &mut SqliteConnection,
    user_id: &str,
) -> Result<Vec<DeviceState>, diesel::result::Error> {
    device_states::table
        .filter(device_states::user_id.eq(user_id))
        .load::<DeviceState>(conn)
}

// Returns all states whose device_id starts with "{device_id}/"
pub fn get_device_states_for_device(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
) -> Result<Vec<DeviceState>, diesel::result::Error> {
    let prefix = format!("{}/", device_id);
    device_states::table
        .filter(
            device_states::user_id.eq(user_id)
                .and(device_states::device_id.like(format!("{}%", prefix))),
        )
        .load::<DeviceState>(conn)
}
