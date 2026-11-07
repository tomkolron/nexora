//! Which homes the monitor re-evaluates on a pass.
//!
//! A home is evaluated when something health-relevant changed in it, or when
//! one of its time-based rules is due (see `rules::device_deadline`). Nothing
//! else is read: an idle home costs nothing between its deadlines.
//!
//! Changes come from three places:
//! - ingest: `health::db` stages a home while it writes an observation that
//!   can change a finding (a status flip, a reboot, a vitals reading crossing
//!   a threshold), and `note_batch` publishes the staged homes once the batch
//!   has committed, so the monitor never evaluates before the write is
//!   visible. Messages handled elsewhere (OTA reports, AC cloud status, sensor
//!   readings while a sensor is reported silent) are recognised there too;
//! - the offline sweep (`db::mark_quiet_offline`);
//! - `mark_changed`, for anything outside ingest (integration status, a new
//!   device).

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex, MutexGuard};

use chrono::{Duration, NaiveDateTime};

use crate::devices::ingest::Incoming;

/// Longest a home goes without being re-evaluated: a safety net for changes no
/// hook reports (a firmware build finishing, a room edited).
pub const REFRESH_EVERY: Duration = Duration::hours(1);
/// How often a home with a stale integration device is re-checked: its
/// integration refreshing it is not reported.
pub const STALE_RECHECK: Duration = Duration::minutes(5);

#[derive(Default)]
struct Shared {
    changed: HashSet<String>,
    /// Homes with a silent sensor reported: any reading may resolve it.
    watch_readings: HashSet<String>,
}

static SHARED: LazyLock<Mutex<Shared>> = LazyLock::new(Default::default);

thread_local! {
    static STAGED: RefCell<HashSet<String>> = RefCell::new(HashSet::new());
}

fn shared() -> MutexGuard<'static, Shared> {
    SHARED.lock().unwrap_or_else(|e| e.into_inner())
}

/// Something outside ingest changed what `user_id`'s health depends on.
pub fn mark_changed(user_id: &str) {
    shared().changed.insert(user_id.to_string());
}

/// Called by `health::db` inside ingest's transaction; takes effect at the
/// next `note_batch` on the same thread.
pub(super) fn stage(user_id: &str) {
    STAGED.with(|s| s.borrow_mut().insert(user_id.to_string()));
}

/// Ingest's hook, after a batch was written: records which homes changed.
pub fn note_batch(batch: &[Incoming]) {
    let staged = STAGED.with(|s| std::mem::take(&mut *s.borrow_mut()));
    let mut sh = shared();
    for m in batch {
        if relevant(&sh, m) {
            sh.changed.insert(m.user_id.clone());
        }
    }
    sh.changed.extend(staged);
}

/// Whether a message the health module doesn't write itself can change a
/// finding. (`status`, `health` and `log` are staged by `health::db`, and
/// only when they change something.)
fn relevant(sh: &Shared, m: &Incoming) -> bool {
    match m.suffix.as_str() {
        // Firmware version / OTA progress (ota::db::record_report).
        "fw" | "ota/status" => true,
        // AC cloud link status: retained and only sent on change.
        s if s.ends_with("/cloud") => true,
        "status" | "health" | "log" => false,
        s => {
            !m.retained
                && super::db::is_from_device(s, &m.payload)
                && sh.watch_readings.contains(&m.user_id)
        }
    }
}

#[cfg(test)]
pub(super) fn take_staged() -> HashSet<String> {
    STAGED.with(|s| std::mem::take(&mut *s.borrow_mut()))
}

pub(super) fn take_changed() -> HashSet<String> {
    std::mem::take(&mut shared().changed)
}

/// After evaluating `user_id`: whether a sensor reading could resolve one of
/// its issues.
pub(super) fn watch_readings(user_id: &str, on: bool) {
    let mut sh = shared();
    if on {
        sh.watch_readings.insert(user_id.to_string());
    } else {
        sh.watch_readings.remove(user_id);
    }
}

/// When each known home is next due. Owned by the monitor thread.
#[derive(Default)]
pub struct Schedule {
    due: HashMap<String, NaiveDateTime>,
    /// False until the first pass, which evaluates every home to learn its
    /// deadlines (they are kept in memory only).
    pub(super) seeded: bool,
}

impl Schedule {
    pub(super) fn due(&self, now: NaiveDateTime) -> impl Iterator<Item = &String> {
        self.due.iter().filter(move |(_, t)| **t <= now).map(|(u, _)| u)
    }

    /// `deadline` is the earliest time-based change found by the evaluation;
    /// the home is due then, or after REFRESH_EVERY at the latest.
    pub(super) fn set(&mut self, user_id: &str, now: NaiveDateTime, deadline: Option<NaiveDateTime>) {
        let cap = now + REFRESH_EVERY;
        let at = deadline.map_or(cap, |d| d.min(cap));
        self.due.insert(user_id.to_string(), at);
    }

    #[cfg(test)]
    pub(super) fn next_due(&self, user_id: &str) -> Option<NaiveDateTime> {
        self.due.get(user_id).copied()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(user: &str, suffix: &str, payload: &str) -> Incoming {
        Incoming::parse(&format!("home/{user}/devices/d1/{suffix}"), payload.as_bytes()).unwrap()
    }

    // Users are unique to this test: the shared state is process-wide.
    #[test]
    fn readings_matter_only_while_a_sensor_is_reported_silent() {
        let reading = msg("sched-a", "temp", "21");
        assert!(!relevant(&shared(), &reading));
        watch_readings("sched-a", true);
        assert!(relevant(&shared(), &reading));
        assert!(!relevant(&shared(), &msg("sched-a", "temp_cmd", "1")), "sent to the device");
        watch_readings("sched-a", false);
        assert!(!relevant(&shared(), &reading));

        assert!(relevant(&shared(), &msg("sched-a", "ac/cloud", "ok")));
        assert!(relevant(&shared(), &msg("sched-a", "fw", "1.2.0")));
        assert!(!relevant(&shared(), &msg("sched-a", "health", "{}")), "staged by health::db");
    }

    #[test]
    fn a_batch_publishes_what_was_staged_while_writing_it() {
        stage("sched-b");
        assert!(!shared().changed.contains("sched-b"), "not before the commit");
        note_batch(&[msg("sched-c", "fw", "1.0.0"), msg("sched-d", "temp", "20")]);
        let sh = shared();
        assert!(sh.changed.contains("sched-b"));
        assert!(sh.changed.contains("sched-c"));
        assert!(!sh.changed.contains("sched-d"));
    }

    #[test]
    fn a_home_is_due_at_its_deadline_or_after_the_refresh_interval() {
        let now = chrono::DateTime::from_timestamp(1_800_000_000, 0).unwrap().naive_utc();
        let mut s = Schedule::default();
        s.set("a", now, Some(now + Duration::minutes(5)));
        s.set("b", now, None);
        s.set("c", now, Some(now + Duration::days(1)));
        assert_eq!(s.next_due("a"), Some(now + Duration::minutes(5)));
        assert_eq!(s.next_due("b"), Some(now + REFRESH_EVERY));
        assert_eq!(s.next_due("c"), Some(now + REFRESH_EVERY));
        assert_eq!(s.due(now + Duration::minutes(5)).collect::<Vec<_>>(), vec!["a"]);
    }
}
