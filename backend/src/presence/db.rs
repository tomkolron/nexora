//! Persistence for the paired subject and its automation.

use chrono::{NaiveDateTime, Utc};
use diesel::prelude::*;
use std::net::Ipv4Addr;

use super::models::{AutomationRow, SubjectRow};
use crate::schema::{managed_devices, presence_automations, presence_subjects};
use nexora_types::presence::{MacAddr, PresenceState};

// ── Subject ───────────────────────────────────────────────────────────────────

pub fn get_subject(
    conn: &mut SqliteConnection,
    user_id: &str,
    subject: &str,
) -> QueryResult<Option<SubjectRow>> {
    presence_subjects::table
        .filter(presence_subjects::user_id.eq(user_id))
        .filter(presence_subjects::subject.eq(subject))
        .select(SubjectRow::as_select())
        .first(conn)
        .optional()
}

/// Creates or replaces the pairing.
///
/// Re-pairing deliberately resets the state to `home`: the phone was just seen
/// on the network, so that is the truth, and carrying a stale `away` across a
/// re-pair would fire a return action on the next cycle.
pub fn upsert_subject(
    conn: &mut SqliteConnection,
    user_id: &str,
    subject: &str,
    mac: MacAddr,
    ip: Ipv4Addr,
) -> QueryResult<usize> {
    let now = Utc::now().naive_utc();
    diesel::insert_into(presence_subjects::table)
        .values((
            presence_subjects::user_id.eq(user_id),
            presence_subjects::subject.eq(subject),
            presence_subjects::mac.eq(mac.to_string()),
            presence_subjects::last_known_ip.eq(ip.to_string()),
            presence_subjects::last_seen.eq(Some(now)),
            presence_subjects::state.eq(PresenceState::Home.as_str()),
            presence_subjects::updated_at.eq(now),
        ))
        .on_conflict((presence_subjects::user_id, presence_subjects::subject))
        .do_update()
        .set((
            presence_subjects::mac.eq(mac.to_string()),
            presence_subjects::last_known_ip.eq(ip.to_string()),
            presence_subjects::last_seen.eq(Some(now)),
            presence_subjects::state.eq(PresenceState::Home.as_str()),
            presence_subjects::updated_at.eq(now),
        ))
        .execute(conn)
}

pub fn delete_subject(
    conn: &mut SqliteConnection,
    user_id: &str,
    subject: &str,
) -> QueryResult<usize> {
    diesel::delete(
        presence_subjects::table
            .filter(presence_subjects::user_id.eq(user_id))
            .filter(presence_subjects::subject.eq(subject)),
    )
    .execute(conn)
}

/// Records a successful probe, updating the address it answered on.
pub fn record_hit(
    conn: &mut SqliteConnection,
    user_id: &str,
    subject: &str,
    ip: Ipv4Addr,
    at: NaiveDateTime,
) -> QueryResult<usize> {
    diesel::update(
        presence_subjects::table
            .filter(presence_subjects::user_id.eq(user_id))
            .filter(presence_subjects::subject.eq(subject)),
    )
    .set((
        presence_subjects::last_known_ip.eq(ip.to_string()),
        presence_subjects::last_seen.eq(Some(at)),
        presence_subjects::updated_at.eq(at),
    ))
    .execute(conn)
}

pub fn set_state(
    conn: &mut SqliteConnection,
    user_id: &str,
    subject: &str,
    state: PresenceState,
) -> QueryResult<usize> {
    let now = Utc::now().naive_utc();
    diesel::update(
        presence_subjects::table
            .filter(presence_subjects::user_id.eq(user_id))
            .filter(presence_subjects::subject.eq(subject)),
    )
    .set((
        presence_subjects::state.eq(state.as_str()),
        presence_subjects::updated_at.eq(now),
    ))
    .execute(conn)
}

// ── Automation ────────────────────────────────────────────────────────────────

pub fn get_automation(
    conn: &mut SqliteConnection,
    user_id: &str,
    subject: &str,
) -> QueryResult<Option<AutomationRow>> {
    presence_automations::table
        .filter(presence_automations::user_id.eq(user_id))
        .filter(presence_automations::subject.eq(subject))
        .select(AutomationRow::as_select())
        .first(conn)
        .optional()
}

pub struct AutomationInput {
    pub enabled: bool,
    pub turn_off_on_away: Vec<String>,
    pub turn_on_on_home: Vec<String>,
    pub away_delay_secs: u32,
    pub require_dark: bool,
    pub require_room_empty: bool,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

pub fn upsert_automation(
    conn: &mut SqliteConnection,
    user_id: &str,
    subject: &str,
    input: &AutomationInput,
) -> QueryResult<usize> {
    let now = Utc::now().naive_utc();
    let off = serde_json::to_string(&input.turn_off_on_away).unwrap_or_else(|_| "[]".into());
    let on = serde_json::to_string(&input.turn_on_on_home).unwrap_or_else(|_| "[]".into());
    let delay = input.away_delay_secs as i32;

    diesel::insert_into(presence_automations::table)
        .values((
            presence_automations::user_id.eq(user_id),
            presence_automations::subject.eq(subject),
            presence_automations::enabled.eq(input.enabled),
            presence_automations::turn_off_on_away.eq(&off),
            presence_automations::turn_on_on_home.eq(&on),
            presence_automations::away_delay_secs.eq(delay),
            presence_automations::require_dark.eq(input.require_dark),
            presence_automations::require_room_empty.eq(input.require_room_empty),
            presence_automations::latitude.eq(input.latitude),
            presence_automations::longitude.eq(input.longitude),
            presence_automations::updated_at.eq(now),
        ))
        .on_conflict((
            presence_automations::user_id,
            presence_automations::subject,
        ))
        .do_update()
        .set((
            presence_automations::enabled.eq(input.enabled),
            presence_automations::turn_off_on_away.eq(&off),
            presence_automations::turn_on_on_home.eq(&on),
            presence_automations::away_delay_secs.eq(delay),
            presence_automations::require_dark.eq(input.require_dark),
            presence_automations::require_room_empty.eq(input.require_room_empty),
            presence_automations::latitude.eq(input.latitude),
            presence_automations::longitude.eq(input.longitude),
            presence_automations::updated_at.eq(now),
        ))
        .execute(conn)
}

/// Every (user, subject) whose automation is switched on and which has a paired
/// phone. The master toggle gates everything, so a disabled automation never
/// reaches the polling loop at all — no probes, no state machine, no publishing.
pub fn active_subjects(conn: &mut SqliteConnection) -> QueryResult<Vec<(String, String)>> {
    presence_automations::table
        .inner_join(
            presence_subjects::table.on(presence_subjects::user_id
                .eq(presence_automations::user_id)
                .and(presence_subjects::subject.eq(presence_automations::subject))),
        )
        .filter(presence_automations::enabled.eq(true))
        .select((presence_automations::user_id, presence_automations::subject))
        .load(conn)
}

// ── Probe nodes ───────────────────────────────────────────────────────────────

/// The devices available to probe from.
///
/// Every managed device is a candidate rather than a curated subset: nodes are
/// ranked and capped at fan-out time, and a node that is powered off simply
/// never answers, which the OR across nodes already absorbs. Requiring the user
/// to nominate probe nodes would be one more setup step that silently breaks
/// when that particular device is unplugged.
pub fn probe_nodes(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Vec<String>> {
    managed_devices::table
        .filter(managed_devices::user_id.eq(user_id))
        .select(managed_devices::id)
        .load(conn)
}
