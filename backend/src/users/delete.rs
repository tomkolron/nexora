//! Deleting an account.
//!
//! What goes depends on the homes the account owns (its own, and any home
//! handed to it). A home nobody else is in is deleted with the account. For a
//! home shared with others the owner chooses, per home:
//!
//! - **Hand it over** to one of its members, who becomes its owner (a
//!   `home_members` row with role `owner`). Rooms, devices, MQTT topics and
//!   older firmware are keyed by the home's id, which is the old owner's user
//!   id, so that row stays as the home's anchor: name, email, password and
//!   Google link scrubbed, sessions revoked, `deleted_at` set. Its MQTT login
//!   then only works from the home's own devices (devices/web.rs), and every
//!   device gets a new login of its own, since the old owner could read them.
//! - **Delete it** for everyone: its data goes, its members fall back to
//!   their own (empty) homes, its devices are told to wipe their Wi-Fi and
//!   login, and sold units are released for their next owner.
//!
//! A home the account is only a member of is left, as if it pressed "Leave".
//! Signing in again is required first: the password, or for a Google-only
//! account a sign-in within the last few minutes.

use std::collections::HashMap;

use actix_web::{HttpRequest, HttpResponse, web};
use chrono::Utc;
use diesel::prelude::*;
use diesel::sql_types::Text;
use log::{error, info};
use rumqttc::{AsyncClient, QoS};
use serde::Deserialize;
use serde_json::json;

use super::account::{
    FRESH_SIGN_IN_SECS, blocking, internal_error, locked_out, user_limits, wrong_current_password,
};
use super::models::User;
use super::password::{PASSWORD_MAX_CHARS, verify_password};
use super::web::{authenticate, clear_session_cookie};
use crate::db::{DbPool, db_conn};
use crate::homes::db as homes_db;
use crate::login_throttle::LoginThrottle;
use crate::schema::{home_members, member_access, users};

/// A home the account owns that others are in: it needs a decision.
pub struct SharedHome {
    pub home_id: String,
    pub members: Vec<User>,
}

/// The homes `user` owns: its own, and any handed to it.
fn owned_homes(conn: &mut SqliteConnection, user: &User) -> QueryResult<Vec<String>> {
    let mut homes = vec![user.id.clone()];
    if let Some(m) = homes_db::membership(conn, &user.id)? {
        if m.role == "owner" {
            homes.push(m.home_id);
        }
    }
    Ok(homes)
}

fn others_in(conn: &mut SqliteConnection, home_id: &str, user_id: &str) -> QueryResult<Vec<User>> {
    Ok(homes_db::list_members(conn, home_id)?
        .into_iter()
        .filter(|(m, _)| m.user_id != user_id)
        .map(|(_, u)| u)
        .collect())
}

pub fn shared_homes(conn: &mut SqliteConnection, user: &User) -> QueryResult<Vec<SharedHome>> {
    let mut out = vec![];
    for home_id in owned_homes(conn, user)? {
        let members = others_in(conn, &home_id, &user.id)?;
        if !members.is_empty() {
            out.push(SharedHome { home_id, members });
        }
    }
    Ok(out)
}

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum HomeChoice {
    /// Make `to` (a member of the home) its owner.
    Transfer {
        to: String,
    },
    Delete,
}

#[derive(Debug, PartialEq)]
pub enum DeleteError {
    /// A shared home with no (or no valid) choice.
    ChoiceNeeded(String),
    Db(String),
}

impl From<diesel::result::Error> for DeleteError {
    fn from(e: diesel::result::Error) -> Self {
        DeleteError::Db(e.to_string())
    }
}

/// What happened, for the follow-up MQTT messages.
#[derive(Default, Debug)]
pub struct Deleted {
    /// Homes handed over: their device logins are rotated.
    pub handed_over: Vec<String>,
    /// Homes deleted, with the devices that were in them.
    pub wiped: Vec<(String, Vec<String>)>,
    /// The home the account had joined (and left), if any.
    pub left: Option<String>,
}

/// Deletes `user` and applies `choices` to the homes it shares, all or
/// nothing.
pub fn delete_account(
    conn: &mut SqliteConnection,
    user: &User,
    choices: &HashMap<String, HomeChoice>,
) -> Result<Deleted, DeleteError> {
    conn.immediate_transaction(|conn| {
        let mut done = Deleted::default();
        let owned = owned_homes(conn, user)?;

        // Check every choice before changing anything.
        let mut plan = vec![];
        for home_id in &owned {
            let others = others_in(conn, home_id, &user.id)?;
            let choice = if others.is_empty() {
                HomeChoice::Delete
            } else {
                match choices.get(home_id) {
                    Some(HomeChoice::Transfer { to }) if others.iter().any(|u| &u.id == to) => {
                        HomeChoice::Transfer { to: to.clone() }
                    }
                    Some(HomeChoice::Delete) => HomeChoice::Delete,
                    _ => return Err(DeleteError::ChoiceNeeded(home_id.clone())),
                }
            };
            plan.push((home_id.clone(), choice));
        }

        // Leave the home this account joined (for a home handed to it, its
        // own row goes here too; the choice below then applies).
        if let Some(m) = homes_db::membership(conn, &user.id)? {
            homes_db::remove_member_in(conn, &m.home_id, &user.id)?;
            if m.role != "owner" {
                done.left = Some(m.home_id);
            }
        }

        let mut keep_own_row = false;
        for (home_id, choice) in plan {
            match choice {
                HomeChoice::Transfer { to } => {
                    hand_over(conn, &home_id, &to)?;
                    keep_own_row |= home_id == user.id;
                    done.handed_over.push(home_id);
                }
                HomeChoice::Delete => {
                    let devices = wipe_home(conn, &home_id)?;
                    done.wiped.push((home_id, devices));
                }
            }
        }

        // The account's own row: the anchor of a home it handed over, else
        // gone (wipe_home already removed it).
        if keep_own_row {
            scrub(conn, &user.id)?;
        }
        diesel::sql_query("DELETE FROM email_codes WHERE lower(email) = lower(?)")
            .bind::<Text, _>(&user.email)
            .execute(conn)?;
        Ok(done)
    })
}

fn hand_over(conn: &mut SqliteConnection, home_id: &str, to: &str) -> QueryResult<()> {
    diesel::update(
        home_members::table
            .filter(home_members::user_id.eq(to))
            .filter(home_members::home_id.eq(home_id)),
    )
    .set((
        home_members::role.eq("owner"),
        home_members::updated_at.eq(Utc::now().naive_utc()),
    ))
    .execute(conn)?;
    // Owners are never limited.
    diesel::delete(member_access::table.filter(member_access::user_id.eq(to))).execute(conn)?;
    Ok(())
}

/// Clears a person's details from a home's anchor row; nobody can sign in as
/// it afterwards (no email to match, no password, sessions revoked).
fn scrub(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<()> {
    let none: Option<String> = None;
    diesel::update(users::table.find(user_id))
        .set((
            users::name.eq(""),
            users::email.eq(format!("deleted-{user_id}@deleted.invalid")),
            users::profile_picture.eq(&none),
            users::vendor.eq(&none),
            users::password_hash.eq(&none),
            users::session_version.eq(users::session_version + 1),
            users::hidden_room_ids.eq("[]"),
            users::deleted_at.eq(Some(Utc::now().naive_utc())),
        ))
        .execute(conn)?;
    Ok(())
}

/// Deletes a home and everything in it, including its anchor row (whose
/// cascades take automations, presence, invites and memberships). Returns
/// the devices it had, to tell them to wipe themselves.
fn wipe_home(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<Vec<String>> {
    #[derive(QueryableByName)]
    struct Id {
        #[diesel(sql_type = Text)]
        id: String,
    }
    let devices: Vec<String> =
        diesel::sql_query("SELECT id FROM managed_devices WHERE user_id = ?")
            .bind::<Text, _>(home_id)
            .load::<Id>(conn)?
            .into_iter()
            .map(|r| r.id)
            .collect();

    const DEVICES_OF: &str = "(SELECT id FROM managed_devices WHERE user_id = ?)";
    // Children before parents: the foreign keys without ON DELETE would
    // otherwise refuse.
    let statements = [
        "DELETE FROM firmware_builds WHERE user_id = ?".to_string(),
        format!("DELETE FROM firmware_builds WHERE device_id IN {DEVICES_OF}"),
        format!("DELETE FROM device_firmware WHERE device_id IN {DEVICES_OF}"),
        format!("DELETE FROM device_sketch WHERE device_id IN {DEVICES_OF}"),
        "DELETE FROM ota_events WHERE user_id = ?".into(),
        "DELETE FROM device_states WHERE user_id = ?".into(),
        "DELETE FROM device_health WHERE user_id = ?".into(),
        "DELETE FROM device_events WHERE user_id = ?".into(),
        "DELETE FROM device_logs WHERE home_id = ?".into(),
        "DELETE FROM health_issues WHERE user_id = ?".into(),
        "DELETE FROM sensor_readings WHERE user_id = ?".into(),
        "DELETE FROM device_logins WHERE home_id = ?".into(),
        "DELETE FROM device_migrations WHERE home_id = ?".into(),
        // A unit we sold is free for its next owner, as when decommissioned.
        "UPDATE device_units SET home_id = NULL, device_id = NULL, claimed_at = NULL, \
         updated_at = CURRENT_TIMESTAMP WHERE home_id = ?"
            .into(),
        "DELETE FROM managed_devices WHERE user_id = ?".into(),
        "DELETE FROM template_components WHERE template_id IN (SELECT id FROM templates WHERE user_id = ?)".into(),
        "DELETE FROM templates WHERE user_id = ?".into(),
        "DELETE FROM commands WHERE user_id = ?".into(),
        "DELETE FROM integration_devices WHERE integration_id IN (SELECT id FROM integrations WHERE user_id = ?)"
            .into(),
        "DELETE FROM integrations WHERE user_id = ?".into(),
        "DELETE FROM sync_tombstones WHERE user_id = ?".into(),
        "DELETE FROM users WHERE id = ?".into(),
    ];
    for sql in statements {
        diesel::sql_query(sql)
            .bind::<Text, _>(home_id)
            .execute(conn)?;
    }
    Ok(devices)
}

// ── HTTP ─────────────────────────────────────────────────────────────────────

/// What deleting would ask: the shared homes needing a choice, and whether a
/// password is needed (else a recent sign-in).
pub async fn deletion_plan(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let (user, session) = match authenticate(&req, conn) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let homes = match shared_homes(conn, &user) {
        Ok(h) => h,
        Err(e) => {
            error!("[account] deletion plan: {e}");
            return internal_error();
        }
    };
    // Every one of them is this account's, so named after it.
    let name = crate::homes::web::home_name(&user.name);
    let out: Vec<_> = homes
        .iter()
        .map(|h| {
            json!({
                "home_id": h.home_id,
                "name": name,
                "members": h.members.iter().map(|u| json!({
                    "user_id": u.id,
                    "name": u.name,
                    "email": u.email,
                })).collect::<Vec<_>>(),
            })
        })
        .collect();
    HttpResponse::Ok().json(json!({
        "homes": out,
        "needs_password": user.has_password(),
        "recent_sign_in": session.is_fresh(FRESH_SIGN_IN_SECS),
    }))
}

#[derive(Deserialize)]
pub struct DeleteBody {
    /// Required when the account has a password.
    pub password: Option<String>,
    /// Per shared home (by id): hand it over or delete it.
    #[serde(default)]
    pub homes: HashMap<String, HomeChoice>,
}

pub async fn delete_account_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    throttle: web::Data<LoginThrottle>,
    req: HttpRequest,
    body: web::Json<DeleteBody>,
) -> HttpResponse {
    let body = body.into_inner();
    let (user, session) = {
        let conn = &mut db_conn!(pool);
        match authenticate(&req, conn) {
            Ok(v) => v,
            Err(r) => return r,
        }
    };

    if let Some(stored) = user.password_hash.clone() {
        let attempt = match throttle.begin(user_limits(&user.id)) {
            Ok(a) => a,
            Err(retry_after) => return locked_out(retry_after),
        };
        let given = body.password.unwrap_or_default();
        if given.is_empty() || given.chars().count() > PASSWORD_MAX_CHARS {
            attempt.fail();
            return wrong_current_password();
        }
        let Some(ok) = blocking(move || verify_password(&given, Some(&stored))).await else {
            return internal_error();
        };
        if !ok {
            attempt.fail();
            return wrong_current_password();
        }
        attempt.succeed();
    } else if !session.is_fresh(FRESH_SIGN_IN_SECS) {
        return HttpResponse::Forbidden().json(json!({
            "error": "reauth_required",
            "message": "For your security, sign in again before deleting your account.",
        }));
    }

    let conn = &mut db_conn!(pool);
    let done = match delete_account(conn, &user, &body.homes) {
        Ok(d) => d,
        Err(DeleteError::ChoiceNeeded(home_id)) => {
            return HttpResponse::BadRequest().json(json!({
                "error": "choice_needed",
                "home_id": home_id,
                "message": "Choose whether to hand this home to someone or delete it.",
            }));
        }
        Err(DeleteError::Db(e)) => {
            error!("[account] deleting {}: {e}", user.id);
            return internal_error();
        }
    };
    info!(
        "[account] deleted {} (handed over {:?}, deleted homes {:?})",
        user.id,
        done.handed_over,
        done.wiped.iter().map(|(h, _)| h).collect::<Vec<_>>()
    );

    after_delete(conn, mqtt.get_ref(), &done).await;
    HttpResponse::Ok()
        .cookie(clear_session_cookie())
        .json(json!({ "ok": true }))
}

/// What follows a deletion over MQTT: handed-over homes' devices get new
/// logins, deleted homes' devices wipe themselves, and every home touched
/// syncs. Also the accounts panel's (crate::users::admin).
pub async fn after_delete(conn: &mut SqliteConnection, mqtt: &AsyncClient, done: &Deleted) {
    for home_id in &done.handed_over {
        crate::homes::web::rotate_device_logins(conn, mqtt, home_id);
        crate::sync::notify::publish_sync_available(mqtt, home_id).await;
    }
    for (home_id, devices) in &done.wiped {
        for device in devices {
            let topic = format!("home/{home_id}/devices/{device}/nvs_clear");
            mqtt.publish(&topic, QoS::AtLeastOnce, false, b"1")
                .await
                .ok();
        }
        crate::sync::notify::publish_sync_available(mqtt, home_id).await;
    }
    if let Some(home_id) = &done.left {
        crate::sync::notify::publish_sync_available(mqtt, home_id).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn choices_parse_from_json() {
        let c: HashMap<String, HomeChoice> = serde_json::from_str(
            r#"{"a":{"action":"transfer","to":"u2"},"b":{"action":"delete"}}"#,
        )
        .unwrap();
        assert_eq!(c["a"], HomeChoice::Transfer { to: "u2".into() });
        assert_eq!(c["b"], HomeChoice::Delete);
    }
}
