use chrono::NaiveDateTime;
use diesel::prelude::*;
use serde::Serialize;

#[derive(Queryable, Selectable, Serialize, Debug)]
#[diesel(table_name = crate::schema::device_states)]
pub struct DeviceState {
    pub user_id: String,
    pub device_id: String,
    pub state: String,
    pub updated_at: NaiveDateTime,
}

#[derive(Insertable, AsChangeset)]
#[diesel(table_name = crate::schema::device_states)]
pub struct UpsertDeviceState {
    pub user_id: String,
    pub device_id: String,
    pub state: String,
    pub updated_at: NaiveDateTime,
}

/// One point of a sensor chart, as the API returns it. Points older than the
/// raw window are 5-minute means (id 0, at the middle of their bucket).
#[derive(Serialize, Debug)]
pub struct SensorReading {
    pub id: i32,
    pub user_id: String,
    pub device_id: String,
    pub topic: String,
    pub value: f64,
    pub recorded_at: NaiveDateTime,
}
