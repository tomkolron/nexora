use super::models::{NewUser, User};
use crate::schema::users;
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;

pub fn get_user_by_id(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Option<User>> {
    users::table
        .filter(users::id.eq(user_id))
        .select(User::as_select())
        .first(conn)
        .optional()
}

pub fn get_user_by_email_and_vendor(
    conn: &mut SqliteConnection,
    email: &str,
    vendor: &str,
) -> QueryResult<Option<User>> {
    users::table
        .filter(users::email.eq(email))
        .filter(users::vendor.eq(vendor))
        .select(User::as_select())
        .first(conn)
        .optional()
}

pub fn create_user(conn: &mut SqliteConnection, new_user: NewUser) -> QueryResult<User> {
    diesel::insert_into(users::table)
        .values(&new_user)
        .execute(conn)?;

    users::table
        .filter(users::id.eq(&new_user.id))
        .select(User::as_select())
        .first(conn)
}

pub fn get_user_by_id_and_mqtt_secret(
    conn: &mut SqliteConnection,
    user_id: &str,
    mqtt_secret: &str,
) -> QueryResult<Option<User>> {
    users::table
        .filter(users::id.eq(user_id))
        .filter(users::mqtt_secret.eq(mqtt_secret))
        .select(User::as_select())
        .first(conn)
        .optional()
}

diesel::define_sql_function!(fn lower(x: diesel::sql_types::Text) -> diesel::sql_types::Text);

/// Case-insensitive email lookup. Emails are unique per user, but Google
/// accounts store the address as Google returned it, so compare lower-cased.
pub fn get_user_by_email_ci(conn: &mut SqliteConnection, email: &str) -> QueryResult<Option<User>> {
    users::table
        .filter(lower(users::email).eq(email.to_lowercase()))
        .select(User::as_select())
        .first(conn)
        .optional()
}

/// Inserts an email + password user unless the email is taken (in any case).
/// `Ok(None)` when it is. Runs in one immediate transaction so two concurrent
/// sign-ups for the same address can't both pass the check.
pub fn create_password_user(
    conn: &mut SqliteConnection,
    new_user: NewUser,
) -> QueryResult<Option<User>> {
    conn.immediate_transaction(|conn| {
        if get_user_by_email_ci(conn, &new_user.email)?.is_some() {
            return Ok(None);
        }
        create_user(conn, new_user).map(Some)
    })
}

/// Sets (or replaces) the password and bumps `session_version`, revoking every
/// existing session. Returns the new session version.
pub fn set_password(conn: &mut SqliteConnection, user_id: &str, hash: &str) -> QueryResult<i32> {
    conn.immediate_transaction(|conn| {
        diesel::update(users::table.filter(users::id.eq(user_id)))
            .set((
                users::password_hash.eq(Some(hash)),
                users::session_version.eq(users::session_version + 1),
            ))
            .execute(conn)?;
        users::table
            .filter(users::id.eq(user_id))
            .select(users::session_version)
            .first(conn)
    })
}

/// Revokes every session token issued so far. Returns the new session version.
pub fn bump_session_version(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<i32> {
    conn.immediate_transaction(|conn| {
        diesel::update(users::table.filter(users::id.eq(user_id)))
            .set(users::session_version.eq(users::session_version + 1))
            .execute(conn)?;
        users::table
            .filter(users::id.eq(user_id))
            .select(users::session_version)
            .first(conn)
    })
}

pub fn update_name(conn: &mut SqliteConnection, user_id: &str, name: &str) -> QueryResult<usize> {
    diesel::update(users::table.filter(users::id.eq(user_id)))
        .set(users::name.eq(name))
        .execute(conn)
}

/// Marks the account as having Google sign-in and fills in the avatar if it
/// has none yet.
pub fn link_google(
    conn: &mut SqliteConnection,
    user_id: &str,
    picture: Option<&str>,
) -> QueryResult<usize> {
    conn.immediate_transaction(|conn| {
        diesel::update(users::table.filter(users::id.eq(user_id)))
            .set(users::vendor.eq(Some(super::models::GOOGLE_VENDOR)))
            .execute(conn)?;
        if let Some(p) = picture {
            diesel::update(
                users::table
                    .filter(users::id.eq(user_id))
                    .filter(users::profile_picture.is_null()),
            )
            .set(users::profile_picture.eq(Some(p)))
            .execute(conn)?;
        }
        Ok(1)
    })
}
