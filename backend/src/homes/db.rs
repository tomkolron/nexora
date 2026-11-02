use chrono::{NaiveDateTime, Utc};
use diesel::prelude::*;

use super::{AccessRule, Level, Role, Subject};
use crate::schema::{
    commands, device_units, home_invites, home_members, integration_devices, integrations, invite_emails,
    managed_devices, member_access, presence_people, templates, users,
};
use crate::users::models::User;

#[derive(Queryable, Selectable, Debug, Clone)]
#[diesel(table_name = home_members)]
pub struct MemberRow {
    pub user_id: String,
    pub home_id: String,
    pub role: String,
    pub invited_by: Option<String>,
    pub created_at: NaiveDateTime,
    pub updated_at: NaiveDateTime,
}

#[derive(Queryable, Selectable, Debug, Clone)]
#[diesel(table_name = home_invites)]
pub struct InviteRow {
    pub id: String,
    pub home_id: String,
    pub email: Option<String>,
    pub role: String,
    pub access_json: String,
    pub token_hash: String,
    pub created_by: String,
    pub created_at: NaiveDateTime,
    pub expires_at: NaiveDateTime,
    pub accepted_at: Option<NaiveDateTime>,
    pub accepted_by: Option<String>,
    pub revoked_at: Option<NaiveDateTime>,
}

impl InviteRow {
    pub fn access(&self) -> Vec<AccessRule> {
        serde_json::from_str(&self.access_json).unwrap_or_default()
    }

    pub fn is_pending(&self, now: NaiveDateTime) -> bool {
        self.accepted_at.is_none() && self.revoked_at.is_none() && self.expires_at > now
    }
}

// ── Members ──────────────────────────────────────────────────────────────────

pub fn membership(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Option<MemberRow>> {
    home_members::table
        .find(user_id)
        .select(MemberRow::as_select())
        .first(conn)
        .optional()
}

pub fn access_rules(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Vec<AccessRule>> {
    let rows: Vec<(String, String, String)> = member_access::table
        .filter(member_access::user_id.eq(user_id))
        .select((member_access::subject_kind, member_access::subject_id, member_access::level))
        .load(conn)?;
    Ok(rows
        .into_iter()
        .filter_map(|(kind, id, level)| {
            Some(AccessRule { kind: Subject::parse(&kind)?, id, level: Level::parse(&level)? })
        })
        .collect())
}

/// Replaces a member's limits. Rules for subjects outside the home are
/// dropped by the caller (see `web::validate_access`). Bumps the membership's
/// `updated_at`, which tells the member's next sync to resend what they can see.
pub fn set_access(conn: &mut SqliteConnection, user_id: &str, rules: &[AccessRule]) -> QueryResult<()> {
    diesel::update(home_members::table.find(user_id))
        .set(home_members::updated_at.eq(Utc::now().naive_utc()))
        .execute(conn)?;
    diesel::delete(member_access::table.filter(member_access::user_id.eq(user_id))).execute(conn)?;
    for r in rules.iter().filter(|r| r.matters()) {
        diesel::insert_into(member_access::table)
            .values((
                member_access::user_id.eq(user_id),
                member_access::subject_kind.eq(r.kind.as_str()),
                member_access::subject_id.eq(&r.id),
                member_access::level.eq(r.level.as_str()),
            ))
            .execute(conn)?;
    }
    Ok(())
}

pub fn list_members(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<Vec<(MemberRow, User)>> {
    home_members::table
        .inner_join(users::table.on(users::id.eq(home_members::user_id)))
        .filter(home_members::home_id.eq(home_id))
        .order(home_members::created_at.asc())
        .select((MemberRow::as_select(), User::as_select()))
        .load(conn)
}

/// The person who owns the home: the member it was handed to, else the
/// home's own account (`None` only if neither exists).
pub fn current_owner(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<Option<User>> {
    let handed: Option<User> = home_members::table
        .inner_join(users::table.on(users::id.eq(home_members::user_id)))
        .filter(home_members::home_id.eq(home_id))
        .filter(home_members::role.eq("owner"))
        .select(User::as_select())
        .first(conn)
        .optional()?;
    match handed {
        Some(u) => Ok(Some(u)),
        None => get_user(conn, home_id),
    }
}

pub fn get_user(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Option<User>> {
    users::table.find(user_id).select(User::as_select()).first(conn).optional()
}

pub fn set_role(conn: &mut SqliteConnection, user_id: &str, role: Role) -> QueryResult<usize> {
    diesel::update(home_members::table.find(user_id))
        .set((home_members::role.eq(role.as_str()), home_members::updated_at.eq(Utc::now().naive_utc())))
        .execute(conn)
}

/// Takes someone out of a home: their limits go with them (cascade), and a
/// presence person linked to them is unlinked (the phone stays tracked).
pub fn remove_member(conn: &mut SqliteConnection, home_id: &str, user_id: &str) -> QueryResult<usize> {
    conn.immediate_transaction(|conn| remove_member_in(conn, home_id, user_id))
}

/// [`remove_member`] inside a transaction the caller already holds.
pub fn remove_member_in(
    conn: &mut SqliteConnection,
    home_id: &str,
    user_id: &str,
) -> QueryResult<usize> {
    {
        diesel::update(
            presence_people::table
                .filter(presence_people::user_id.eq(home_id))
                .filter(presence_people::member_user_id.eq(user_id)),
        )
        .set(presence_people::member_user_id.eq(None::<String>))
        .execute(conn)?;
        diesel::delete(member_access::table.filter(member_access::user_id.eq(user_id))).execute(conn)?;
        diesel::update(
            home_invites::table
                .filter(home_invites::home_id.eq(home_id))
                .filter(home_invites::created_by.eq(user_id))
                .filter(home_invites::accepted_at.is_null())
                .filter(home_invites::revoked_at.is_null()),
        )
        .set(home_invites::revoked_at.eq(Some(Utc::now().naive_utc())))
        .execute(conn)?;
        diesel::delete(
            home_members::table
                .filter(home_members::user_id.eq(user_id))
                .filter(home_members::home_id.eq(home_id)),
        )
        .execute(conn)
    }
}

/// Whether the account has anything of its own (rooms, devices, commands,
/// integrations): such an account can't join another home without losing
/// sight of it.
pub fn has_own_home_data(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<bool> {
    use diesel::dsl::exists;
    let rooms: bool = diesel::select(exists(templates::table.filter(templates::user_id.eq(user_id)))).get_result(conn)?;
    let devices: bool =
        diesel::select(exists(managed_devices::table.filter(managed_devices::user_id.eq(user_id)))).get_result(conn)?;
    let cmds: bool = diesel::select(exists(commands::table.filter(commands::user_id.eq(user_id)))).get_result(conn)?;
    let ints: bool =
        diesel::select(exists(integrations::table.filter(integrations::user_id.eq(user_id)))).get_result(conn)?;
    // A unit they bought stays theirs until decommissioned, even with its
    // device deleted; in another home they couldn't add it back or release it.
    let units: bool =
        diesel::select(exists(device_units::table.filter(device_units::home_id.eq(user_id)))).get_result(conn)?;
    Ok(rooms || devices || cmds || ints || units)
}

pub fn has_members(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<bool> {
    use diesel::dsl::exists;
    diesel::select(exists(home_members::table.filter(home_members::home_id.eq(home_id)))).get_result(conn)
}

// ── Invites ──────────────────────────────────────────────────────────────────

pub struct NewInvite<'a> {
    pub home_id: &'a str,
    pub email: Option<&'a str>,
    pub role: Role,
    pub access: &'a [AccessRule],
    pub token_hash: &'a str,
    pub created_by: &'a str,
    pub expires_at: NaiveDateTime,
}

pub fn create_invite(conn: &mut SqliteConnection, inv: NewInvite) -> QueryResult<InviteRow> {
    let id = uuid::Uuid::new_v4().to_string();
    diesel::insert_into(home_invites::table)
        .values((
            home_invites::id.eq(&id),
            home_invites::home_id.eq(inv.home_id),
            home_invites::email.eq(inv.email),
            home_invites::role.eq(inv.role.as_str()),
            home_invites::access_json.eq(serde_json::to_string(inv.access).unwrap_or_else(|_| "[]".into())),
            home_invites::token_hash.eq(inv.token_hash),
            home_invites::created_by.eq(inv.created_by),
            home_invites::created_at.eq(Utc::now().naive_utc()),
            home_invites::expires_at.eq(inv.expires_at),
        ))
        .execute(conn)?;
    home_invites::table.find(&id).select(InviteRow::as_select()).first(conn)
}

pub fn pending_invites(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<Vec<InviteRow>> {
    let now = Utc::now().naive_utc();
    home_invites::table
        .filter(home_invites::home_id.eq(home_id))
        .filter(home_invites::accepted_at.is_null())
        .filter(home_invites::revoked_at.is_null())
        .filter(home_invites::expires_at.gt(now))
        .order(home_invites::created_at.desc())
        .select(InviteRow::as_select())
        .load(conn)
}

pub fn invite_by_token_hash(conn: &mut SqliteConnection, hash: &str) -> QueryResult<Option<InviteRow>> {
    home_invites::table
        .filter(home_invites::token_hash.eq(hash))
        .select(InviteRow::as_select())
        .first(conn)
        .optional()
}

pub fn revoke_invite(conn: &mut SqliteConnection, home_id: &str, id: &str) -> QueryResult<usize> {
    diesel::update(
        home_invites::table
            .filter(home_invites::id.eq(id))
            .filter(home_invites::home_id.eq(home_id))
            .filter(home_invites::accepted_at.is_null()),
    )
    .set(home_invites::revoked_at.eq(Some(Utc::now().naive_utc())))
    .execute(conn)
}

/// Retires any pending invite to `email` in this home: one live invite per
/// person, so an old link stops working when a new one is sent.
pub fn revoke_pending_for_email(conn: &mut SqliteConnection, home_id: &str, email: &str) -> QueryResult<usize> {
    diesel::update(
        home_invites::table
            .filter(home_invites::home_id.eq(home_id))
            .filter(home_invites::email.eq(email))
            .filter(home_invites::accepted_at.is_null())
            .filter(home_invites::revoked_at.is_null()),
    )
    .set(home_invites::revoked_at.eq(Some(Utc::now().naive_utc())))
    .execute(conn)
}

/// Invite emails a home sent since `since` (new invites and resends; a
/// resend moves `created_at`).
/// Invite emails (new ones and resends) the home sent after `since`.
pub fn invites_sent_since(conn: &mut SqliteConnection, home_id: &str, since: NaiveDateTime) -> QueryResult<i64> {
    invite_emails::table
        .filter(invite_emails::home_id.eq(home_id))
        .filter(invite_emails::sent_at.gt(since))
        .count()
        .get_result(conn)
}

/// Counts an invite email towards the home's cap; rows past a day go.
pub fn record_invite_email(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<()> {
    let now = Utc::now().naive_utc();
    diesel::delete(invite_emails::table.filter(invite_emails::sent_at.lt(now - chrono::Duration::days(1)))).execute(conn)?;
    diesel::insert_into(invite_emails::table)
        .values((invite_emails::home_id.eq(home_id), invite_emails::sent_at.eq(now)))
        .execute(conn)?;
    Ok(())
}

/// A pending invite of this home, by id.
pub fn pending_invite(conn: &mut SqliteConnection, home_id: &str, id: &str) -> QueryResult<Option<InviteRow>> {
    let now = Utc::now().naive_utc();
    Ok(home_invites::table
        .filter(home_invites::id.eq(id))
        .filter(home_invites::home_id.eq(home_id))
        .select(InviteRow::as_select())
        .first(conn)
        .optional()?
        .filter(|i| i.is_pending(now)))
}

/// Gives an invite a new link (only its hash is stored, so resending means a
/// new token) and a fresh expiry. The old link stops working.
pub fn rotate_invite(conn: &mut SqliteConnection, id: &str, token_hash: &str, expires_at: NaiveDateTime) -> QueryResult<usize> {
    diesel::update(home_invites::table.find(id))
        .set((
            home_invites::token_hash.eq(token_hash),
            home_invites::created_at.eq(Utc::now().naive_utc()),
            home_invites::expires_at.eq(expires_at),
        ))
        .execute(conn)
}

/// The invitee turned it down.
pub fn decline_invite(conn: &mut SqliteConnection, id: &str) -> QueryResult<usize> {
    diesel::update(
        home_invites::table
            .filter(home_invites::id.eq(id))
            .filter(home_invites::accepted_at.is_null())
            .filter(home_invites::revoked_at.is_null()),
    )
    .set(home_invites::revoked_at.eq(Some(Utc::now().naive_utc())))
    .execute(conn)
}

#[derive(Debug, PartialEq, Eq)]
pub enum AcceptOutcome {
    Joined,
    /// Expired, revoked or already used (maybe by a parallel request).
    NotPending,
    /// The account already belongs to a home it doesn't own.
    AlreadyMember,
    /// The account has rooms, devices or people of its own.
    HasOwnHome,
}

/// Turns a pending invite into a membership, atomically: the invite can be
/// used once, and an account joins at most one home.
pub fn accept_invite(conn: &mut SqliteConnection, invite_id: &str, user_id: &str) -> QueryResult<AcceptOutcome> {
    conn.immediate_transaction(|conn| {
        let now = Utc::now().naive_utc();
        let Some(inv) = home_invites::table
            .find(invite_id)
            .select(InviteRow::as_select())
            .first(conn)
            .optional()?
        else {
            return Ok(AcceptOutcome::NotPending);
        };
        // The inviting home's owner has since joined another home: theirs is
        // no longer a home to join (it would hand out their rights there).
        if !inv.is_pending(now) || membership(conn, &inv.home_id)?.is_some() {
            return Ok(AcceptOutcome::NotPending);
        }
        if membership(conn, user_id)?.is_some() {
            return Ok(AcceptOutcome::AlreadyMember);
        }
        // Checked by the caller too, but again here so a parallel request
        // (adding a room, accepting someone into this account's home) can't
        // slip in between.
        if has_members(conn, user_id)? || has_own_home_data(conn, user_id)? {
            return Ok(AcceptOutcome::HasOwnHome);
        }
        // Joining another home ends this account's own: its invites go too.
        diesel::update(
            home_invites::table
                .filter(home_invites::home_id.eq(user_id))
                .filter(home_invites::accepted_at.is_null())
                .filter(home_invites::revoked_at.is_null()),
        )
        .set(home_invites::revoked_at.eq(Some(now)))
        .execute(conn)?;
        diesel::insert_into(home_members::table)
            .values((
                home_members::user_id.eq(user_id),
                home_members::home_id.eq(&inv.home_id),
                home_members::role.eq(&inv.role),
                home_members::invited_by.eq(Some(&inv.created_by)),
                home_members::created_at.eq(now),
                home_members::updated_at.eq(now),
            ))
            .execute(conn)?;
        set_access(conn, user_id, &inv.access())?;
        diesel::update(home_invites::table.find(invite_id))
            .set((home_invites::accepted_at.eq(Some(now)), home_invites::accepted_by.eq(Some(user_id))))
            .execute(conn)?;
        Ok(AcceptOutcome::Joined)
    })
}

// ── Home topology (for access checks) ────────────────────────────────────────

/// Which room each ESP32 and integration device is in, and each room's
/// devices oldest-first (a component without a pinned device builds into the
/// oldest; see templates and the app's `resolveComponentDevice`).
#[derive(Default)]
pub struct Topology {
    pub device_room: std::collections::HashMap<String, Option<String>>,
    pub room_devices: std::collections::HashMap<String, Vec<String>>,
    pub integration_device_room: std::collections::HashMap<String, Option<String>>,
}

impl Topology {
    pub fn load(conn: &mut SqliteConnection, home_id: &str) -> QueryResult<Self> {
        let devices: Vec<(String, Option<String>)> = managed_devices::table
            .filter(managed_devices::user_id.eq(home_id))
            .order(managed_devices::created_at.asc())
            .select((managed_devices::id, managed_devices::template_id))
            .load(conn)?;
        let mut t = Topology::default();
        for (id, room) in devices {
            if let Some(r) = &room {
                t.room_devices.entry(r.clone()).or_default().push(id.clone());
            }
            t.device_room.insert(id, room);
        }
        let ints: Vec<(String, Option<String>)> = integration_devices::table
            .inner_join(integrations::table)
            .filter(integrations::user_id.eq(home_id))
            .select((integration_devices::id, integration_devices::room_id))
            .load(conn)?;
        t.integration_device_room = ints.into_iter().collect();
        Ok(t)
    }

    pub fn room_of_device(&self, device_id: &str) -> Option<&str> {
        self.device_room.get(device_id).and_then(|r| r.as_deref())
    }

    pub fn room_of_integration_device(&self, id: &str) -> Option<&str> {
        self.integration_device_room.get(id).and_then(|r| r.as_deref())
    }

    /// The ESP32 a component runs on: its pinned `deviceId` if that device is
    /// still in the room, else the room's oldest device.
    pub fn component_device(&self, room_id: &str, config: &str) -> Option<&str> {
        let in_room = self.room_devices.get(room_id)?;
        let pinned = serde_json::from_str::<serde_json::Value>(config)
            .ok()
            .and_then(|v| v.get("deviceId").and_then(|d| d.as_str()).map(str::to_string));
        if let Some(p) = pinned {
            if let Some(d) = in_room.iter().find(|d| **d == p) {
                return Some(d);
            }
        }
        in_room.first().map(String::as_str)
    }
}
