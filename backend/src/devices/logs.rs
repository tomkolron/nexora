//! What devices publish on their `log` topic (their system info when asked
//! over `debug`, and whatever else the firmware logs), kept in `device_logs`
//! for the monitoring panel: LOG_RETENTION and at most LINES_PER_DEVICE lines
//! per device, so a server restart (every deploy) doesn't lose them.
//!
//! Written by ingest in its batch's transaction, so a batch that's retried
//! doesn't log twice. Pruned hourly with the health monitor's other history.

use chrono::{Duration, NaiveDateTime};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use serde::Serialize;

use crate::schema::device_logs;

/// Lines older than this are dropped.
pub const LOG_RETENTION: Duration = Duration::days(7);
/// And at most this many per device, so one chatty device can't grow the
/// table without bound inside the retention window.
pub const LINES_PER_DEVICE: i64 = 500;
/// Longer lines are cut to this many characters.
const MAX_LINE: usize = 1000;

#[derive(Queryable, Serialize, Clone, Debug, PartialEq)]
pub struct LogLine {
    #[serde(skip)]
    pub id: i32,
    pub text: String,
    pub at: NaiveDateTime,
}

pub fn record(
    conn: &mut SqliteConnection,
    home_id: &str,
    device_id: &str,
    text: &str,
    at: NaiveDateTime,
) -> QueryResult<()> {
    let text: String = text.chars().take(MAX_LINE).collect();
    diesel::insert_into(device_logs::table)
        .values((
            device_logs::home_id.eq(home_id),
            device_logs::device_id.eq(device_id),
            device_logs::text.eq(text),
            device_logs::created_at.eq(at),
        ))
        .execute(conn)?;
    Ok(())
}

/// The device's last `limit` lines, oldest first.
pub fn lines(conn: &mut SqliteConnection, home_id: &str, device_id: &str, limit: i64) -> QueryResult<Vec<LogLine>> {
    let mut l: Vec<LogLine> = device_logs::table
        .filter(device_logs::home_id.eq(home_id))
        .filter(device_logs::device_id.eq(device_id))
        .order(device_logs::id.desc())
        .limit(limit)
        .select((device_logs::id, device_logs::text, device_logs::created_at))
        .load(conn)?;
    l.reverse();
    Ok(l)
}

pub fn forget(conn: &mut SqliteConnection, home_id: &str, device_id: &str) -> QueryResult<usize> {
    diesel::delete(
        device_logs::table
            .filter(device_logs::home_id.eq(home_id))
            .filter(device_logs::device_id.eq(device_id)),
    )
    .execute(conn)
}

/// Drops lines past the retention window, then each device's oldest past
/// LINES_PER_DEVICE. Only devices over the cap are touched, each by index.
pub fn prune(conn: &mut SqliteConnection, now: NaiveDateTime) -> QueryResult<usize> {
    let mut removed =
        diesel::delete(device_logs::table.filter(device_logs::created_at.lt(now - LOG_RETENTION))).execute(conn)?;
    let over: Vec<(String, String)> = device_logs::table
        .group_by((device_logs::home_id, device_logs::device_id))
        .having(diesel::dsl::count_star().gt(LINES_PER_DEVICE))
        .select((device_logs::home_id, device_logs::device_id))
        .load(conn)?;
    for (home, device) in over {
        let device_lines = || {
            device_logs::table
                .filter(device_logs::home_id.eq(home.clone()))
                .filter(device_logs::device_id.eq(device.clone()))
        };
        // The oldest line kept: everything before it goes.
        let keep_from: Option<i32> = device_lines()
            .order(device_logs::id.desc())
            .offset(LINES_PER_DEVICE - 1)
            .select(device_logs::id)
            .first(conn)
            .optional()?;
        if let Some(id) = keep_from {
            removed += diesel::delete(device_lines().filter(device_logs::id.lt(id))).execute(conn)?;
        }
    }
    Ok(removed)
}
