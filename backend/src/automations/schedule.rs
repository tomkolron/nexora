//! Time logic for automations: when a timer fires next, and whether an
//! "only if" condition holds right now. Pure functions over explicit instants
//! and timezones so every edge (DST, midnight-wrapping windows) is testable.

use chrono::{DateTime, Datelike, Duration, LocalResult, NaiveDateTime, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;

use super::models::{Condition, PresenceCondition, TimeWindow, Trigger};

/// A due timer found later than this is skipped instead of run: after a long
/// backend outage, "turn the porch light on at 18:00" should not happen at
/// 23:40. One-shot timers are dropped, recurring ones move to their next slot.
pub const MISFIRE_GRACE: Duration = Duration::minutes(10);

/// …except a one-shot's "turn off" actions, which still run up to this late:
/// a "turn off in 30 min" lost to an outage would otherwise leave the light on
/// all night, and switching something off late is the safe direction.
pub const MISSED_OFF_CATCHUP: Duration = Duration::hours(12);

/// The furthest ahead a one-shot timer may be set.
pub const MAX_ONCE_AHEAD: Duration = Duration::days(366);

/// "HH:MM" (24-hour) → time of day.
pub fn parse_hhmm(s: &str) -> Option<NaiveTime> {
    let (h, m) = s.trim().split_once(':')?;
    if h.is_empty() || h.len() > 2 || m.len() != 2 {
        return None;
    }
    NaiveTime::from_hms_opt(h.parse().ok()?, m.parse().ok()?, 0)
}

/// IANA zone name → zone. Unknown names fall back to UTC so a bad setting
/// shifts times rather than stopping every timer.
pub fn parse_tz(name: &str) -> Tz {
    name.parse().unwrap_or(Tz::UTC)
}

/// The UTC instant a local wall-clock time maps to. In a DST gap (02:30 on the
/// spring-forward night does not exist) the time slides forward by the gap,
/// so the timer still fires that night. In an overlap (01:30 happens twice in
/// autumn) the first occurrence wins — always the same one, so it fires once.
pub fn resolve_local(tz: &Tz, local: NaiveDateTime) -> Option<DateTime<Utc>> {
    match tz.from_local_datetime(&local) {
        LocalResult::Single(t) => Some(t.with_timezone(&Utc)),
        LocalResult::Ambiguous(first, _) => Some(first.with_timezone(&Utc)),
        LocalResult::None => {
            // Gaps are at most a few hours (usually one); step until we're out.
            (1..=4).find_map(
                |h| match tz.from_local_datetime(&(local + Duration::hours(h))) {
                    LocalResult::Single(t) => Some(t.with_timezone(&Utc)),
                    LocalResult::Ambiguous(first, _) => Some(first.with_timezone(&Utc)),
                    LocalResult::None => None,
                },
            )
        }
    }
}

/// The first `time` on one of `days` (0 = Monday) strictly after `after`.
pub fn next_weekly(
    after: DateTime<Utc>,
    tz: &Tz,
    time: NaiveTime,
    days: &[u8],
) -> Option<DateTime<Utc>> {
    if !days.iter().any(|d| *d <= 6) {
        return None;
    }
    let start = after.with_timezone(tz).date_naive();
    // 8 days covers "today, but the time already passed" for a single weekday.
    (0..=8).find_map(|offset| {
        let date = start + Duration::days(offset);
        if !days.contains(&(date.weekday().num_days_from_monday() as u8)) {
            return None;
        }
        resolve_local(tz, date.and_time(time)).filter(|t| *t > after)
    })
}

/// When a time-based trigger should next run, strictly after `after`. None for
/// presence triggers and for one-shots whose moment has passed.
pub fn next_fire(trigger: &Trigger, after: DateTime<Utc>, tz: &Tz) -> Option<DateTime<Utc>> {
    match trigger {
        Trigger::Once { at } => (*at > after).then_some(*at),
        Trigger::Weekly { time, days } => next_weekly(after, tz, parse_hhmm(time)?, days),
        Trigger::Arrive { .. } | Trigger::Leave { .. } => None,
    }
}

/// Whether `t` falls in the half-open window `[from, to)`, wrapping midnight
/// when `to < from`. `from == to` means all day.
pub fn in_window(t: NaiveTime, from: NaiveTime, to: NaiveTime) -> bool {
    if from == to {
        true
    } else if from < to {
        from <= t && t < to
    } else {
        t >= from || t < to
    }
}

fn window_holds(w: &TimeWindow, local: NaiveTime) -> bool {
    match (parse_hhmm(&w.from), parse_hhmm(&w.to)) {
        (Some(from), Some(to)) => in_window(local, from, to),
        // Validation rejects malformed windows; a stored one that slipped
        // through must not silently turn into "any time".
        _ => false,
    }
}

/// Whether every set part of `cond` holds at `now`. `someone_home` is the
/// household state *after* any presence change that triggered this check.
pub fn condition_holds(cond: &Condition, now: DateTime<Utc>, tz: &Tz, someone_home: bool) -> bool {
    let local = now.with_timezone(tz);
    if let Some(w) = &cond.window {
        if !window_holds(w, local.time()) {
            return false;
        }
    }
    if let Some(days) = &cond.days {
        // A window that wraps midnight belongs to the day it started on:
        // "Fridays 22:00–02:00" includes 01:00 on Saturday morning.
        let mut day = local.date_naive();
        if let Some(w) = &cond.window {
            if let (Some(from), Some(to)) = (parse_hhmm(&w.from), parse_hhmm(&w.to)) {
                if from > to && local.time() < to {
                    day = day.pred_opt().unwrap_or(day);
                }
            }
        }
        if !days.contains(&(day.weekday().num_days_from_monday() as u8)) {
            return false;
        }
    }
    match cond.presence {
        Some(PresenceCondition::SomeoneHome) if !someone_home => false,
        Some(PresenceCondition::NobodyHome) if someone_home => false,
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }
    fn hm(s: &str) -> NaiveTime {
        parse_hhmm(s).unwrap()
    }
    const ALL: [u8; 7] = [0, 1, 2, 3, 4, 5, 6];

    #[test]
    fn parses_clock_times() {
        assert_eq!(parse_hhmm("07:05"), NaiveTime::from_hms_opt(7, 5, 0));
        assert_eq!(parse_hhmm("7:05"), NaiveTime::from_hms_opt(7, 5, 0));
        assert_eq!(parse_hhmm("23:59"), NaiveTime::from_hms_opt(23, 59, 0));
        for bad in ["24:00", "12:60", "12", "12:5", "ab:cd", "", "123:00"] {
            assert_eq!(parse_hhmm(bad), None, "{bad}");
        }
    }

    #[test]
    fn weekly_fires_later_today_or_on_the_next_selected_day() {
        let tz = Tz::UTC;
        // Monday 2026-10-19 10:00 UTC.
        let now = utc("2026-10-19T10:00:00Z");
        assert_eq!(
            next_weekly(now, &tz, hm("18:00"), &ALL),
            Some(utc("2026-10-19T18:00:00Z"))
        );
        // Already past today → tomorrow.
        assert_eq!(
            next_weekly(now, &tz, hm("09:00"), &ALL),
            Some(utc("2026-10-20T09:00:00Z"))
        );
        // Monday only, already past → next Monday.
        assert_eq!(
            next_weekly(now, &tz, hm("09:00"), &[0]),
            Some(utc("2026-10-26T09:00:00Z"))
        );
        // Weekends only.
        assert_eq!(
            next_weekly(now, &tz, hm("09:00"), &[5, 6]),
            Some(utc("2026-10-24T09:00:00Z"))
        );
        assert_eq!(next_weekly(now, &tz, hm("09:00"), &[]), None);
    }

    #[test]
    fn weekly_is_strictly_after_so_a_fire_does_not_repeat() {
        let tz = Tz::UTC;
        let fired = utc("2026-10-19T18:00:00Z");
        assert_eq!(
            next_weekly(fired, &tz, hm("18:00"), &ALL),
            Some(utc("2026-10-20T18:00:00Z"))
        );
    }

    #[test]
    fn weekly_respects_the_users_timezone() {
        let tz: Tz = "America/New_York".parse().unwrap();
        // 23:00 UTC Monday is 19:00 Monday in New York (EDT, UTC-4).
        let now = utc("2026-10-19T23:00:00Z");
        // 18:00 local already passed → Tuesday 18:00 EDT = 22:00 UTC.
        assert_eq!(
            next_weekly(now, &tz, hm("18:00"), &ALL),
            Some(utc("2026-10-20T22:00:00Z"))
        );
        // Day selection is by the local date: Tuesday only, from Monday evening local.
        assert_eq!(
            next_weekly(now, &tz, hm("07:00"), &[1]),
            Some(utc("2026-10-20T11:00:00Z"))
        );
    }

    #[test]
    fn dst_gap_slides_forward_and_overlap_fires_once() {
        let tz: Tz = "Europe/London".parse().unwrap();
        // 2026-03-29: 01:00 GMT → 02:00 BST, so 01:30 does not exist.
        let before = utc("2026-03-28T12:00:00Z");
        let next = next_weekly(before, &tz, hm("01:30"), &[6]).unwrap();
        assert_eq!(next, utc("2026-03-29T01:30:00Z")); // 02:30 BST
        // 2026-10-25: 02:00 BST → 01:00 GMT, so 01:30 happens twice.
        let before = utc("2026-10-24T12:00:00Z");
        let first = next_weekly(before, &tz, hm("01:30"), &ALL).unwrap();
        assert_eq!(first, utc("2026-10-25T00:30:00Z")); // 01:30 BST
        // After firing, the second 01:30 (GMT) is not another run that night.
        let again = next_weekly(first, &tz, hm("01:30"), &ALL).unwrap();
        assert_eq!(again, utc("2026-10-26T01:30:00Z"));
    }

    #[test]
    fn once_is_due_only_in_the_future() {
        let at = utc("2026-10-19T12:30:00Z");
        let t = Trigger::Once { at };
        assert_eq!(
            next_fire(&t, utc("2026-10-19T12:00:00Z"), &Tz::UTC),
            Some(at)
        );
        assert_eq!(next_fire(&t, at, &Tz::UTC), None);
    }

    #[test]
    fn windows_are_half_open_and_wrap_midnight() {
        // Plain window.
        assert!(in_window(hm("18:00"), hm("18:00"), hm("23:00")));
        assert!(in_window(hm("22:59"), hm("18:00"), hm("23:00")));
        assert!(!in_window(hm("23:00"), hm("18:00"), hm("23:00")));
        assert!(!in_window(hm("17:59"), hm("18:00"), hm("23:00")));
        // Wrapping window: 22:00–06:00.
        assert!(in_window(hm("22:00"), hm("22:00"), hm("06:00")));
        assert!(in_window(hm("23:59"), hm("22:00"), hm("06:00")));
        assert!(in_window(hm("00:00"), hm("22:00"), hm("06:00")));
        assert!(in_window(hm("05:59"), hm("22:00"), hm("06:00")));
        assert!(!in_window(hm("06:00"), hm("22:00"), hm("06:00")));
        assert!(!in_window(hm("12:00"), hm("22:00"), hm("06:00")));
        // "After 18:00" as the UI writes it: 18:00 until midnight.
        assert!(in_window(hm("23:59"), hm("18:00"), hm("00:00")));
        assert!(!in_window(hm("00:00"), hm("18:00"), hm("00:00")));
        assert!(!in_window(hm("12:00"), hm("18:00"), hm("00:00")));
        // Equal ends = all day.
        assert!(in_window(hm("03:00"), hm("00:00"), hm("00:00")));
    }

    #[test]
    fn condition_window_uses_local_time() {
        let tz: Tz = "Asia/Jerusalem".parse().unwrap(); // UTC+3 in October 2026 (IDT)
        let cond = Condition {
            window: Some(TimeWindow {
                from: "18:00".into(),
                to: "00:00".into(),
            }),
            ..Default::default()
        };
        // 15:30 UTC = 18:30 local → inside.
        assert!(condition_holds(
            &cond,
            utc("2026-10-19T15:30:00Z"),
            &tz,
            true
        ));
        // 14:30 UTC = 17:30 local → outside, even though it's after 18:00 nowhere.
        assert!(!condition_holds(
            &cond,
            utc("2026-10-19T14:30:00Z"),
            &tz,
            true
        ));
    }

    #[test]
    fn condition_days_follow_the_window_across_midnight() {
        let tz = Tz::UTC;
        let cond = Condition {
            window: Some(TimeWindow {
                from: "22:00".into(),
                to: "02:00".into(),
            }),
            days: Some(vec![4]), // Friday
            ..Default::default()
        };
        // Friday 23:00 → yes.
        assert!(condition_holds(
            &cond,
            utc("2026-10-23T23:00:00Z"),
            &tz,
            true
        ));
        // Saturday 01:00 is still Friday night → yes.
        assert!(condition_holds(
            &cond,
            utc("2026-10-24T01:00:00Z"),
            &tz,
            true
        ));
        // Saturday 23:00 → no.
        assert!(!condition_holds(
            &cond,
            utc("2026-10-24T23:00:00Z"),
            &tz,
            true
        ));
        // Friday 01:00 is Thursday night → no.
        assert!(!condition_holds(
            &cond,
            utc("2026-10-23T01:00:00Z"),
            &tz,
            true
        ));
    }

    #[test]
    fn condition_presence() {
        let now = utc("2026-10-19T12:00:00Z");
        let someone = Condition {
            presence: Some(PresenceCondition::SomeoneHome),
            ..Default::default()
        };
        let nobody = Condition {
            presence: Some(PresenceCondition::NobodyHome),
            ..Default::default()
        };
        assert!(condition_holds(&someone, now, &Tz::UTC, true));
        assert!(!condition_holds(&someone, now, &Tz::UTC, false));
        assert!(condition_holds(&nobody, now, &Tz::UTC, false));
        assert!(!condition_holds(&nobody, now, &Tz::UTC, true));
        assert!(condition_holds(&Condition::default(), now, &Tz::UTC, false));
    }

    #[test]
    fn malformed_window_never_holds() {
        let cond = Condition {
            window: Some(TimeWindow {
                from: "nope".into(),
                to: "06:00".into(),
            }),
            ..Default::default()
        };
        assert!(!condition_holds(
            &cond,
            utc("2026-10-19T12:00:00Z"),
            &Tz::UTC,
            true
        ));
    }

    #[test]
    fn unknown_timezone_falls_back_to_utc() {
        assert_eq!(parse_tz("Not/AZone"), Tz::UTC);
        assert_eq!(parse_tz("Europe/Paris"), Tz::Europe__Paris);
    }
}
