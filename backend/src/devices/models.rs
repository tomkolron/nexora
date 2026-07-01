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

#[derive(Queryable, Selectable, Serialize, Debug)]
#[diesel(table_name = crate::schema::sensor_readings)]
pub struct SensorReading {
    pub id: i32,
    pub user_id: String,
    pub device_id: String,
    pub topic: String,
    pub value: f64,
    pub recorded_at: NaiveDateTime,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::sensor_readings)]
pub struct NewSensorReading {
    pub user_id: String,
    pub device_id: String,
    pub topic: String,
    pub value: f64,
}
