//! Brute-force protection for password checks.
//!
//! The `/auth` scope is already rate-limited per client IP (see web.rs). This
//! adds limits on the *target* of the guessing, without handing an attacker a
//! way to lock the real owner out:
//!
//! - **Per (email, client IP)**: 5 failures in 15 minutes lock that pair for
//!   15 minutes. Someone guessing from one address only locks themselves out;
//!   the owner signing in from elsewhere is unaffected.
//! - **Per email, all IPs**: a much higher ceiling (50 failures in 15 minutes)
//!   against guessing spread over many addresses. An (email, IP) pair that
//!   signed in successfully recently is *trusted* and skips this limit, so not
//!   even a botnet can lock an owner out of the devices they normally use.
//! - **Per user** for "current password" checks (the caller already has a
//!   session, so only they can trip it).
//!
//! Each attempt is *reserved* before the slow Argon2 check and settled after
//! it, under one mutex. In-flight attempts count against the limit, so
//! concurrent requests can't all pass the check before any failure lands.
//!
//! Failures are counted whether or not the email has an account and the
//! response is the same, so a lockout reveals nothing. State is in memory,
//! like `auth_codes`: the backend is one process, and a restart only resets
//! the attacker's progress.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Failures allowed per (email, IP) or per user within `WINDOW`.
pub const MAX_FAILURES: u32 = 5;
/// Failures allowed per email across all IPs within `WINDOW`.
pub const MAX_GLOBAL_FAILURES: u32 = 50;
const WINDOW: Duration = Duration::from_secs(15 * 60);
pub const LOCKOUT: Duration = Duration::from_secs(15 * 60);
/// How long a successful (email, IP) pair stays trusted.
const TRUST_TTL: Duration = Duration::from_secs(30 * 24 * 3600);
/// Suggested retry delay when a limit is full of in-flight attempts.
const IN_FLIGHT_RETRY: Duration = Duration::from_secs(1);
/// Upper bound on tracked keys per map, so a flood of random emails can't
/// grow memory without limit. When full, the stalest entries go first.
const MAX_ENTRIES: usize = 50_000;

/// One limit an attempt counts against.
#[derive(Debug, Clone)]
pub struct Limit {
    key: String,
    max_failures: u32,
    /// Whether a successful attempt clears this key's failures. False for the
    /// per-email ceiling, so the owner signing in doesn't reset the count of
    /// an ongoing distributed attack.
    reset_on_success: bool,
}

impl Limit {
    pub fn new(key: impl Into<String>, max_failures: u32, reset_on_success: bool) -> Self {
        Limit {
            key: key.into(),
            max_failures,
            reset_on_success,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Entry {
    failures: u32,
    in_flight: u32,
    window_start: Instant,
    locked_until: Option<Instant>,
}

impl Entry {
    fn fresh(now: Instant) -> Self {
        Entry {
            failures: 0,
            in_flight: 0,
            window_start: now,
            locked_until: None,
        }
    }

    fn is_locked(&self, now: Instant) -> bool {
        self.locked_until.is_some_and(|u| u > now)
    }

    /// Still carries information: locked, attempts pending, or failures
    /// inside the window.
    fn is_live(&self, now: Instant) -> bool {
        self.in_flight > 0
            || self.is_locked(now)
            || (self.locked_until.is_none() && now.duration_since(self.window_start) < WINDOW)
    }
}

#[derive(Default)]
struct State {
    entries: HashMap<String, Entry>,
    trusted: HashMap<String, Instant>,
}

#[derive(Clone, Default)]
pub struct LoginThrottle(Arc<Mutex<State>>);

/// A reserved attempt. Settle it with `succeed` or `fail`; dropping it
/// unsettled (e.g. on an internal error) just releases the reservation.
#[must_use]
pub struct Attempt {
    throttle: LoginThrottle,
    limits: Vec<Limit>,
    settled: bool,
}

impl Attempt {
    pub fn succeed(self) {
        self.settle_at(true, Instant::now())
    }

    pub fn fail(self) {
        self.settle_at(false, Instant::now())
    }

    fn settle_at(mut self, ok: bool, now: Instant) {
        self.settled = true;
        self.throttle.settle(&self.limits, ok, now);
    }
}

impl Drop for Attempt {
    fn drop(&mut self) {
        if !self.settled {
            self.throttle.release(&self.limits);
        }
    }
}

impl LoginThrottle {
    pub fn new() -> Self {
        Self::default()
    }

    /// Reserve an attempt against every limit, or `Err(retry_after)` if any
    /// of them is locked or already full (counting in-flight attempts).
    pub fn begin(&self, limits: Vec<Limit>) -> Result<Attempt, Duration> {
        self.begin_at(limits, Instant::now())
    }

    /// Whether `key` (an email + IP pair) signed in successfully recently.
    pub fn is_trusted(&self, key: &str) -> bool {
        let now = Instant::now();
        let state = self.0.lock().unwrap();
        state
            .trusted
            .get(key)
            .is_some_and(|t| now.duration_since(*t) < TRUST_TTL)
    }

    /// Remember a successful (email, IP) pair; see `is_trusted`.
    pub fn trust(&self, key: &str) {
        let now = Instant::now();
        let mut state = self.0.lock().unwrap();
        let trusted = &mut state.trusted;
        if trusted.len() >= MAX_ENTRIES && !trusted.contains_key(key) {
            trusted.retain(|_, t| now.duration_since(*t) < TRUST_TTL);
            if trusted.len() >= MAX_ENTRIES {
                let mut times: Vec<Instant> = trusted.values().copied().collect();
                times.sort_unstable();
                let cutoff = times[MAX_ENTRIES / 10];
                trusted.retain(|_, t| *t > cutoff);
            }
        }
        trusted.insert(key.to_string(), now);
    }

    fn begin_at(&self, limits: Vec<Limit>, now: Instant) -> Result<Attempt, Duration> {
        let mut state = self.0.lock().unwrap();
        let entries = &mut state.entries;
        for limit in &limits {
            let Some(e) = entries.get(&limit.key) else {
                continue;
            };
            if let Some(until) = e.locked_until.filter(|u| *u > now) {
                return Err(until - now);
            }
            if e.is_live(now) && e.failures + e.in_flight >= limit.max_failures {
                return Err(IN_FLIGHT_RETRY);
            }
        }
        if entries.len() + limits.len() > MAX_ENTRIES {
            evict(entries, now);
        }
        for limit in &limits {
            let e = entries
                .entry(limit.key.clone())
                .or_insert_with(|| Entry::fresh(now));
            if !e.is_live(now) {
                *e = Entry::fresh(now);
            }
            e.in_flight += 1;
        }
        drop(state);
        Ok(Attempt {
            throttle: self.clone(),
            limits,
            settled: false,
        })
    }

    fn settle(&self, limits: &[Limit], ok: bool, now: Instant) {
        let mut state = self.0.lock().unwrap();
        for limit in limits {
            let e = state
                .entries
                .entry(limit.key.clone())
                .or_insert_with(|| Entry::fresh(now));
            e.in_flight = e.in_flight.saturating_sub(1);
            if ok {
                if limit.reset_on_success {
                    e.failures = 0;
                    e.locked_until = None;
                }
            } else {
                if !e.is_locked(now) && now.duration_since(e.window_start) >= WINDOW {
                    // The window ran out (or a lock expired) meanwhile: start over.
                    *e = Entry {
                        in_flight: e.in_flight,
                        ..Entry::fresh(now)
                    };
                }
                e.failures += 1;
                if e.failures >= limit.max_failures {
                    e.locked_until = Some(now + LOCKOUT);
                }
            }
            if e.in_flight == 0 && e.failures == 0 && !e.is_locked(now) {
                state.entries.remove(&limit.key);
            }
        }
    }

    fn release(&self, limits: &[Limit]) {
        let mut state = self.0.lock().unwrap();
        for limit in limits {
            if let Some(e) = state.entries.get_mut(&limit.key) {
                e.in_flight = e.in_flight.saturating_sub(1);
            }
        }
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.0.lock().unwrap().entries.len()
    }
}

/// Drop dead entries; if still full, drop the oldest tenth of the ones with
/// nothing in flight.
fn evict(entries: &mut HashMap<String, Entry>, now: Instant) {
    entries.retain(|_, e| e.is_live(now));
    if entries.len() < MAX_ENTRIES {
        return;
    }
    let mut starts: Vec<Instant> = entries
        .values()
        .filter(|e| e.in_flight == 0)
        .map(|e| e.window_start)
        .collect();
    if starts.is_empty() {
        return;
    }
    starts.sort_unstable();
    let cutoff = starts[starts.len() / 10];
    entries.retain(|_, e| e.in_flight > 0 || e.window_start > cutoff);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair(key: &str) -> Vec<Limit> {
        vec![Limit::new(key, MAX_FAILURES, true)]
    }

    fn fail_at(t: &LoginThrottle, key: &str, now: Instant) {
        t.begin_at(pair(key), now).unwrap().settle_at(false, now);
    }

    #[test]
    fn locks_after_max_failures_and_unlocks_after_lockout() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        for _ in 0..MAX_FAILURES {
            fail_at(&t, "k", now);
        }
        assert_eq!(t.begin_at(pair("k"), now).err(), Some(LOCKOUT));
        assert!(
            t.begin_at(pair("k"), now + LOCKOUT - Duration::from_secs(1))
                .is_err()
        );
        // Unlocking starts over: one more failure doesn't re-lock.
        fail_at(&t, "k", now + LOCKOUT);
        assert!(t.begin_at(pair("k"), now + LOCKOUT).is_ok());
    }

    #[test]
    fn concurrent_attempts_count_against_the_limit() {
        // N parallel guesses are all reserved before any of them fails; the
        // (MAX_FAILURES + 1)th must be refused up front.
        let t = LoginThrottle::new();
        let held: Vec<Attempt> = (0..MAX_FAILURES)
            .map(|_| t.begin(pair("k")).expect("within limit"))
            .collect();
        assert_eq!(t.begin(pair("k")).err(), Some(IN_FLIGHT_RETRY));
        for a in held {
            a.fail();
        }
        assert!(
            t.begin(pair("k"))
                .err()
                .is_some_and(|d| d > IN_FLIGHT_RETRY),
            "locked"
        );
    }

    #[test]
    fn dropping_an_attempt_releases_it_without_counting_a_failure() {
        let t = LoginThrottle::new();
        for _ in 0..10 * MAX_FAILURES {
            drop(t.begin(pair("k")).unwrap());
        }
        assert!(t.begin(pair("k")).is_ok());
    }

    #[test]
    fn success_resets_only_the_limits_that_ask_for_it() {
        let t = LoginThrottle::new();
        let limits = || {
            vec![
                Limit::new("pair", MAX_FAILURES, true),
                Limit::new("global", 6, false),
            ]
        };
        for _ in 0..MAX_FAILURES - 1 {
            t.begin(limits()).unwrap().fail();
        }
        t.begin(limits()).unwrap().succeed();
        // The pair starts over; the global count does not (4 -> 6).
        t.begin(limits()).unwrap().fail();
        t.begin(limits()).unwrap().fail();
        assert!(t.begin(pair("pair")).is_ok(), "pair has only 2 failures");
        assert!(
            t.begin(limits()).err().is_some_and(|d| d > IN_FLIGHT_RETRY),
            "global locked"
        );
    }

    #[test]
    fn keys_are_independent() {
        let t = LoginThrottle::new();
        for _ in 0..MAX_FAILURES {
            t.begin(pair("a")).unwrap().fail();
        }
        assert!(t.begin(pair("a")).is_err());
        assert!(t.begin(pair("b")).is_ok());
    }

    #[test]
    fn failures_outside_the_window_are_forgotten() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        for _ in 0..MAX_FAILURES - 1 {
            fail_at(&t, "k", now);
        }
        let later = now + WINDOW;
        fail_at(&t, "k", later);
        assert!(t.begin_at(pair("k"), later).is_ok());
    }

    #[test]
    fn trust_is_per_pair() {
        let t = LoginThrottle::new();
        assert!(!t.is_trusted("a|1.2.3.4"));
        t.trust("a|1.2.3.4");
        assert!(t.is_trusted("a|1.2.3.4"));
        assert!(!t.is_trusted("a|5.6.7.8"));
    }

    #[test]
    fn map_size_is_bounded() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        for i in 0..MAX_ENTRIES + 10 {
            fail_at(&t, &format!("u{i}"), now + Duration::from_millis(i as u64));
        }
        assert!(t.len() <= MAX_ENTRIES);
        let newest = format!("u{}", MAX_ENTRIES + 9);
        assert!(t.0.lock().unwrap().entries.contains_key(&newest));
    }
}
