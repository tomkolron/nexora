//! Per-account brute-force protection for password checks.
//!
//! The `/auth` scope is already rate-limited per client IP (see web.rs), but a
//! distributed guesser rotates IPs. This tracks failed password checks per
//! *target* (a normalized email for sign-in, a user id for "current password"
//! checks) and locks that target out for a while after too many failures.
//!
//! Failures are counted whether or not the email belongs to an account and the
//! lockout response is identical either way, so the lockout itself doesn't
//! reveal which emails are registered. The lock is temporary, which bounds how
//! long an attacker can keep someone else's account locked.
//!
//! State is in memory, like `auth_codes`: the backend runs as one process, and
//! losing counters on restart only resets the attacker's progress.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Failed attempts allowed within `WINDOW` before the target is locked.
pub const MAX_FAILURES: u32 = 5;
const WINDOW: Duration = Duration::from_secs(15 * 60);
pub const LOCKOUT: Duration = Duration::from_secs(15 * 60);
/// Upper bound on tracked targets, so a flood of random emails can't grow the
/// map without limit. When full, the stalest entries are dropped first.
const MAX_ENTRIES: usize = 50_000;

#[derive(Debug, Clone, Copy)]
struct Entry {
    failures: u32,
    window_start: Instant,
    locked_until: Option<Instant>,
}

impl Entry {
    fn is_live(&self, now: Instant) -> bool {
        match self.locked_until {
            Some(until) => until > now,
            None => now.duration_since(self.window_start) < WINDOW,
        }
    }
}

#[derive(Clone, Default)]
pub struct LoginThrottle(Arc<Mutex<HashMap<String, Entry>>>);

impl LoginThrottle {
    pub fn new() -> Self {
        Self::default()
    }

    /// `Err(retry_after)` while `key` is locked out.
    pub fn check(&self, key: &str) -> Result<(), Duration> {
        self.check_at(key, Instant::now())
    }

    /// Record a failed password check for `key`.
    pub fn record_failure(&self, key: &str) {
        self.record_failure_at(key, Instant::now())
    }

    /// A correct password clears the target's failure count.
    pub fn record_success(&self, key: &str) {
        self.0.lock().unwrap().remove(key);
    }

    fn check_at(&self, key: &str, now: Instant) -> Result<(), Duration> {
        let mut map = self.0.lock().unwrap();
        match map.get(key) {
            Some(Entry {
                locked_until: Some(until),
                ..
            }) if *until > now => Err(*until - now),
            Some(e) if !e.is_live(now) => {
                map.remove(key);
                Ok(())
            }
            _ => Ok(()),
        }
    }

    fn record_failure_at(&self, key: &str, now: Instant) {
        let mut map = self.0.lock().unwrap();
        if map.len() >= MAX_ENTRIES && !map.contains_key(key) {
            map.retain(|_, e| e.is_live(now));
            if map.len() >= MAX_ENTRIES {
                // Still full of live entries: evict the oldest tenth.
                let mut starts: Vec<Instant> = map.values().map(|e| e.window_start).collect();
                starts.sort_unstable();
                let cutoff = starts[MAX_ENTRIES / 10];
                map.retain(|_, e| {
                    e.window_start > cutoff || e.locked_until.is_some_and(|u| u > now)
                });
            }
        }
        let entry = map.entry(key.to_string()).or_insert(Entry {
            failures: 0,
            window_start: now,
            locked_until: None,
        });
        if !entry.is_live(now) {
            *entry = Entry {
                failures: 0,
                window_start: now,
                locked_until: None,
            };
        }
        entry.failures += 1;
        if entry.failures >= MAX_FAILURES {
            entry.locked_until = Some(now + LOCKOUT);
        }
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_after_max_failures_and_unlocks_after_lockout() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        for _ in 0..MAX_FAILURES - 1 {
            t.record_failure_at("a@x.com", now);
            assert!(t.check_at("a@x.com", now).is_ok());
        }
        t.record_failure_at("a@x.com", now);
        let retry = t.check_at("a@x.com", now).unwrap_err();
        assert_eq!(retry, LOCKOUT);
        assert!(
            t.check_at("a@x.com", now + LOCKOUT - Duration::from_secs(1))
                .is_err()
        );
        assert!(t.check_at("a@x.com", now + LOCKOUT).is_ok());
        // Unlocking starts over: one more failure doesn't re-lock.
        t.record_failure_at("a@x.com", now + LOCKOUT);
        assert!(t.check_at("a@x.com", now + LOCKOUT).is_ok());
    }

    #[test]
    fn targets_are_independent() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        for _ in 0..MAX_FAILURES {
            t.record_failure_at("a@x.com", now);
        }
        assert!(t.check_at("a@x.com", now).is_err());
        assert!(t.check_at("b@x.com", now).is_ok());
    }

    #[test]
    fn failures_outside_the_window_are_forgotten() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        for _ in 0..MAX_FAILURES - 1 {
            t.record_failure_at("a@x.com", now);
        }
        let later = now + WINDOW;
        t.record_failure_at("a@x.com", later);
        assert!(t.check_at("a@x.com", later).is_ok());
    }

    #[test]
    fn success_resets_the_count() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        for _ in 0..MAX_FAILURES - 1 {
            t.record_failure_at("a@x.com", now);
        }
        t.record_success("a@x.com");
        t.record_failure_at("a@x.com", now);
        assert!(t.check_at("a@x.com", now).is_ok());
    }

    #[test]
    fn map_size_is_bounded() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        for i in 0..MAX_ENTRIES + 10 {
            t.record_failure_at(
                &format!("u{i}@x.com"),
                now + Duration::from_millis(i as u64),
            );
        }
        assert!(t.len() <= MAX_ENTRIES);
        // Newest entries survive eviction.
        assert!(
            t.0.lock()
                .unwrap()
                .contains_key(&format!("u{}@x.com", MAX_ENTRIES + 9))
        );
    }
}
