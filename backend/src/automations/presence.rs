//! Presence: deciding who is home from LAN scan reports.
//!
//! A scanner (an ESP32 on the home Wi-Fi, see firmware `NexoraPresence`) ARP-
//! sweeps its subnet every minute and reports the MAC addresses that answered.
//! A registered phone that answers is home — one sighting is enough, an ARP
//! reply cannot be faked by absence. Leaving is the hard part: phones park
//! their Wi-Fi radio for minutes at a time, so a phone missing from one sweep
//! means nothing. A person only counts as gone after `away_after` with no
//! sighting, and only while the scanner itself is demonstrably still sweeping
//! — if the scanner goes offline, everyone stays as they were instead of the
//! whole household "leaving" at once.

use chrono::{DateTime, Duration, Utc};

use super::models::{Trigger, Who};

/// How often scanners are asked to sweep.
pub const SCAN_INTERVAL_SECS: u32 = 60;

/// A scanner is considered alive while its last completed sweep is at most this
/// old. Several intervals, so one dropped report doesn't freeze departures.
pub fn scan_stale_after() -> Duration {
    Duration::seconds(i64::from(SCAN_INTERVAL_SECS) * 4)
}

/// Normalise any common MAC spelling ("AA-BB-CC-DD-EE-FF", "aabb.ccdd.eeff",
/// "AABBCCDDEEFF", "aa:bb:…") to lower-case colon form. None if it isn't 48 bits.
pub fn normalize_mac(raw: &str) -> Option<String> {
    let hex: String = raw
        .chars()
        .filter(|c| !matches!(c, ':' | '-' | '.' | ' '))
        .collect();
    if hex.len() != 12 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let hex = hex.to_ascii_lowercase();
    let octets: Vec<&str> = (0..6).map(|i| &hex[i * 2..i * 2 + 2]).collect();
    let mac = octets.join(":");
    // All-zero and broadcast are never a phone.
    if mac == "00:00:00:00:00:00" || mac == "ff:ff:ff:ff:ff:ff" {
        return None;
    }
    Some(mac)
}

/// Locally administered ("private" / randomised) address — what iOS and
/// Android use by default. Stable per Wi-Fi network, so it still works for
/// presence as long as the user registers the address shown for *this* network.
pub fn is_private_mac(mac: &str) -> bool {
    u8::from_str_radix(mac.get(0..2).unwrap_or("00"), 16).is_ok_and(|b| b & 0x02 != 0)
}

/// Whether a person currently marked home should now be marked away.
pub fn should_depart(
    last_seen: Option<DateTime<Utc>>,
    last_scan: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
    away_after: Duration,
) -> bool {
    let scanner_alive = last_scan.is_some_and(|t| now - t <= scan_stale_after());
    if !scanner_alive {
        return false;
    }
    match last_seen {
        Some(seen) => now - seen >= away_after,
        None => true,
    }
}

/// The departure grace a user may configure, clamped to something sensible.
pub fn clamp_away_minutes(m: i32) -> i32 {
    m.clamp(2, 120)
}

/// One batch of presence changes for a household, from a single scan (or a
/// single departure check).
#[derive(Debug, Default, Clone)]
pub struct Transition {
    pub arrived: Vec<String>,
    pub left: Vec<String>,
    /// Anyone home before / after the batch.
    pub was_occupied: bool,
    pub now_occupied: bool,
}

/// Whether a presence trigger fires for this transition.
pub fn trigger_matches(trigger: &Trigger, t: &Transition) -> bool {
    let (who, ids, household_flip) = match trigger {
        Trigger::Arrive { who } => (who, &t.arrived, !t.was_occupied && t.now_occupied),
        Trigger::Leave { who } => (who, &t.left, t.was_occupied && !t.now_occupied),
        _ => return false,
    };
    match who {
        Who::Anyone => !ids.is_empty(),
        Who::Everyone => household_flip,
        Who::Person { person_id } => ids.iter().any(|id| id == person_id),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(min: i64) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-10-19T18:00:00Z")
            .unwrap()
            .with_timezone(&Utc)
            + Duration::minutes(min)
    }

    #[test]
    fn normalizes_mac_spellings() {
        for raw in [
            "AA:BB:CC:DD:EE:0F",
            "aa-bb-cc-dd-ee-0f",
            "aabb.ccdd.ee0f",
            "AABBCCDDEE0F",
            " aa:bb:cc:dd:ee:0f ",
        ] {
            assert_eq!(
                normalize_mac(raw).as_deref(),
                Some("aa:bb:cc:dd:ee:0f"),
                "{raw}"
            );
        }
        for bad in [
            "",
            "aa:bb:cc:dd:ee",
            "aa:bb:cc:dd:ee:ff:00",
            "gg:bb:cc:dd:ee:ff",
            "00:00:00:00:00:00",
            "FF:FF:FF:FF:FF:FF",
        ] {
            assert_eq!(normalize_mac(bad), None, "{bad}");
        }
    }

    #[test]
    fn detects_private_addresses() {
        assert!(is_private_mac("da:a1:19:00:00:01")); // 0xda = 1101 1010 → LA bit set
        assert!(is_private_mac("2a:00:00:00:00:01"));
        assert!(!is_private_mac("a4:83:e7:00:00:01")); // Apple OUI
        assert!(!is_private_mac("00:1a:2b:00:00:01"));
    }

    #[test]
    fn a_phone_missing_from_a_few_scans_is_still_home() {
        let grace = Duration::minutes(10);
        // Seen 9 minutes ago, scanner reported just now: still home.
        assert!(!should_depart(Some(at(-9)), Some(at(0)), at(0), grace));
        // 10 minutes: gone.
        assert!(should_depart(Some(at(-10)), Some(at(0)), at(0), grace));
    }

    #[test]
    fn nobody_leaves_while_the_scanner_is_silent() {
        let grace = Duration::minutes(10);
        // Not seen for an hour, but the scanner's last sweep was 30 min ago:
        // the scanner is down, not the phone. Freeze.
        assert!(!should_depart(Some(at(-60)), Some(at(-30)), at(0), grace));
        // Never any scan at all.
        assert!(!should_depart(Some(at(-60)), None, at(0), grace));
        // Scanner within its stale window (3 minutes) still counts.
        assert!(should_depart(Some(at(-60)), Some(at(-3)), at(0), grace));
    }

    fn tr(arrived: &[&str], left: &[&str], was: bool, now: bool) -> Transition {
        Transition {
            arrived: arrived.iter().map(|s| s.to_string()).collect(),
            left: left.iter().map(|s| s.to_string()).collect(),
            was_occupied: was,
            now_occupied: now,
        }
    }

    #[test]
    fn arrive_triggers() {
        let anyone = Trigger::Arrive { who: Who::Anyone };
        let first = Trigger::Arrive { who: Who::Everyone };
        let tom = Trigger::Arrive {
            who: Who::Person {
                person_id: "tom".into(),
            },
        };

        // Tom arrives at an empty house.
        let t = tr(&["tom"], &[], false, true);
        assert!(trigger_matches(&anyone, &t));
        assert!(trigger_matches(&first, &t));
        assert!(trigger_matches(&tom, &t));

        // Ana arrives while Tom is home: not the first arrival, not Tom.
        let t = tr(&["ana"], &[], true, true);
        assert!(trigger_matches(&anyone, &t));
        assert!(!trigger_matches(&first, &t));
        assert!(!trigger_matches(&tom, &t));

        // Departures never fire arrive rules.
        let t = tr(&[], &["tom"], true, false);
        assert!(!trigger_matches(&anyone, &t));
        assert!(!trigger_matches(&first, &t));
    }

    #[test]
    fn leave_triggers() {
        let anyone = Trigger::Leave { who: Who::Anyone };
        let last = Trigger::Leave { who: Who::Everyone };
        let tom = Trigger::Leave {
            who: Who::Person {
                person_id: "tom".into(),
            },
        };

        // Tom leaves, Ana still home.
        let t = tr(&[], &["tom"], true, true);
        assert!(trigger_matches(&anyone, &t));
        assert!(!trigger_matches(&last, &t));
        assert!(trigger_matches(&tom, &t));

        // Ana leaves last.
        let t = tr(&[], &["ana"], true, false);
        assert!(trigger_matches(&last, &t));
        assert!(!trigger_matches(&tom, &t));
    }

    #[test]
    fn time_triggers_never_match_presence() {
        let t = tr(&["tom"], &[], false, true);
        assert!(!trigger_matches(
            &Trigger::Weekly {
                time: "18:00".into(),
                days: vec![0]
            },
            &t
        ));
    }
}
