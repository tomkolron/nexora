//! The accounts panel's API, for app admins only (crate::admin): every
//! account with its home at a glance, one account in detail, and, in case of
//! abuse, deleting an account or a device.
//!
//! Deleting goes through the same paths a person's own deletion does:
//! `delete::delete_account` (every home the account owns is deleted; their
//! members go back to their own homes, the devices wipe themselves and units
//! we sold are released) and `templates::web::delete_device`. Each deletion is
//! logged with the admin's email. An admin can't delete their own account or
//! another app admin's.

use std::collections::HashMap;

use actix_web::{HttpRequest, HttpResponse, web};
use chrono::{Duration, NaiveDateTime, Utc};
use diesel::dsl::{count_star, max};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use rumqttc::AsyncClient;
use serde::Serialize;
use serde_json::json;

use super::delete::{HomeChoice, after_delete, delete_account, shared_homes};
use super::models::User;
use crate::admin::{is_app_admin, require_app_admin};
use crate::db::{DbPool, db_conn};
use crate::schema::{
    automations, commands, device_firmware, device_health, health_issues, home_members, managed_devices, templates, users,
};

#[derive(Serialize, Default, Clone, Copy)]
pub struct HomeCounts {
    pub devices: i64,
    pub online: i64,
    pub rooms: i64,
    pub automations: i64,
    pub open_alerts: i64,
}

#[derive(Serialize)]
pub struct AccountRow {
    pub id: String,
    pub name: String,
    pub email: String,
    pub profile_picture: Option<String>,
    pub created_at: NaiveDateTime,
    pub google: bool,
    pub password: bool,
    pub app_admin: bool,
    /// The home it uses: its own, or the one it joined.
    pub home_id: String,
    /// owner | admin | member | guest
    pub role: String,
    /// For an account in someone else's home: that home's owner.
    pub home_owner_email: Option<String>,
    /// People in the home besides its owner.
    pub members: i64,
    /// The home's, not the account's alone.
    pub counts: HomeCounts,
    /// When any of the home's devices was last heard from.
    pub last_device_activity: Option<NaiveDateTime>,
}

#[derive(Serialize)]
pub struct Summary {
    pub accounts: usize,
    pub new_last_7_days: usize,
    pub homes_with_devices: usize,
    pub shared_homes: usize,
    pub devices: i64,
}

fn grouped(rows: Vec<(String, i64)>) -> HashMap<String, i64> {
    rows.into_iter().collect()
}

struct Facts {
    users: Vec<User>,
    /// user → (home, role) for accounts in someone else's home (or handed one)
    membership: HashMap<String, (String, String)>,
    /// home → people in it besides the owner
    members: HashMap<String, i64>,
    counts: HashMap<String, HomeCounts>,
    last_active: HashMap<String, NaiveDateTime>,
}

fn facts(conn: &mut SqliteConnection) -> QueryResult<Facts> {
    let users: Vec<User> = users::table
        .filter(users::deleted_at.is_null())
        .order(users::created_at.desc())
        .select(User::as_select())
        .load(conn)?;
    let mut membership = HashMap::new();
    let mut members: HashMap<String, i64> = HashMap::new();
    for (user, home, role) in home_members::table
        .select((home_members::user_id, home_members::home_id, home_members::role))
        .load::<(String, String, String)>(conn)?
    {
        if role != "owner" {
            *members.entry(home.clone()).or_default() += 1;
        }
        membership.insert(user, (home, role));
    }
    let devices = grouped(managed_devices::table.group_by(managed_devices::user_id).select((managed_devices::user_id, count_star())).load(conn)?);
    let online = grouped(
        device_health::table
            .filter(device_health::status.eq("online"))
            .group_by(device_health::user_id)
            .select((device_health::user_id, count_star()))
            .load(conn)?,
    );
    let rooms = grouped(templates::table.group_by(templates::user_id).select((templates::user_id, count_star())).load(conn)?);
    let autos = grouped(automations::table.group_by(automations::user_id).select((automations::user_id, count_star())).load(conn)?);
    let alerts = grouped(
        health_issues::table
            .filter(health_issues::resolved_at.is_null())
            .group_by(health_issues::user_id)
            .select((health_issues::user_id, count_star()))
            .load(conn)?,
    );
    let last_active: HashMap<String, NaiveDateTime> = device_health::table
        .group_by(device_health::user_id)
        .select((device_health::user_id, max(device_health::last_seen_at)))
        .load::<(String, Option<NaiveDateTime>)>(conn)?
        .into_iter()
        .filter_map(|(h, t)| Some((h, t?)))
        .collect();
    let mut counts: HashMap<String, HomeCounts> = HashMap::new();
    for home in devices.keys().chain(rooms.keys()).chain(autos.keys()).chain(alerts.keys()) {
        counts.entry(home.clone()).or_insert_with(|| HomeCounts {
            devices: devices.get(home).copied().unwrap_or(0),
            online: online.get(home).copied().unwrap_or(0),
            rooms: rooms.get(home).copied().unwrap_or(0),
            automations: autos.get(home).copied().unwrap_or(0),
            open_alerts: alerts.get(home).copied().unwrap_or(0),
        });
    }
    Ok(Facts { users, membership, members, counts, last_active })
}

fn row(f: &Facts, emails: &HashMap<&str, &str>, u: &User) -> AccountRow {
    let (home_id, role) = f.membership.get(&u.id).cloned().unwrap_or_else(|| (u.id.clone(), "owner".into()));
    AccountRow {
        home_owner_email: (home_id != u.id).then(|| emails.get(home_id.as_str()).map(|e| e.to_string())).flatten(),
        members: f.members.get(&home_id).copied().unwrap_or(0),
        counts: f.counts.get(&home_id).copied().unwrap_or_default(),
        last_device_activity: f.last_active.get(&home_id).copied(),
        app_admin: is_app_admin(&u.email),
        google: u.vendor.as_deref() == Some("google"),
        password: u.password_hash.is_some(),
        id: u.id.clone(),
        name: u.name.clone(),
        email: u.email.clone(),
        profile_picture: u.profile_picture.clone(),
        created_at: u.created_at,
        home_id,
        role,
    }
}

macro_rules! admin {
    ($req:expr, $conn:expr) => {
        match require_app_admin(&$req, $conn) {
            Ok(u) => u,
            Err(r) => return r,
        }
    };
}

fn internal(e: impl std::fmt::Display) -> HttpResponse {
    log::error!("[accounts] {e}");
    HttpResponse::InternalServerError().finish()
}

/// `GET /admin/accounts`: every account (newest first) with its home at a
/// glance, and totals.
pub async fn list_api(pool: web::Data<DbPool>, req: HttpRequest) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    admin!(req, conn);
    let f = match facts(conn) {
        Ok(f) => f,
        Err(e) => return internal(e),
    };
    // Anchors of homes handed over (deleted_at set) are left out, but their
    // homes keep their owner's email for "member of".
    let all_emails: Vec<(String, String)> = match users::table.select((users::id, users::email)).load(conn) {
        Ok(v) => v,
        Err(e) => return internal(e),
    };
    let emails: HashMap<&str, &str> = all_emails.iter().map(|(i, e)| (i.as_str(), e.as_str())).collect();
    let rows: Vec<AccountRow> = f.users.iter().map(|u| row(&f, &emails, u)).collect();
    let week_ago = Utc::now().naive_utc() - Duration::days(7);
    let summary = Summary {
        accounts: rows.len(),
        new_last_7_days: rows.iter().filter(|r| r.created_at > week_ago).count(),
        homes_with_devices: f.counts.values().filter(|c| c.devices > 0).count(),
        shared_homes: f.members.len(),
        devices: f.counts.values().map(|c| c.devices).sum(),
    };
    HttpResponse::Ok().json(json!({ "summary": summary, "accounts": rows }))
}

#[derive(Serialize)]
pub struct Person {
    pub id: String,
    pub name: String,
    pub email: String,
    pub role: String,
}

#[derive(Serialize)]
pub struct DeviceRow {
    pub id: String,
    pub name: String,
    pub room: Option<String>,
    pub status: String,
    pub last_seen_at: Option<NaiveDateTime>,
    pub version: Option<String>,
    pub created_at: NaiveDateTime,
}

fn people(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<Vec<Person>> {
    let mut v: Vec<Person> = users::table
        .find(home_id)
        .filter(users::deleted_at.is_null())
        .select((users::id, users::name, users::email))
        .load::<(String, String, String)>(conn)?
        .into_iter()
        .map(|(id, name, email)| Person { id, name, email, role: "owner".into() })
        .collect();
    let joined = home_members::table
        .inner_join(users::table.on(users::id.eq(home_members::user_id)))
        .filter(home_members::home_id.eq(home_id))
        .filter(home_members::user_id.ne(home_id))
        .select((users::id, users::name, users::email, home_members::role))
        .order(home_members::created_at.asc())
        .load::<(String, String, String, String)>(conn)?;
    v.extend(joined.into_iter().map(|(id, name, email, role)| Person { id, name, email, role }));
    Ok(v)
}

fn devices(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<Vec<DeviceRow>> {
    let rows = managed_devices::table
        .left_join(templates::table.on(templates::id.nullable().eq(managed_devices::template_id)))
        .left_join(
            device_health::table.on(device_health::device_id
                .eq(managed_devices::id)
                .and(device_health::user_id.eq(managed_devices::user_id))),
        )
        .left_join(device_firmware::table.on(device_firmware::device_id.eq(managed_devices::id)))
        .filter(managed_devices::user_id.eq(home_id))
        .order(managed_devices::created_at.asc())
        .select((
            managed_devices::id,
            managed_devices::name,
            templates::name.nullable(),
            device_health::status.nullable(),
            device_health::last_seen_at.nullable(),
            device_firmware::current_version.nullable(),
            managed_devices::created_at,
        ))
        .load::<(String, String, Option<String>, Option<String>, Option<NaiveDateTime>, Option<String>, NaiveDateTime)>(conn)?;
    Ok(rows
        .into_iter()
        .map(|(id, name, room, status, last_seen_at, version, created_at)| DeviceRow {
            id,
            name,
            room,
            status: status.unwrap_or_else(|| "unknown".into()),
            last_seen_at,
            version,
            created_at,
        })
        .collect())
}

/// `GET /admin/accounts/{id}`: the account, the people in its home, the
/// home's devices, and what deleting it would take with it.
pub async fn detail_api(pool: web::Data<DbPool>, req: HttpRequest, path: web::Path<String>) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    admin!(req, conn);
    let result = (|| -> QueryResult<Option<serde_json::Value>> {
        let Some(user) = users::table
            .find(path.as_str())
            .filter(users::deleted_at.is_null())
            .select(User::as_select())
            .first(conn)
            .optional()?
        else {
            return Ok(None);
        };
        let f = facts(conn)?;
        let all_emails: Vec<(String, String)> = users::table.select((users::id, users::email)).load(conn)?;
        let emails: HashMap<&str, &str> = all_emails.iter().map(|(i, e)| (i.as_str(), e.as_str())).collect();
        let account = row(&f, &emails, &user);
        let commands: i64 = commands::table.filter(commands::user_id.eq(&account.home_id)).count().get_result(conn)?;
        // What deleting it takes: the homes it owns (each with everyone in
        // it), or only its place in someone else's.
        let owned_shared = shared_homes(conn, &user)?;
        let owns_home = account.role == "owner";
        Ok(Some(json!({
            "account": account,
            "commands": commands,
            "people": people(conn, &account.home_id)?,
            "devices": devices(conn, &account.home_id)?,
            "deleting": {
                "home": owns_home,
                "members_moved": owned_shared.iter().map(|h| h.members.len()).sum::<usize>(),
                "devices_wiped": if owns_home { account.counts.devices } else { 0 },
                "allowed": !account.app_admin,
            },
        })))
    })();
    match result {
        Ok(Some(v)) => HttpResponse::Ok().json(v),
        Ok(None) => HttpResponse::NotFound().finish(),
        Err(e) => internal(e),
    }
}

/// `DELETE /admin/accounts/{id}`: deletes the account and every home it owns
/// (see the module docs). Not the admin's own account, nor another app
/// admin's.
pub async fn delete_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let admin = admin!(req, conn);
    let user = match users::table
        .find(path.as_str())
        .filter(users::deleted_at.is_null())
        .select(User::as_select())
        .first(conn)
        .optional()
    {
        Ok(Some(u)) => u,
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => return internal(e),
    };
    if user.id == admin.id {
        return HttpResponse::BadRequest().json(json!({"error": "delete your own account from your profile"}));
    }
    if is_app_admin(&user.email) {
        return HttpResponse::Forbidden()
            .json(json!({"error": "this is an app admin: take them out of NEXORA_APP_ADMINS first"}));
    }
    let choices: HashMap<String, HomeChoice> = match shared_homes(conn, &user) {
        Ok(h) => h.into_iter().map(|h| (h.home_id, HomeChoice::Delete)).collect(),
        Err(e) => return internal(e),
    };
    let done = match delete_account(conn, &user, &choices) {
        Ok(d) => d,
        Err(e) => return internal(format!("deleting {}: {e:?}", user.id)),
    };
    log::warn!(
        "[accounts] {} deleted account {} <{}> (homes deleted: {:?})",
        admin.email,
        user.id,
        user.email,
        done.wiped.iter().map(|(h, d)| format!("{h} with {} devices", d.len())).collect::<Vec<_>>()
    );
    after_delete(conn, mqtt.get_ref(), &done).await;
    HttpResponse::Ok().json(json!({
        "ok": true,
        "homes_deleted": done.wiped.len(),
        "devices_wiped": done.wiped.iter().map(|(_, d)| d.len()).sum::<usize>(),
    }))
}

/// `DELETE /admin/devices/{id}`: deletes a device from whichever home it's in,
/// as its owner's Delete does.
pub async fn delete_device_api(
    pool: web::Data<DbPool>,
    mqtt: web::Data<AsyncClient>,
    req: HttpRequest,
    path: web::Path<String>,
) -> HttpResponse {
    let conn = &mut db_conn!(pool);
    let admin = admin!(req, conn);
    let home = match managed_devices::table
        .find(path.as_str())
        .select(managed_devices::user_id)
        .first::<String>(conn)
        .optional()
    {
        Ok(Some(h)) => h,
        Ok(None) => return HttpResponse::NotFound().finish(),
        Err(e) => return internal(e),
    };
    match crate::templates::web::delete_device(conn, mqtt.get_ref(), &home, &path).await {
        Ok(true) => {
            log::warn!("[accounts] {} deleted device {} from home {home}", admin.email, path.as_str());
            HttpResponse::NoContent().finish()
        }
        Ok(false) => HttpResponse::NotFound().finish(),
        Err(e) => internal(e),
    }
}
