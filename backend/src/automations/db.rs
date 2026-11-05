use chrono::{NaiveDateTime, Utc};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use uuid::Uuid;

use super::models::{AutomationRow, Neighbor, NewAutomationRow, Person, SettingsRow};
use super::sun::Geo;
use crate::schema::{automation_settings, automations, lan_neighbors, managed_devices, presence_people, presence_scanners};

// ── Automations ───────────────────────────────────────────────────────────────

pub fn list_automations(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Vec<AutomationRow>> {
    automations::table
        .filter(automations::user_id.eq(user_id))
        .order(automations::created_at.asc())
        .select(AutomationRow::as_select())
        .load(conn)
}

pub fn get_automation(conn: &mut SqliteConnection, id: &str, user_id: &str) -> QueryResult<Option<AutomationRow>> {
    automations::table
        .filter(automations::id.eq(id).and(automations::user_id.eq(user_id)))
        .select(AutomationRow::as_select())
        .first(conn)
        .optional()
}

pub struct AutomationFields<'a> {
    pub name: &'a str,
    pub enabled: bool,
    pub trigger_json: String,
    pub condition_json: String,
    pub actions_json: String,
    pub next_fire_at: Option<NaiveDateTime>,
}

pub fn create_automation(conn: &mut SqliteConnection, user_id: &str, f: AutomationFields) -> QueryResult<AutomationRow> {
    let new = NewAutomationRow {
        id: Uuid::new_v4().to_string(),
        user_id: user_id.to_string(),
        name: f.name.to_string(),
        enabled: f.enabled,
        trigger_json: f.trigger_json,
        condition_json: f.condition_json,
        actions_json: f.actions_json,
        next_fire_at: f.next_fire_at,
        updated_at: Utc::now().naive_utc(),
    };
    diesel::insert_into(automations::table).values(&new).execute(conn)?;
    automations::table
        .find(&new.id)
        .select(AutomationRow::as_select())
        .first(conn)
}

pub fn update_automation(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
    f: AutomationFields,
) -> QueryResult<usize> {
    diesel::update(automations::table.filter(automations::id.eq(id).and(automations::user_id.eq(user_id))))
        .set((
            automations::name.eq(f.name),
            automations::enabled.eq(f.enabled),
            automations::trigger_json.eq(f.trigger_json),
            automations::condition_json.eq(f.condition_json),
            automations::actions_json.eq(f.actions_json),
            automations::next_fire_at.eq(f.next_fire_at),
            automations::updated_at.eq(Utc::now().naive_utc()),
        ))
        .execute(conn)
}

pub fn set_enabled(
    conn: &mut SqliteConnection,
    id: &str,
    user_id: &str,
    enabled: bool,
    next_fire_at: Option<NaiveDateTime>,
) -> QueryResult<usize> {
    diesel::update(automations::table.filter(automations::id.eq(id).and(automations::user_id.eq(user_id))))
        .set((
            automations::enabled.eq(enabled),
            automations::next_fire_at.eq(next_fire_at),
            automations::updated_at.eq(Utc::now().naive_utc()),
        ))
        .execute(conn)
}

pub fn set_next_fire(conn: &mut SqliteConnection, id: &str, next_fire_at: Option<NaiveDateTime>) -> QueryResult<usize> {
    diesel::update(automations::table.find(id))
        .set(automations::next_fire_at.eq(next_fire_at))
        .execute(conn)
}

pub fn delete_automation(conn: &mut SqliteConnection, id: &str, user_id: &str) -> QueryResult<usize> {
    diesel::delete(automations::table.filter(automations::id.eq(id).and(automations::user_id.eq(user_id)))).execute(conn)
}

/// Enabled automations whose next run is at or before `now`, oldest first.
pub fn due_automations(conn: &mut SqliteConnection, now: NaiveDateTime) -> QueryResult<Vec<AutomationRow>> {
    automations::table
        .filter(automations::enabled.eq(true))
        .filter(automations::next_fire_at.le(now))
        .order(automations::next_fire_at.asc())
        .limit(500)
        .select(AutomationRow::as_select())
        .load(conn)
}

/// Take ownership of one due run: moves `next_fire_at` from the value we read
/// to `next` (or deletes a one-shot when `delete_after`) — only if nobody else
/// did first. Returns whether we won. This compare-and-set is what keeps a
/// timer from firing twice when two backend processes overlap (rolling
/// deploys) or a tick runs long.
pub fn claim_run(
    conn: &mut SqliteConnection,
    id: &str,
    seen_next: NaiveDateTime,
    next: Option<NaiveDateTime>,
    delete_after: bool,
) -> QueryResult<bool> {
    let row = automations::table
        .filter(automations::id.eq(id))
        .filter(automations::enabled.eq(true))
        .filter(automations::next_fire_at.eq(seen_next));
    let n = if delete_after {
        diesel::delete(row).execute(conn)?
    } else {
        diesel::update(row).set(automations::next_fire_at.eq(next)).execute(conn)?
    };
    Ok(n == 1)
}

pub fn mark_fired(conn: &mut SqliteConnection, id: &str, now: NaiveDateTime) -> QueryResult<usize> {
    diesel::update(automations::table.find(id))
        .set(automations::last_fired_at.eq(now))
        .execute(conn)
}

/// Enabled presence automations for a user (rows the scheduler never polls).
pub fn presence_automations(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Vec<AutomationRow>> {
    automations::table
        .filter(automations::user_id.eq(user_id))
        .filter(automations::enabled.eq(true))
        .filter(automations::next_fire_at.is_null())
        .select(AutomationRow::as_select())
        .load(conn)
}

// ── Settings ──────────────────────────────────────────────────────────────────

pub fn get_settings(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Option<SettingsRow>> {
    automation_settings::table
        .find(user_id)
        .select(SettingsRow::as_select())
        .first(conn)
        .optional()
}

/// The user's timezone and (approximate) location: everything time rules
/// need. UTC and no location until they're set.
pub fn user_place(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<(chrono_tz::Tz, Option<Geo>)> {
    let s = get_settings(conn, user_id)?;
    let tz = super::schedule::parse_tz(s.as_ref().and_then(|s| s.timezone.as_deref()).unwrap_or("UTC"));
    Ok((tz, s.as_ref().and_then(|s| s.geo())))
}

/// Set or clear the home's location (already rounded).
pub fn set_location(conn: &mut SqliteConnection, user_id: &str, geo: Option<Geo>) -> QueryResult<usize> {
    let now = Utc::now().naive_utc();
    let (lat, lng) = (geo.map(|g| g.lat), geo.map(|g| g.lng));
    diesel::insert_into(automation_settings::table)
        .values((
            automation_settings::user_id.eq(user_id),
            automation_settings::latitude.eq(lat),
            automation_settings::longitude.eq(lng),
            automation_settings::updated_at.eq(now),
        ))
        .on_conflict(automation_settings::user_id)
        .do_update()
        .set((
            automation_settings::latitude.eq(lat),
            automation_settings::longitude.eq(lng),
            automation_settings::updated_at.eq(now),
        ))
        .execute(conn)
}

pub fn upsert_settings(
    conn: &mut SqliteConnection,
    user_id: &str,
    timezone: Option<&str>,
    away_after_minutes: i32,
    scanner_device_ids: &str,
) -> QueryResult<usize> {
    let now = Utc::now().naive_utc();
    diesel::insert_into(automation_settings::table)
        .values((
            automation_settings::user_id.eq(user_id),
            automation_settings::timezone.eq(timezone),
            automation_settings::away_after_minutes.eq(away_after_minutes),
            automation_settings::scanner_device_ids.eq(scanner_device_ids),
            automation_settings::updated_at.eq(now),
        ))
        .on_conflict(automation_settings::user_id)
        .do_update()
        .set((
            automation_settings::timezone.eq(timezone),
            automation_settings::away_after_minutes.eq(away_after_minutes),
            automation_settings::scanner_device_ids.eq(scanner_device_ids),
            automation_settings::updated_at.eq(now),
        ))
        .execute(conn)
}

pub fn touch_last_scan(conn: &mut SqliteConnection, user_id: &str, now: NaiveDateTime) -> QueryResult<usize> {
    diesel::insert_into(automation_settings::table)
        .values((
            automation_settings::user_id.eq(user_id),
            automation_settings::last_scan_at.eq(now),
            automation_settings::updated_at.eq(now),
        ))
        .on_conflict(automation_settings::user_id)
        .do_update()
        .set(automation_settings::last_scan_at.eq(now))
        .execute(conn)
}

/// Record that this watcher just reported. Ignored for a device that isn't
/// the user's (it can't be one of their watchers).
pub fn touch_scanner(conn: &mut SqliteConnection, user_id: &str, device_id: &str, now: NaiveDateTime) -> QueryResult<usize> {
    let owned: i64 = managed_devices::table
        .filter(managed_devices::id.eq(device_id))
        .filter(managed_devices::user_id.eq(user_id))
        .count()
        .get_result(conn)?;
    if owned == 0 {
        return Ok(0);
    }
    diesel::insert_into(presence_scanners::table)
        .values((
            presence_scanners::device_id.eq(device_id),
            presence_scanners::user_id.eq(user_id),
            presence_scanners::last_scan_at.eq(now),
        ))
        .on_conflict(presence_scanners::device_id)
        .do_update()
        .set(presence_scanners::last_scan_at.eq(now))
        .execute(conn)
}

/// Every device that ever reported a sweep for this user, with its last one.
pub fn scanner_reports(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Vec<(String, NaiveDateTime)>> {
    presence_scanners::table
        .filter(presence_scanners::user_id.eq(user_id))
        .select((presence_scanners::device_id, presence_scanners::last_scan_at))
        .load(conn)
}

// ── People ────────────────────────────────────────────────────────────────────

pub fn list_people(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Vec<Person>> {
    presence_people::table
        .filter(presence_people::user_id.eq(user_id))
        .order(presence_people::created_at.asc())
        .select(Person::as_select())
        .load(conn)
}

pub fn create_person(conn: &mut SqliteConnection, user_id: &str, name: &str, mac: &str) -> QueryResult<Person> {
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().naive_utc();
    // A phone already on the LAN right now counts as home from the start, so
    // registering it doesn't fire an "arrive" a minute later.
    let seen = lan_neighbors::table
        .find((user_id, mac))
        .select(lan_neighbors::last_seen_at)
        .first::<NaiveDateTime>(conn)
        .optional()?
        .filter(|t| now - *t < chrono::Duration::minutes(5));
    diesel::insert_into(presence_people::table)
        .values((
            presence_people::id.eq(&id),
            presence_people::user_id.eq(user_id),
            presence_people::name.eq(name),
            presence_people::mac.eq(mac),
            presence_people::is_home.eq(seen.is_some()),
            presence_people::last_seen_at.eq(seen),
            presence_people::changed_at.eq(seen.map(|_| now)),
            presence_people::updated_at.eq(now),
        ))
        .execute(conn)?;
    presence_people::table.find(&id).select(Person::as_select()).first(conn)
}

/// Links a person to a home member (or unlinks with `None`).
pub fn set_person_member(conn: &mut SqliteConnection, id: &str, user_id: &str, member: Option<&str>) -> QueryResult<usize> {
    diesel::update(presence_people::table.filter(presence_people::id.eq(id).and(presence_people::user_id.eq(user_id))))
        .set(presence_people::member_user_id.eq(member))
        .execute(conn)
}

pub fn update_person(conn: &mut SqliteConnection, id: &str, user_id: &str, name: &str, mac: &str) -> QueryResult<usize> {
    diesel::update(presence_people::table.filter(presence_people::id.eq(id).and(presence_people::user_id.eq(user_id))))
        .set((
            presence_people::name.eq(name),
            presence_people::mac.eq(mac),
            presence_people::updated_at.eq(Utc::now().naive_utc()),
        ))
        .execute(conn)
}

pub fn delete_person(conn: &mut SqliteConnection, id: &str, user_id: &str) -> QueryResult<usize> {
    diesel::delete(presence_people::table.filter(presence_people::id.eq(id).and(presence_people::user_id.eq(user_id)))).execute(conn)
}

pub fn mark_seen(conn: &mut SqliteConnection, person_id: &str, now: NaiveDateTime) -> QueryResult<usize> {
    diesel::update(presence_people::table.find(person_id))
        .set(presence_people::last_seen_at.eq(now))
        .execute(conn)
}

/// Flip a person's home state if it still is `!home`. Returns whether this call
/// made the change, so concurrent processes report each transition once.
pub fn flip_home(conn: &mut SqliteConnection, person_id: &str, home: bool, now: NaiveDateTime) -> QueryResult<bool> {
    let n = diesel::update(
        presence_people::table
            .filter(presence_people::id.eq(person_id))
            .filter(presence_people::is_home.eq(!home)),
    )
    .set((presence_people::is_home.eq(home), presence_people::changed_at.eq(now)))
    .execute(conn)?;
    Ok(n == 1)
}

/// Users with at least one person currently marked home.
pub fn users_with_someone_home(conn: &mut SqliteConnection) -> QueryResult<Vec<String>> {
    presence_people::table
        .filter(presence_people::is_home.eq(true))
        .select(presence_people::user_id)
        .distinct()
        .load(conn)
}

// ── LAN neighbors ─────────────────────────────────────────────────────────────

pub fn upsert_neighbor(
    conn: &mut SqliteConnection,
    user_id: &str,
    mac: &str,
    ip: &str,
    reporter_id: &str,
    now: NaiveDateTime,
) -> QueryResult<usize> {
    diesel::insert_into(lan_neighbors::table)
        .values((
            lan_neighbors::user_id.eq(user_id),
            lan_neighbors::mac.eq(mac),
            lan_neighbors::ip.eq(ip),
            lan_neighbors::reporter_id.eq(reporter_id),
            lan_neighbors::first_seen_at.eq(now),
            lan_neighbors::last_seen_at.eq(now),
        ))
        .on_conflict((lan_neighbors::user_id, lan_neighbors::mac))
        .do_update()
        .set((
            lan_neighbors::ip.eq(ip),
            lan_neighbors::reporter_id.eq(reporter_id),
            lan_neighbors::last_seen_at.eq(now),
        ))
        .execute(conn)
}

pub fn recent_neighbors(conn: &mut SqliteConnection, user_id: &str, since: NaiveDateTime) -> QueryResult<Vec<Neighbor>> {
    lan_neighbors::table
        .filter(lan_neighbors::user_id.eq(user_id))
        .filter(lan_neighbors::last_seen_at.ge(since))
        .order(lan_neighbors::last_seen_at.desc())
        .select(Neighbor::as_select())
        .load(conn)
}

/// The address most recently seen at `ip` since `since` — how a phone that
/// knows its own Wi-Fi IP finds its (possibly private) MAC.
pub fn neighbor_at_ip(conn: &mut SqliteConnection, user_id: &str, ip: &str, since: NaiveDateTime) -> QueryResult<Option<Neighbor>> {
    lan_neighbors::table
        .filter(lan_neighbors::user_id.eq(user_id))
        .filter(lan_neighbors::ip.eq(ip))
        .filter(lan_neighbors::last_seen_at.ge(since))
        .order(lan_neighbors::last_seen_at.desc())
        .select(Neighbor::as_select())
        .first(conn)
        .optional()
}

pub fn prune_neighbors(conn: &mut SqliteConnection, before: NaiveDateTime) -> QueryResult<usize> {
    diesel::delete(lan_neighbors::table.filter(lan_neighbors::last_seen_at.lt(before))).execute(conn)
}
