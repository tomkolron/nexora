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
