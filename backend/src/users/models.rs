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
    /// Argon2id PHC string; `None` when the account has no password (Google-only).
    #[serde(skip_serializing)]
    pub password_hash: Option<String>,
    /// Bumped to revoke every session token issued before (see tokens.rs).
    pub session_version: i32,
    /// JSON array of room (template) ids hidden from the home page.
    #[serde(skip_serializing)]
    pub hidden_room_ids: String,
    /// Set on a home's anchor row once its owner deleted their account and
    /// handed the home over (see users/delete.rs). No one signs in as it.
    #[serde(skip_serializing)]
    pub deleted_at: Option<NaiveDateTime>,
}

impl User {
    pub fn hidden_rooms(&self) -> Vec<String> {
        serde_json::from_str(&self.hidden_room_ids).unwrap_or_default()
    }

    pub fn has_password(&self) -> bool {
        self.password_hash.is_some()
    }

    /// Whether a Google identity is attached. Google accounts are matched on
    /// their verified email, so this is a flag on the user rather than a
    /// separate identity table.
    pub fn has_google(&self) -> bool {
        self.vendor
            .as_deref()
            .is_some_and(|v| v.eq_ignore_ascii_case(GOOGLE_VENDOR))
    }
}

/// `users.vendor` value for accounts with Google sign-in.
pub const GOOGLE_VENDOR: &str = "Google";

#[derive(Insertable)]
#[diesel(table_name = crate::schema::users)]
pub struct NewUser {
    pub id: String,
    pub name: String,
    pub email: String,
    pub profile_picture: Option<String>,
    pub vendor: Option<String>,
    pub mqtt_secret: String,
    pub password_hash: Option<String>,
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
            password_hash: None,
        }
    }

    /// An email + password account. `email` must already be normalized and
    /// `password_hash` produced by `password::hash_password`.
    pub fn with_password(name: String, email: String, password_hash: String) -> Self {
        Self {
            password_hash: Some(password_hash),
            ..Self::new(name, email, None, None)
        }
    }
}
