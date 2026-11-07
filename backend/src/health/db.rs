//! Storage for device connectivity, connection history and diagnosed issues.

use std::collections::HashMap;

use chrono::{Duration, NaiveDateTime};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;
use uuid::Uuid;

use super::models::{DeviceHealth, HealthIssue, HealthSummary, NewHealthIssue, Vitals};
use super::rules::Finding;
use crate::devices::ingest::Incoming;
use crate::schema::{device_events, device_health, health_issues};

/// Connection events older than this are dropped (the rules look back 24 h;
/// the rest is there to answer "when did this start?").
pub const EVENT_RETENTION: Duration = Duration::days(30);
/// And at most this many per device, so one device stuck in a reconnect loop
/// can't grow the table without bound inside the retention window.
pub const EVENTS_PER_DEVICE: i64 = 1000;
/// Resolved issues are kept this long, then pruned.
pub const RESOLVED_RETENTION: Duration = Duration::days(30);
/// A first report with less uptime than this is treated as a fresh boot.
const BOOT_UPTIME_S: i64 = 600;

pub const CONNECT: &str = "connect";
pub const DISCONNECT: &str = "disconnect";
pub const REBOOT: &str = "reboot";

// ── Device rows ───────────────────────────────────────────────────────────────

type RowFilter = diesel::dsl::And<
    diesel::dsl::Eq<device_health::user_id, String>,
    diesel::dsl::Eq<device_health::device_id, String>,
>;

fn row(user_id: &str, device_id: &str) -> diesel::dsl::Filter<device_health::table, RowFilter> {
    device_health::table.filter(
        device_health::user_id
            .eq(user_id.to_string())
            .and(device_health::device_id.eq(device_id.to_string())),
    )
}

fn ensure_row(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    now: NaiveDateTime,
) -> QueryResult<()> {
    diesel::insert_or_ignore_into(device_health::table)
        .values((
            device_health::user_id.eq(user_id),
            device_health::device_id.eq(device_id),
            device_health::status_changed_at.eq(now),
        ))
        .execute(conn)?;
    Ok(())
}

pub fn get(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
) -> QueryResult<Option<DeviceHealth>> {
    row(user_id, device_id).first(conn).optional()
}

pub fn list_for_user(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<Vec<DeviceHealth>> {
    device_health::table
        .filter(device_health::user_id.eq(user_id))
        .load(conn)
}

pub fn insert_event(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    kind: &str,
    detail: Option<&str>,
    at: NaiveDateTime,
) -> QueryResult<()> {
    diesel::insert_into(device_events::table)
        .values((
            device_events::user_id.eq(user_id),
            device_events::device_id.eq(device_id),
            device_events::kind.eq(kind),
            device_events::detail.eq(detail),
            device_events::created_at.eq(at),
        ))
        .execute(conn)?;
    Ok(())
}

/// Whether a message on this topic was sent by the device itself (and so
/// proves it is alive). Under `home/#` the backend also sees what the app and
/// the backend send *to* the device, and the broker's last-will "offline".
pub fn is_from_device(suffix: &str, payload: &str) -> bool {
    if suffix == "status" {
        return payload == "online";
    }
    !(suffix.ends_with("_cmd")
        || matches!(
            suffix,
            "ping" | "debug" | "restart" | "nvs_clear" | "ota/cmd" | "ota/state" | "bridge/req"
        ))
}

/// Records the health-relevant part of an inbound message. Returns true when
/// the message is fully handled here (status, heartbeat) and must not be
/// stored as component state.
pub fn observe(conn: &mut SqliteConnection, m: &Incoming, now: NaiveDateTime) -> QueryResult<bool> {
    match m.suffix.as_str() {
        "status" => {
            record_status(conn, &m.user_id, &m.device_id, &m.payload, m.retained, now)?;
            Ok(true)
        }
        "health" => {
            if !m.retained
                && let Some(v) = parse_heartbeat(&m.payload)
            {
                record_vitals(conn, &m.user_id, &m.device_id, &v, true, now)?;
            }
            Ok(true)
        }
        // Firmware without the heartbeat still logs its vitals on every connect.
        "log" if !m.retained => {
            if let Some(v) = parse_system_info(&m.payload) {
                record_vitals(conn, &m.user_id, &m.device_id, &v, false, now)?;
            }
            Ok(false)
        }
        _ => Ok(false),
    }
}

/// `status` is "online" when the device connects and "offline" when the broker
/// publishes its last will. Both are retained, so on every (re)subscribe the
/// backend is handed the last value again: that only fills in a device it has
/// never observed, and never counts as a connection.
fn record_status(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    payload: &str,
    retained: bool,
    now: NaiveDateTime,
) -> QueryResult<()> {
    let online = match payload {
        "online" => true,
        "offline" => false,
        _ => return Ok(()),
    };
    let status = if online { "online" } else { "offline" };
    ensure_row(conn, user_id, device_id, now)?;
    let prev = get(conn, user_id, device_id)?
        .map(|h| h.status)
        .unwrap_or_default();
    if retained {
        if prev == "unknown" {
            super::schedule::stage(user_id);
            diesel::update(row(user_id, device_id))
                .set((
                    device_health::status.eq(status),
                    device_health::status_changed_at.eq(now),
                ))
                .execute(conn)?;
        }
        return Ok(());
    }
    if online {
        // Every live "online" is a fresh MQTT session, even when the drop that
        // preceded it went unnoticed (no last will, or a reconnect inside the
        // keepalive), so it is always counted.
        super::schedule::stage(user_id);
        diesel::update(row(user_id, device_id))
            .set((
                device_health::status.eq(status),
                device_health::status_changed_at.eq(now),
            ))
            .execute(conn)?;
        insert_event(conn, user_id, device_id, CONNECT, None, now)?;
    } else if prev != "offline" {
        super::schedule::stage(user_id);
        diesel::update(row(user_id, device_id))
            .set((
                device_health::status.eq(status),
                device_health::status_changed_at.eq(now),
            ))
            .execute(conn)?;
        insert_event(
            conn,
            user_id,
            device_id,
            DISCONNECT,
            Some("connection lost"),
            now,
        )?;
    }
    Ok(())
}

/// The device was just heard from: it is online and its last-seen moves on.
pub fn touch_seen(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    now: NaiveDateTime,
) -> QueryResult<()> {
    ensure_row(conn, user_id, device_id, now)?;
    diesel::update(row(user_id, device_id))
        .set(device_health::last_seen_at.eq(now))
        .execute(conn)?;
    let came_back = diesel::update(row(user_id, device_id).filter(device_health::status.ne("online")))
        .set((
            device_health::status.eq("online"),
            device_health::status_changed_at.eq(now),
        ))
        .execute(conn)?;
    if came_back > 0 {
        super::schedule::stage(user_id);
    }
    Ok(())
}

pub fn record_vitals(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
    v: &Vitals,
    heartbeat: bool,
    now: NaiveDateTime,
) -> QueryResult<()> {
    ensure_row(conn, user_id, device_id, now)?;
    let prev = get(conn, user_id, device_id)?;
    let prev_uptime = prev.as_ref().and_then(|p| p.uptime_s);
    let prev_rssi = prev.as_ref().and_then(|p| p.rssi);

    let rebooted = match (prev_uptime, v.uptime_s) {
        (Some(before), Some(now_up)) => now_up < before,
        (None, Some(now_up)) => now_up < BOOT_UPTIME_S,
        _ => false,
    };
    // One sample can be an outlier (a microwave, a door closing); smooth so a
    // single bad reading doesn't raise a weak-signal issue on its own.
    let rssi = match (prev_rssi, v.rssi.filter(|r| *r < 0)) {
        (Some(old), Some(sample)) => Some(((old * 3 + sample) as f64 / 4.0).round() as i32),
        (None, Some(sample)) => Some(sample),
        (old, None) => old,
    };

    diesel::update(row(user_id, device_id))
        .set((
            device_health::rssi.eq(rssi),
            device_health::uptime_s.eq(v.uptime_s.or(prev_uptime)),
            device_health::free_heap.eq(v.free_heap.or(prev.as_ref().and_then(|p| p.free_heap))),
            device_health::min_free_heap.eq(v
                .min_free_heap
                .or(prev.as_ref().and_then(|p| p.min_free_heap))),
            device_health::reset_reason.eq(v
                .reset_reason
                .clone()
                .or(prev.as_ref().and_then(|p| p.reset_reason.clone()))),
        ))
        .execute(conn)?;
    if heartbeat {
        diesel::update(row(user_id, device_id))
            .set(device_health::heartbeat_at.eq(now))
            .execute(conn)?;
    }
    // Only what can change a finding marks the home for re-evaluation: a
    // reboot, the signal or memory crossing a threshold, the first heartbeat
    // (which makes Restart available).
    let low_heap = |h: Option<i32>| h.is_some_and(|h| h > 0 && h < super::rules::LOW_HEAP_BYTES);
    let new_min_heap = v.min_free_heap.or(prev.as_ref().and_then(|p| p.min_free_heap));
    if rebooted
        || rssi.and_then(super::rules::weak_signal_severity) != prev_rssi.and_then(super::rules::weak_signal_severity)
        || low_heap(new_min_heap) != low_heap(prev.as_ref().and_then(|p| p.min_free_heap))
        || (heartbeat && prev.as_ref().is_none_or(|p| p.heartbeat_at.is_none()))
    {
        super::schedule::stage(user_id);
    }
    if rebooted {
        insert_event(
            conn,
            user_id,
            device_id,
            REBOOT,
            v.reset_reason.as_deref(),
            now,
        )?;
    }
    Ok(())
}

/// `{"rssi":-61,"uptime":3600,"heap":181000,"min_heap":170000,"reset":"crash"}`
pub fn parse_heartbeat(payload: &str) -> Option<Vitals> {
    let v: serde_json::Value = serde_json::from_str(payload).ok()?;
    let int = |k: &str| v.get(k).and_then(|x| x.as_i64());
    Some(Vitals {
        rssi: int("rssi").map(|r| r as i32),
        uptime_s: int("uptime"),
        free_heap: int("heap").map(|h| h as i32),
        min_free_heap: int("min_heap").map(|h| h as i32),
        reset_reason: v.get("reset").and_then(|r| r.as_str()).map(str::to_string),
    })
}

/// The line NexoraDevice logs on connect:
/// `fw 1.2.0 | ESP32-C3 | up 0h00m05s | heap 180 KB free (min 170 KB) | WiFi -61 dBm ch 6 | IP 10.0.0.5 | last reset: power-on`
pub fn parse_system_info(line: &str) -> Option<Vitals> {
    if !line.starts_with("fw ") || !line.contains(" | up ") {
        return None;
    }
    let mut v = Vitals::default();
    for part in line.split(" | ") {
        if let Some(up) = part.strip_prefix("up ") {
            v.uptime_s = parse_hms(up);
        } else if let Some(heap) = part.strip_prefix("heap ") {
            // "180 KB free (min 170 KB)"
            let mut nums = heap
                .split(|c: char| !c.is_ascii_digit())
                .filter(|s| !s.is_empty())
                .filter_map(|s| s.parse::<i32>().ok());
            v.free_heap = nums.next().map(|kb| kb * 1024);
            v.min_free_heap = nums.next().map(|kb| kb * 1024);
        } else if let Some(wifi) = part.strip_prefix("WiFi ") {
            v.rssi = wifi.split_whitespace().next().and_then(|s| s.parse().ok());
        } else if let Some(reason) = part.strip_prefix("last reset: ") {
            v.reset_reason = Some(reason.trim().to_string());
        }
    }
    Some(v)
}

/// "1h02m03s" → 3723
fn parse_hms(s: &str) -> Option<i64> {
    let (h, rest) = s.split_once('h')?;
    let (m, rest) = rest.split_once('m')?;
    let sec = rest.strip_suffix('s')?;
    Some(h.parse::<i64>().ok()? * 3600 + m.parse::<i64>().ok()? * 60 + sec.parse::<i64>().ok()?)
}

/// Marks devices that went quiet as offline, as if their last will had been
/// delivered at their last sign of life. Returns the homes they belong to (one
/// entry per device).
pub fn mark_quiet_offline(
    conn: &mut SqliteConnection,
    cutoff: NaiveDateTime,
    now: NaiveDateTime,
) -> QueryResult<Vec<String>> {
    // By index on last_seen_at: devices last seen before the cutoff, or never
    // seen (status set from a retained "online" alone) whose status is older.
    let quiet: Vec<(String, String, Option<NaiveDateTime>, NaiveDateTime)> = device_health::table
        .filter(device_health::status.eq("online"))
        .filter(
            device_health::last_seen_at.lt(cutoff).or(device_health::last_seen_at
                .is_null()
                .and(device_health::status_changed_at.lt(cutoff))),
        )
        .select((
            device_health::user_id,
            device_health::device_id,
            device_health::last_seen_at,
            device_health::status_changed_at,
        ))
        .load(conn)?;
    let mut users = Vec::with_capacity(quiet.len());
    for (user_id, device_id, last_seen, changed) in quiet {
        let since = last_seen.unwrap_or(changed);
        diesel::update(row(&user_id, &device_id))
            .set((
                device_health::status.eq("offline"),
                device_health::status_changed_at.eq(since),
            ))
            .execute(conn)?;
        insert_event(
            conn,
            &user_id,
            &device_id,
            DISCONNECT,
            Some("stopped responding"),
            now,
        )?;
        users.push(user_id);
    }
    Ok(users)
}

/// Devices to ping: not heard from since `cutoff`, or never. Only devices that
/// still exist, and only ones that have ever shown up (a device that never
/// sent anything, not even a retained status, has nothing listening).
pub fn quiet_devices(
    conn: &mut SqliteConnection,
    cutoff: NaiveDateTime,
) -> QueryResult<Vec<(String, String)>> {
    use crate::schema::managed_devices;
    device_health::table
        .inner_join(
            managed_devices::table.on(managed_devices::id
                .eq(device_health::device_id)
                .and(managed_devices::user_id.eq(device_health::user_id))),
        )
        .filter(
            device_health::last_seen_at
                .is_null()
                .or(device_health::last_seen_at.le(cutoff)),
        )
        .select((device_health::user_id, device_health::device_id))
        .load(conn)
}

/// Per device: connections since `since`, and when the oldest of them was.
pub fn connect_counts(
    conn: &mut SqliteConnection,
    user_id: &str,
    since: NaiveDateTime,
) -> QueryResult<HashMap<String, (i64, NaiveDateTime)>> {
    let rows: Vec<(String, i64, Option<NaiveDateTime>)> = device_events::table
        .filter(
            device_events::user_id
                .eq(user_id)
                .and(device_events::kind.eq(CONNECT))
                .and(device_events::created_at.ge(since)),
        )
        .group_by(device_events::device_id)
        .select((
            device_events::device_id,
            diesel::dsl::count_star(),
            diesel::dsl::min(device_events::created_at),
        ))
        .load(conn)?;
    Ok(rows
        .into_iter()
        .filter_map(|(d, n, oldest)| Some((d, (n, oldest?))))
        .collect())
}

/// Per device: reset reasons of the reboots since `since`, oldest first, and
/// when the oldest of them was.
pub fn reboot_reasons(
    conn: &mut SqliteConnection,
    user_id: &str,
    since: NaiveDateTime,
) -> QueryResult<HashMap<String, (Vec<String>, NaiveDateTime)>> {
    let rows: Vec<(String, Option<String>, NaiveDateTime)> = device_events::table
        .filter(
            device_events::user_id
                .eq(user_id)
                .and(device_events::kind.eq(REBOOT))
                .and(device_events::created_at.ge(since)),
        )
        .order((device_events::created_at.asc(), device_events::id.asc()))
        .select((
            device_events::device_id,
            device_events::detail,
            device_events::created_at,
        ))
        .load(conn)?;
    let mut out: HashMap<String, (Vec<String>, NaiveDateTime)> = HashMap::new();
    for (device, reason, at) in rows {
        out.entry(device)
            .or_insert_with(|| (Vec::new(), at))
            .0
            .push(reason.unwrap_or_else(|| "unknown".into()));
    }
    Ok(out)
}

// ── Issues ────────────────────────────────────────────────────────────────────

/// Makes the user's open issues match `findings`: new ones are opened, existing
/// ones refreshed (keeping when they were first seen), and ones no longer found
/// resolved. Returns (issue id, first seen, dismissed) for each finding, in
/// order.
pub fn sync_issues(
    conn: &mut SqliteConnection,
    user_id: &str,
    findings: &[Finding],
    now: NaiveDateTime,
) -> QueryResult<Vec<(String, NaiveDateTime, bool)>> {
    conn.immediate_transaction(|conn| {
        let open: Vec<HealthIssue> = health_issues::table
            .filter(
                health_issues::user_id
                    .eq(user_id)
                    .and(health_issues::resolved_at.is_null()),
            )
            .load(conn)?;
        let mut matched = vec![false; open.len()];
        let mut out = Vec::with_capacity(findings.len());
        for f in findings {
            let existing = open
                .iter()
                .position(|i| i.subject_id == f.subject_id && i.code == f.code);
            match existing {
                Some(idx) => {
                    matched[idx] = true;
                    let i = &open[idx];
                    diesel::update(health_issues::table.find(&i.id))
                        .set((
                            health_issues::severity.eq(f.severity.as_str()),
                            health_issues::title.eq(&f.title),
                            health_issues::detail.eq(&f.detail),
                            health_issues::last_seen_at.eq(now),
                        ))
                        .execute(conn)?;
                    out.push((i.id.clone(), i.first_seen_at, i.dismissed_at.is_some()));
                }
                None => {
                    let id = Uuid::new_v4().to_string();
                    diesel::insert_into(health_issues::table)
                        .values(NewHealthIssue {
                            id: id.clone(),
                            user_id,
                            subject_kind: f.subject_kind.as_str(),
                            subject_id: &f.subject_id,
                            code: f.code,
                            severity: f.severity.as_str(),
                            title: &f.title,
                            detail: &f.detail,
                            first_seen_at: now,
                            last_seen_at: now,
                        })
                        .execute(conn)?;
                    out.push((id, now, false));
                }
            }
        }
        let resolved: Vec<&str> = open
            .iter()
            .zip(&matched)
            .filter(|(_, m)| !**m)
            .map(|(i, _)| i.id.as_str())
            .collect();
        if !resolved.is_empty() {
            diesel::update(health_issues::table.filter(health_issues::id.eq_any(resolved)))
                .set(health_issues::resolved_at.eq(now))
                .execute(conn)?;
        }
        Ok(out)
    })
}

/// Open, undismissed issues per severity, from the last evaluation.
pub fn summary(conn: &mut SqliteConnection, user_id: &str) -> QueryResult<HealthSummary> {
    let rows: Vec<(String, i64)> = health_issues::table
        .filter(
            health_issues::user_id
                .eq(user_id)
                .and(health_issues::resolved_at.is_null())
                .and(health_issues::dismissed_at.is_null()),
        )
        .group_by(health_issues::severity)
        .select((health_issues::severity, diesel::dsl::count_star()))
        .load(conn)?;
    let mut s = HealthSummary::default();
    for (sev, n) in rows {
        match sev.as_str() {
            "critical" => s.critical = n,
            "warning" => s.warning = n,
            _ => s.info += n,
        }
    }
    Ok(s)
}

/// Hides one of `user_id`'s open issues until it resolves. False when there is
/// no such open issue (unknown, someone else's, or already resolved).
pub fn dismiss_issue(
    conn: &mut SqliteConnection,
    user_id: &str,
    issue_id: &str,
    now: NaiveDateTime,
) -> QueryResult<bool> {
    let n = diesel::update(
        health_issues::table.filter(
            health_issues::id
                .eq(issue_id)
                .and(health_issues::user_id.eq(user_id))
                .and(health_issues::resolved_at.is_null()),
        ),
    )
    .set(health_issues::dismissed_at.eq(now))
    .execute(conn)?;
    Ok(n > 0)
}

// ── Retention ─────────────────────────────────────────────────────────────────

/// Drops events past the retention window or beyond the per-device cap, and
/// resolved issues past theirs. Returns the number of rows removed.
pub fn prune(conn: &mut SqliteConnection, now: NaiveDateTime) -> QueryResult<usize> {
    let mut removed = diesel::delete(
        device_events::table.filter(device_events::created_at.lt(now - EVENT_RETENTION)),
    )
    .execute(conn)?;
    removed += diesel::sql_query(
        "DELETE FROM device_events WHERE id IN (
           SELECT id FROM (
             SELECT id, ROW_NUMBER() OVER (
               PARTITION BY user_id, device_id ORDER BY created_at DESC, id DESC
             ) AS rn
             FROM device_events
           ) WHERE rn > ?
         )",
    )
    .bind::<diesel::sql_types::BigInt, _>(EVENTS_PER_DEVICE)
    .execute(conn)?;
    removed += diesel::delete(
        health_issues::table.filter(health_issues::resolved_at.lt(now - RESOLVED_RETENTION)),
    )
    .execute(conn)?;
    removed += crate::devices::logs::prune(conn, now)?;
    Ok(removed)
}

/// Forgets a deleted device. Its open issues go too, rather than lingering
/// until the next evaluation resolves them.
pub fn delete_device(
    conn: &mut SqliteConnection,
    user_id: &str,
    device_id: &str,
) -> QueryResult<()> {
    crate::devices::logs::forget(conn, user_id, device_id)?;
    diesel::delete(row(user_id, device_id)).execute(conn)?;
    diesel::delete(
        device_events::table.filter(
            device_events::user_id
                .eq(user_id)
                .and(device_events::device_id.eq(device_id)),
        ),
    )
    .execute(conn)?;
    diesel::delete(
        health_issues::table.filter(
            health_issues::user_id
                .eq(user_id)
                .and(health_issues::subject_id.eq(device_id)),
        ),
    )
    .execute(conn)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use diesel_migrations::MigrationHarness;

    use crate::health::rules::{Severity, SubjectKind};

    fn conn() -> SqliteConnection {
        let mut c = SqliteConnection::establish(":memory:").unwrap();
        c.run_pending_migrations(crate::db::MIGRATIONS).unwrap();
        c
    }

    fn t(mins: i64) -> NaiveDateTime {
        chrono::DateTime::from_timestamp(1_800_000_000, 0)
            .unwrap()
            .naive_utc()
            + Duration::minutes(mins)
    }

    fn msg(suffix: &str, payload: &str, retained: bool) -> Incoming {
        let mut m =
            Incoming::parse(&format!("home/u1/devices/d1/{suffix}"), payload.as_bytes()).unwrap();
        m.retained = retained;
        m
    }

    fn events(c: &mut SqliteConnection, kind: &str) -> i64 {
        device_events::table
            .filter(device_events::kind.eq(kind))
            .count()
            .get_result(c)
            .unwrap()
    }

    fn finding(subject: &str, code: &'static str, severity: Severity) -> Finding {
        Finding {
            subject_kind: SubjectKind::Device,
            subject_id: subject.into(),
            subject_name: subject.into(),
            code,
            severity,
            title: format!("{subject} {code}"),
            detail: String::new(),
            suggestion: "",
            action: None,
            action_target: None,
        }
    }

    #[test]
    fn live_connects_are_counted_but_retained_status_is_not() {
        let mut c = conn();
        // Backend (re)subscribes and is handed the retained "online".
        assert!(observe(&mut c, &msg("status", "online", true), t(0)).unwrap());
        assert_eq!(get(&mut c, "u1", "d1").unwrap().unwrap().status, "online");
        assert_eq!(events(&mut c, CONNECT), 0);

        observe(&mut c, &msg("status", "offline", false), t(1)).unwrap();
        observe(&mut c, &msg("status", "online", false), t(2)).unwrap();
        observe(&mut c, &msg("status", "online", false), t(3)).unwrap();
        assert_eq!(events(&mut c, CONNECT), 2);
        assert_eq!(events(&mut c, DISCONNECT), 1);
        assert_eq!(
            connect_counts(&mut c, "u1", t(0)).unwrap().get("d1"),
            Some(&(2, t(2))),
            "count and the oldest one"
        );

        // A retained "offline" doesn't override what was observed live.
        observe(&mut c, &msg("status", "offline", true), t(4)).unwrap();
        assert_eq!(get(&mut c, "u1", "d1").unwrap().unwrap().status, "online");
    }

    #[test]
    fn heartbeats_record_vitals_smooth_rssi_and_detect_reboots() {
        let mut c = conn();
        let hb = |up: i64, rssi: i32, reset: &str| {
            format!(
                r#"{{"rssi":{rssi},"uptime":{up},"heap":120000,"min_heap":90000,"reset":"{reset}"}}"#
            )
        };
        observe(
            &mut c,
            &msg("health", &hb(4000, -60, "power-on"), false),
            t(0),
        )
        .unwrap();
        observe(
            &mut c,
            &msg("health", &hb(4060, -80, "power-on"), false),
            t(1),
        )
        .unwrap();
        let h = get(&mut c, "u1", "d1").unwrap().unwrap();
        assert_eq!(h.rssi, Some(-65), "(-60*3 + -80) / 4");
        assert_eq!(h.uptime_s, Some(4060));
        assert_eq!(h.min_free_heap, Some(90000));
        assert!(h.heartbeat_at.is_some());
        assert_eq!(events(&mut c, REBOOT), 0, "uptime kept growing");

        observe(&mut c, &msg("health", &hb(12, -61, "crash"), false), t(2)).unwrap();
        assert_eq!(
            reboot_reasons(&mut c, "u1", t(0)).unwrap()["d1"],
            (vec!["crash".to_string()], t(2))
        );
    }

    #[test]
    fn the_connect_log_line_of_older_firmware_is_parsed() {
        let line = "fw 1.2.0 | ESP32-C3 | up 1h02m03s | heap 180 KB free (min 170 KB) | WiFi -71 dBm ch 6 | IP 10.0.0.5 | last reset: task watchdog";
        let v = parse_system_info(line).unwrap();
        assert_eq!(
            v,
            Vitals {
                rssi: Some(-71),
                uptime_s: Some(3723),
                free_heap: Some(180 * 1024),
                min_free_heap: Some(170 * 1024),
                reset_reason: Some("task watchdog".into()),
            }
        );
        assert!(parse_system_info("[AuxAC:ac] cloud ok").is_none());

        let mut c = conn();
        // The log is still handled as a log afterwards.
        assert!(!observe(&mut c, &msg("log", line, false), t(0)).unwrap());
        let h = get(&mut c, "u1", "d1").unwrap().unwrap();
        assert_eq!(h.rssi, Some(-71));
        assert!(h.heartbeat_at.is_none(), "a log line is not the heartbeat");
    }

    #[test]
    fn only_the_devices_own_messages_count_as_signs_of_life() {
        assert!(is_from_device("pong", "1"));
        assert!(is_from_device("temp", "21.5"));
        assert!(is_from_device("ac/temp", "22"));
        assert!(is_from_device("status", "online"));
        assert!(
            !is_from_device("status", "offline"),
            "the broker sends the last will"
        );
        assert!(!is_from_device("lamp_cmd", "1"));
        assert!(!is_from_device("ac/ac_cmd", "{}"));
        assert!(!is_from_device("ping", "1"));
        assert!(!is_from_device("restart", "1"));
        assert!(!is_from_device("ota/cmd", "{}"));
    }

    #[test]
    fn quiet_devices_are_marked_offline_from_their_last_sign_of_life() {
        let mut c = conn();
        touch_seen(&mut c, "u1", "d1", t(0)).unwrap();
        touch_seen(&mut c, "u1", "d2", t(9)).unwrap();
        assert_eq!(mark_quiet_offline(&mut c, t(5), t(10)).unwrap(), vec!["u1"]);
        let h = get(&mut c, "u1", "d1").unwrap().unwrap();
        assert_eq!((h.status.as_str(), h.status_changed_at), ("offline", t(0)));
        assert_eq!(events(&mut c, DISCONNECT), 1);
        // Already offline: not marked (or counted) again.
        assert!(mark_quiet_offline(&mut c, t(5), t(11)).unwrap().is_empty());

        touch_seen(&mut c, "u1", "d1", t(12)).unwrap();
        let h = get(&mut c, "u1", "d1").unwrap().unwrap();
        assert_eq!((h.status.as_str(), h.status_changed_at), ("online", t(12)));
    }

    #[test]
    fn only_observations_that_can_change_a_finding_stage_the_home() {
        use super::super::schedule::take_staged;
        let mut c = conn();
        let hb = |up: i64, rssi: i32| format!(r#"{{"rssi":{rssi},"uptime":{up},"heap":100000,"min_heap":90000}}"#);

        observe(&mut c, &msg("status", "online", false), t(0)).unwrap();
        assert!(take_staged().contains("u1"), "a connection");
        touch_seen(&mut c, "u1", "d1", t(1)).unwrap();
        assert!(take_staged().is_empty(), "already online");

        observe(&mut c, &msg("health", &hb(4000, -60), false), t(1)).unwrap();
        assert!(take_staged().contains("u1"), "first heartbeat: Restart becomes available");
        observe(&mut c, &msg("health", &hb(4060, -62), false), t(2)).unwrap();
        assert!(take_staged().is_empty(), "same signal bucket, no reboot");
        for i in 0..6 {
            observe(&mut c, &msg("health", &hb(4100 + i, -90), false), t(3)).unwrap();
        }
        assert!(take_staged().contains("u1"), "the smoothed signal went weak");
        observe(&mut c, &msg("health", &hb(5, -90), false), t(4)).unwrap();
        assert!(take_staged().contains("u1"), "a reboot");

        mark_quiet_offline(&mut c, t(10), t(20)).unwrap();
        take_staged();
        touch_seen(&mut c, "u1", "d1", t(21)).unwrap();
        assert!(take_staged().contains("u1"), "back from offline");
    }

    #[test]
    fn issues_keep_their_first_seen_time_and_resolve_when_gone() {
        let mut c = conn();
        let a = finding("d1", "offline", Severity::Warning);
        let b = finding("d2", "weak_signal", Severity::Warning);
        let first = sync_issues(&mut c, "u1", &[a.clone(), b.clone()], t(0)).unwrap();
        assert_eq!(
            summary(&mut c, "u1").unwrap(),
            HealthSummary {
                critical: 0,
                warning: 2,
                info: 0
            }
        );

        let mut worse = a.clone();
        worse.severity = Severity::Critical;
        let second = sync_issues(&mut c, "u1", &[worse], t(5)).unwrap();
        assert_eq!(
            second[0],
            (first[0].0.clone(), t(0), false),
            "same issue, still first seen at t0"
        );
        assert_eq!(
            summary(&mut c, "u1").unwrap(),
            HealthSummary {
                critical: 1,
                warning: 0,
                info: 0
            }
        );

        let resolved: i64 = health_issues::table
            .filter(health_issues::resolved_at.is_not_null())
            .count()
            .get_result(&mut c)
            .unwrap();
        assert_eq!(resolved, 1);

        // Coming back after being resolved opens a new issue.
        let third = sync_issues(&mut c, "u1", &[a, b], t(6)).unwrap();
        assert_ne!(third[1].0, first[1].0);
        assert_eq!(third[1].1, t(6));
    }

    #[test]
    fn retention_drops_old_events_caps_each_device_and_purges_old_resolved_issues() {
        let mut c = conn();
        let now = t(0);
        insert_event(
            &mut c,
            "u1",
            "d1",
            CONNECT,
            None,
            now - EVENT_RETENTION - Duration::minutes(1),
        )
        .unwrap();
        insert_event(&mut c, "u1", "d1", CONNECT, None, now - Duration::days(1)).unwrap();
        for i in 0..(EVENTS_PER_DEVICE + 5) {
            insert_event(
                &mut c,
                "u1",
                "d2",
                CONNECT,
                None,
                now - Duration::seconds(i),
            )
            .unwrap();
        }
        sync_issues(
            &mut c,
            "u1",
            &[finding("d1", "offline", Severity::Warning)],
            now - RESOLVED_RETENTION - Duration::days(2),
        )
        .unwrap();
        sync_issues(
            &mut c,
            "u1",
            &[],
            now - RESOLVED_RETENTION - Duration::days(1),
        )
        .unwrap();
        sync_issues(
            &mut c,
            "u1",
            &[finding("d1", "flapping", Severity::Warning)],
            now - Duration::days(2),
        )
        .unwrap();
        sync_issues(&mut c, "u1", &[], now - Duration::days(1)).unwrap();

        assert_eq!(prune(&mut c, now).unwrap(), 1 + 5 + 1);
        let per = |c: &mut SqliteConnection, d: &str| -> i64 {
            device_events::table
                .filter(device_events::device_id.eq(d))
                .count()
                .get_result(c)
                .unwrap()
        };
        assert_eq!(per(&mut c, "d1"), 1);
        assert_eq!(per(&mut c, "d2"), EVENTS_PER_DEVICE);
        let newest_kept: NaiveDateTime = device_events::table
            .filter(device_events::device_id.eq("d2"))
            .select(diesel::dsl::max(device_events::created_at))
            .first::<Option<NaiveDateTime>>(&mut c)
            .unwrap()
            .unwrap();
        assert_eq!(newest_kept, now, "the cap keeps the newest events");
        let issues: Vec<String> = health_issues::table
            .select(health_issues::code)
            .load(&mut c)
            .unwrap();
        assert_eq!(issues, vec!["flapping".to_string()]);
    }

    #[test]
    fn deleting_a_device_forgets_its_health() {
        let mut c = conn();
        observe(&mut c, &msg("status", "online", false), t(0)).unwrap();
        sync_issues(
            &mut c,
            "u1",
            &[finding("d1", "offline", Severity::Warning)],
            t(0),
        )
        .unwrap();
        delete_device(&mut c, "u1", "d1").unwrap();
        assert!(get(&mut c, "u1", "d1").unwrap().is_none());
        assert_eq!(events(&mut c, CONNECT), 0);
        assert_eq!(summary(&mut c, "u1").unwrap(), HealthSummary::default());
    }
}
