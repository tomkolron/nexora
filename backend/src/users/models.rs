use chrono::NaiveDateTime;
use diesel::prelude::*;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Queryable, Selectable, Serialize, Deserialize, Debug, Clone)]
#[diesel(table_name = crate::schema::users)]
#[diesel(check_for_backend(diesel::sqlite::Sqlite))]
pub struct User {
    pub id: String,
    pub name: String,
    pub email: String,
    pub profile_picture: Option<String>,
    pub vendor: Option<String>,
    pub mqtt_secret: String,
    pub created_at: NaiveDateTime,
    pub home_commands_position: i32,
}

#[derive(Insertable)]
#[diesel(table_name = crate::schema::users)]
pub struct NewUser {
    pub id: String,
    pub name: String,
    pub email: String,
    pub profile_picture: Option<String>,
    pub vendor: Option<String>,
    pub mqtt_secret: String,
}

impl NewUser {
    pub fn new(
        name: String,
        email: String,
        profile_picture: Option<String>,
        vendor: Option<String>,
    ) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            name,
            email,
            profile_picture,
            vendor,
            mqtt_secret: Uuid::new_v4().to_string(),
        }
    }
}
