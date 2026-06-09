use chrono::NaiveDateTime;
use diesel::prelude::*;

#[derive(Queryable, Selectable, Debug)]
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
