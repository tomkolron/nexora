//! Time logic for automations: when a timer fires next, and whether an
//! "only if" condition holds right now. Pure functions over explicit instants
//! and timezones so every edge (DST, midnight-wrapping windows) is testable.

use chrono::{DateTime, Datelike, Duration, LocalResult, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Timelike, Utc};
use chrono_tz::Tz;

use super::models::{Condition, PresenceCondition, TimeWindow, Trigger};
use super::sun::{Geo, Sun, SunEvent, sun_event, sun_time};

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

/// Furthest a sun trigger or window edge may be shifted from the event.
pub const MAX_SUN_OFFSET_MIN: i32 = 180;

/// One end of an "only if" window: a clock time, or a sun event shifted by
/// some minutes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Edge {
    Clock(NaiveTime),
    Sun(SunEvent, i32),
}

/// "HH:MM", or "sunset" / "sunrise" / "dusk" / "dawn" with an optional
/// "+N" / "-N" minute offset (at most [`MAX_SUN_OFFSET_MIN`]).
pub fn parse_edge(s: &str) -> Option<Edge> {
    let s = s.trim();
    if let Some(t) = parse_hhmm(s) {
        return Some(Edge::Clock(t));
    }
    let split = s.find(['+', '-']).unwrap_or(s.len());
    let event = SunEvent::parse(&s[..split])?;
    let offset = match &s[split..] {
        "" => 0,
        o => o.parse::<i32>().ok()?,
    };
    (offset.abs() <= MAX_SUN_OFFSET_MIN).then_some(Edge::Sun(event, offset))
}

/// Minutes in a day; as a window edge, "not today".
const DAY_MIN: u32 = 24 * 60;

fn minute_of(t: NaiveTime) -> u32 {
    t.hour() * 60 + t.minute()
}

/// The local minute of the day an edge falls on, on local date `date`. None
/// for a sun edge without a location. A sun event that doesn't happen that
/// day is placed where it leaves the window making sense: with the sun up all
/// day (midnight sun) a morning event has "already happened" (0) and an
/// evening one "never comes" ([`DAY_MIN`]); with it down all day (polar
/// night) the other way round. So "sunset → sunrise" (after dark) holds all
/// day in the polar night and never under the midnight sun.
fn resolve_edge(edge: Edge, date: NaiveDate, tz: &Tz, geo: Option<Geo>) -> Option<u32> {
    match edge {
        Edge::Clock(t) => Some(minute_of(t)),
        Edge::Sun(event, offset) => Some(match sun_event(event, date, geo?, tz) {
            Sun::At(at) => minute_of((at + Duration::minutes(offset.into())).with_timezone(tz).time()),
            Sun::AlwaysAbove => if event.morning() { 0 } else { DAY_MIN },
            Sun::AlwaysBelow => if event.morning() { DAY_MIN } else { 0 },
        }),
    }
}

/// The first `event` (+ offset) on one of `days` strictly after `after`. Days
/// the event doesn't happen (polar night, midnight sun) are skipped; a year
/// ahead is searched so a rule set in the polar night still finds the spring.
pub fn next_sun(after: DateTime<Utc>, tz: &Tz, geo: Geo, event: SunEvent, offset_min: i32, days: &[u8]) -> Option<DateTime<Utc>> {
    let start = after.with_timezone(tz).date_naive() - Duration::days(1);
    (0..=370).find_map(|i| {
        let date = start + Duration::days(i);
        if !days.contains(&(date.weekday().num_days_from_monday() as u8)) {
            return None;
        }
        let at = sun_time(event, date, geo, tz)? + Duration::minutes(offset_min.into());
        (at > after).then_some(at)
    })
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
            (1..=4).find_map(|h| match tz.from_local_datetime(&(local + Duration::hours(h))) {
                LocalResult::Single(t) => Some(t.with_timezone(&Utc)),
                LocalResult::Ambiguous(first, _) => Some(first.with_timezone(&Utc)),
                LocalResult::None => None,
            })
        }
    }
}

/// The first `time` on one of `days` (0 = Monday) strictly after `after`.
pub fn next_weekly(after: DateTime<Utc>, tz: &Tz, time: NaiveTime, days: &[u8]) -> Option<DateTime<Utc>> {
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
/// presence triggers, for one-shots whose moment has passed and for sun
/// triggers while the home has no location.
pub fn next_fire(trigger: &Trigger, after: DateTime<Utc>, tz: &Tz, geo: Option<Geo>) -> Option<DateTime<Utc>> {
    match trigger {
        Trigger::Once { at } => (*at > after).then_some(*at),
        Trigger::Weekly { time, days } => next_weekly(after, tz, parse_hhmm(time)?, days),
        Trigger::Sun { event, offset_min, days } => next_sun(after, tz, geo?, *event, *offset_min, days),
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

/// The window's edges as local minutes of the day on `date`, and whether it
/// is "all day" (both edges the same). None when an edge can't be placed
/// (malformed, or a sun edge with no location): the window then doesn't
/// hold, rather than silently turning into "any time".
fn window_bounds(w: &TimeWindow, date: NaiveDate, tz: &Tz, geo: Option<Geo>) -> Option<(u32, u32, bool)> {
    let (from, to) = (parse_edge(&w.from)?, parse_edge(&w.to)?);
    Some((resolve_edge(from, date, tz, geo)?, resolve_edge(to, date, tz, geo)?, from == to))
}

/// [`in_window`] over minutes of the day, where a `from` of [`DAY_MIN`] (a
/// sun event that doesn't come today) never opens, and equal edges that
/// aren't the same edge (sunrise and 00:00 under the midnight sun) are empty.
fn in_minutes(t: u32, from: u32, to: u32, all_day: bool) -> bool {
    if all_day {
        true
    } else if from >= DAY_MIN {
        false
    } else if from < to {
        from <= t && t < to
    } else if from > to {
        t >= from || t < to
    } else {
        false
    }
}

/// Whether every set part of `cond` holds at `now`. `someone_home` is the
/// household state *after* any presence change that triggered this check.
/// Sun edges are placed on the current local date's sun times, so for a
/// window that wraps midnight one edge comes from the neighbouring day's
/// (a minute or so off).
pub fn condition_holds(cond: &Condition, now: DateTime<Utc>, tz: &Tz, geo: Option<Geo>, someone_home: bool) -> bool {
    let local = now.with_timezone(tz);
    let mut bounds = None;
    if let Some(w) = &cond.window {
        let Some((from, to, all_day)) = window_bounds(w, local.date_naive(), tz, geo) else {
            return false;
        };
        if !in_minutes(minute_of(local.time()), from, to, all_day) {
            return false;
        }
        bounds = Some((from, to));
    }
    if let Some(days) = &cond.days {
        // A window that wraps midnight belongs to the day it started on:
        // "Fridays 22:00–02:00" includes 01:00 on Saturday morning.
        let mut day = local.date_naive();
        if let Some((from, to)) = bounds {
            if from > to && from < DAY_MIN && minute_of(local.time()) < to {
                day = day.pred_opt().unwrap_or(day);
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
        assert_eq!(next_weekly(now, &tz, hm("18:00"), &ALL), Some(utc("2026-10-19T18:00:00Z")));
        // Already past today → tomorrow.
        assert_eq!(next_weekly(now, &tz, hm("09:00"), &ALL), Some(utc("2026-10-20T09:00:00Z")));
        // Monday only, already past → next Monday.
        assert_eq!(next_weekly(now, &tz, hm("09:00"), &[0]), Some(utc("2026-10-26T09:00:00Z")));
        // Weekends only.
        assert_eq!(next_weekly(now, &tz, hm("09:00"), &[5, 6]), Some(utc("2026-10-24T09:00:00Z")));
        assert_eq!(next_weekly(now, &tz, hm("09:00"), &[]), None);
    }

    #[test]
    fn weekly_is_strictly_after_so_a_fire_does_not_repeat() {
        let tz = Tz::UTC;
        let fired = utc("2026-10-19T18:00:00Z");
        assert_eq!(next_weekly(fired, &tz, hm("18:00"), &ALL), Some(utc("2026-10-20T18:00:00Z")));
    }

    #[test]
    fn weekly_respects_the_users_timezone() {
        let tz: Tz = "America/New_York".parse().unwrap();
        // 23:00 UTC Monday is 19:00 Monday in New York (EDT, UTC-4).
        let now = utc("2026-10-19T23:00:00Z");
        // 18:00 local already passed → Tuesday 18:00 EDT = 22:00 UTC.
        assert_eq!(next_weekly(now, &tz, hm("18:00"), &ALL), Some(utc("2026-10-20T22:00:00Z")));
        // Day selection is by the local date: Tuesday only, from Monday evening local.
        assert_eq!(next_weekly(now, &tz, hm("07:00"), &[1]), Some(utc("2026-10-20T11:00:00Z")));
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
        assert_eq!(next_fire(&t, utc("2026-10-19T12:00:00Z"), &Tz::UTC, None), Some(at));
        assert_eq!(next_fire(&t, at, &Tz::UTC, None), None);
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
            window: Some(TimeWindow { from: "18:00".into(), to: "00:00".into() }),
            ..Default::default()
        };
        // 15:30 UTC = 18:30 local → inside.
        assert!(condition_holds(&cond, utc("2026-10-19T15:30:00Z"), &tz, None, true));
        // 14:30 UTC = 17:30 local → outside, even though it's after 18:00 nowhere.
        assert!(!condition_holds(&cond, utc("2026-10-19T14:30:00Z"), &tz, None, true));
    }

    #[test]
    fn condition_days_follow_the_window_across_midnight() {
        let tz = Tz::UTC;
        let cond = Condition {
            window: Some(TimeWindow { from: "22:00".into(), to: "02:00".into() }),
            days: Some(vec![4]), // Friday
            ..Default::default()
        };
        // Friday 23:00 → yes.
        assert!(condition_holds(&cond, utc("2026-10-23T23:00:00Z"), &tz, None, true));
        // Saturday 01:00 is still Friday night → yes.
        assert!(condition_holds(&cond, utc("2026-10-24T01:00:00Z"), &tz, None, true));
        // Saturday 23:00 → no.
        assert!(!condition_holds(&cond, utc("2026-10-24T23:00:00Z"), &tz, None, true));
        // Friday 01:00 is Thursday night → no.
        assert!(!condition_holds(&cond, utc("2026-10-23T01:00:00Z"), &tz, None, true));
    }

    #[test]
    fn condition_presence() {
        let now = utc("2026-10-19T12:00:00Z");
        let someone = Condition { presence: Some(PresenceCondition::SomeoneHome), ..Default::default() };
        let nobody = Condition { presence: Some(PresenceCondition::NobodyHome), ..Default::default() };
        assert!(condition_holds(&someone, now, &Tz::UTC, None, true));
        assert!(!condition_holds(&someone, now, &Tz::UTC, None, false));
        assert!(condition_holds(&nobody, now, &Tz::UTC, None, false));
        assert!(!condition_holds(&nobody, now, &Tz::UTC, None, true));
        assert!(condition_holds(&Condition::default(), now, &Tz::UTC, None, false));
    }

    #[test]
    fn malformed_window_never_holds() {
        let cond = Condition {
            window: Some(TimeWindow { from: "nope".into(), to: "06:00".into() }),
            ..Default::default()
        };
        assert!(!condition_holds(&cond, utc("2026-10-19T12:00:00Z"), &Tz::UTC, None, true));
    }

    #[test]
    fn unknown_timezone_falls_back_to_utc() {
        assert_eq!(parse_tz("Not/AZone"), Tz::UTC);
        assert_eq!(parse_tz("Europe/Paris"), Tz::Europe__Paris);
    }

    const DC: Geo = Geo { lat: 38.9, lng: -77.0 };

    #[test]
    fn parses_window_edges() {
        assert_eq!(parse_edge("18:30"), Some(Edge::Clock(hm("18:30"))));
        assert_eq!(parse_edge("sunset"), Some(Edge::Sun(SunEvent::Sunset, 0)));
        assert_eq!(parse_edge("sunrise+30"), Some(Edge::Sun(SunEvent::Sunrise, 30)));
        assert_eq!(parse_edge("dusk-15"), Some(Edge::Sun(SunEvent::Dusk, -15)));
        assert_eq!(parse_edge("sunset+999"), None);
        assert_eq!(parse_edge("noon"), None);
        assert_eq!(parse_edge("sunset+"), None);
    }

    #[test]
    fn sun_triggers_fire_at_the_day_s_sunset_plus_offset() {
        let ny = Tz::America__New_York;
        let t = Trigger::Sun { event: SunEvent::Sunset, offset_min: -10, days: ALL.to_vec() };
        // Morning of 21 June 2026 (EDT): sunset is ~20:37, so 20:27 local.
        let next = next_fire(&t, utc("2026-06-21T12:00:00Z"), &ny, Some(DC)).unwrap();
        let local = next.with_timezone(&ny);
        assert_eq!(local.date_naive().to_string(), "2026-06-21");
        assert!((hm("20:25")..=hm("20:29")).contains(&local.time()), "{local}");
        // Just after it fired → the next evening.
        let after = next_fire(&t, next, &ny, Some(DC)).unwrap();
        assert_eq!(after.with_timezone(&ny).date_naive().to_string(), "2026-06-22");
        // Only on Mondays (21 June 2026 is a Sunday).
        let monday = Trigger::Sun { event: SunEvent::Sunset, offset_min: 0, days: vec![0] };
        let m = next_fire(&monday, utc("2026-06-21T12:00:00Z"), &ny, Some(DC)).unwrap();
        assert_eq!(m.with_timezone(&ny).date_naive().to_string(), "2026-06-22");
        // No location → not scheduled.
        assert_eq!(next_fire(&t, utc("2026-06-21T12:00:00Z"), &ny, None), None);
    }

    #[test]
    fn sun_triggers_skip_the_polar_night() {
        let tromso = Geo { lat: 69.6, lng: 19.0 };
        let oslo = Tz::Europe__Oslo;
        let t = Trigger::Sun { event: SunEvent::Sunrise, offset_min: 0, days: ALL.to_vec() };
        let next = next_fire(&t, utc("2026-12-01T12:00:00Z"), &oslo, Some(tromso)).unwrap();
        // The sun comes back in mid-January.
        assert_eq!(next.with_timezone(&oslo).date_naive().format("%Y-%m").to_string(), "2027-01");
    }

    #[test]
    fn sun_windows_follow_the_seasons() {
        let ny = Tz::America__New_York;
        let dark = Condition {
            window: Some(TimeWindow { from: "sunset".into(), to: "sunrise".into() }),
            ..Default::default()
        };
        // 19:00 EDT is daylight in June but dark in December.
        assert!(!condition_holds(&dark, utc("2026-06-21T23:00:00Z"), &ny, Some(DC), true));
        assert!(condition_holds(&dark, utc("2026-12-21T00:00:00Z"), &ny, Some(DC), true));
        // After midnight, before sunrise, still counts.
        assert!(condition_holds(&dark, utc("2026-06-22T07:00:00Z"), &ny, Some(DC), true));
        // Without a location a sun window never holds.
        assert!(!condition_holds(&dark, utc("2026-12-21T00:00:00Z"), &ny, None, true));
        // Mixed: from sunset until 23:00.
        let evening = Condition {
            window: Some(TimeWindow { from: "sunset".into(), to: "23:00".into() }),
            ..Default::default()
        };
        assert!(condition_holds(&evening, utc("2026-06-22T01:30:00Z"), &ny, Some(DC), true)); // 21:30
        assert!(!condition_holds(&evening, utc("2026-06-22T03:30:00Z"), &ny, Some(DC), true)); // 23:30
    }

    #[test]
    fn after_dark_holds_all_day_in_the_polar_night_and_never_under_the_midnight_sun() {
        let tromso = Geo { lat: 69.6, lng: 19.0 };
        let oslo = Tz::Europe__Oslo;
        let dark = Condition {
            window: Some(TimeWindow { from: "sunset".into(), to: "sunrise".into() }),
            ..Default::default()
        };
        let daylight = Condition {
            window: Some(TimeWindow { from: "sunrise".into(), to: "sunset".into() }),
            ..Default::default()
        };
        // Midday on 21 December: polar night.
        assert!(condition_holds(&dark, utc("2026-12-21T11:00:00Z"), &oslo, Some(tromso), true));
        assert!(!condition_holds(&daylight, utc("2026-12-21T11:00:00Z"), &oslo, Some(tromso), true));
        // Midnight on 21 June: midnight sun.
        assert!(!condition_holds(&dark, utc("2026-06-20T22:30:00Z"), &oslo, Some(tromso), true));
        assert!(condition_holds(&daylight, utc("2026-06-20T22:30:00Z"), &oslo, Some(tromso), true));
        // "Sunset until 23:00" never opens on a day the sun doesn't set,
        // "midnight until sunrise" is empty on a day it doesn't rise… or set.
        let evening = Condition {
            window: Some(TimeWindow { from: "sunset".into(), to: "23:00".into() }),
            ..Default::default()
        };
        assert!(!condition_holds(&evening, utc("2026-06-21T18:00:00Z"), &oslo, Some(tromso), true));
        let early = Condition {
            window: Some(TimeWindow { from: "00:00".into(), to: "sunrise".into() }),
            ..Default::default()
        };
        assert!(!condition_holds(&early, utc("2026-06-20T23:30:00Z"), &oslo, Some(tromso), true));
        assert!(condition_holds(&early, utc("2026-12-21T11:00:00Z"), &oslo, Some(tromso), true));
    }
}
