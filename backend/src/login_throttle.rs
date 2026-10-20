//! Brute-force protection for password checks.
//!
//! The `/auth` scope is already rate-limited per client IP (see web.rs). This
//! adds limits on the *target* of the guessing without giving an attacker a
//! way to lock the real owner out:
//!
//! - **Hard limits** (`Limit::hard`): 5 failures in 15 minutes lock the key
//!   for 15 minutes. Used per (email, network) — the client's IPv4 /24 or
//!   IPv6 /48, so one attacker can't spread over a provider's whole prefix
//!   to get more buckets — and per signed-in user for "current password"
//!   checks. An attacker who trips one only locks out their own network.
//! - **Backoff limits** (`Limit::backoff`): used per email across all
//!   networks, against guessing spread over many addresses. The first 50
//!   failures pass; after that attempts are spaced out (1 s, doubling every 5
//!   failures, at most 30 s) and only one may be in flight. This never refuses
//!   outright. A network with no recent failures for the email skips the
//!   slowdown (until its first failure), so attackers keeping the slow slot
//!   busy can't starve an owner signing in from a new place — but only 15
//!   such bypasses per email per 15 minutes, so rotating through fresh
//!   networks doesn't buy unbounded guesses. Once that budget is spent,
//!   everyone without a device token waits for the backoff. The count only
//!   decays after 15 minutes without a failure.
//! - Devices that signed in to the email before carry a signed device token
//!   (tokens.rs) and skip the per-email backoff: an attacker can't slow the
//!   owner down on a device they already use, even after a restart.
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
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Failures allowed per hard-limited key within `WINDOW`.
pub const MAX_FAILURES: u32 = 5;
/// Failures per email before the backoff starts.
pub const FREE_GLOBAL_FAILURES: u32 = 50;
/// Clean-network bypasses of a slowed-down email allowed per `WINDOW`
/// (failed ones count). Bounds what an attacker rotating through fresh
/// networks (e.g. a residential proxy pool) can get past the backoff.
pub const BYPASS_BUDGET: u32 = 15;
const WINDOW: Duration = Duration::from_secs(15 * 60);
pub const LOCKOUT: Duration = Duration::from_secs(15 * 60);
const MAX_BACKOFF: Duration = Duration::from_secs(30);
/// Suggested retry delay when a limit is full of in-flight attempts.
const IN_FLIGHT_RETRY: Duration = Duration::from_secs(1);
/// Upper bound on tracked keys, so a flood of random emails can't grow
/// memory without limit. Eviction drops expired entries, then entries that
/// restrict nothing yet, and active lockouts only as a last resort.
const MAX_ENTRIES: usize = 50_000;

/// The network a client is limited as: its IPv4 /24 or IPv6 /48.
pub fn network_of(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            format!("{}.{}.{}.0/24", o[0], o[1], o[2])
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            format!("{:x}:{:x}:{:x}::/48", s[0], s[1], s[2])
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    /// Lock for `LOCKOUT` after `max` failures in `WINDOW`.
    Hard { max: u32 },
    /// After `free` failures, space attempts out; never lock.
    Backoff { free: u32 },
}

/// One limit an attempt counts against.
#[derive(Debug, Clone)]
pub struct Limit {
    key: String,
    kind: Kind,
    /// Backoff only: skip the slowdown while this other key (the caller's
    /// per-network hard limit) has no failures or attempts in flight.
    exempt_while_clean: Option<String>,
}

impl Limit {
    /// Locks the key after `max` failures. A success clears it.
    pub fn hard(key: impl Into<String>, max: u32) -> Self {
        Limit {
            key: key.into(),
            kind: Kind::Hard { max },
            exempt_while_clean: None,
        }
    }

    /// Slows the key down after `free` failures. A success does *not* clear
    /// it, so the owner signing in doesn't reset an ongoing attack's count.
    pub fn backoff(key: impl Into<String>, free: u32) -> Self {
        Limit {
            key: key.into(),
            kind: Kind::Backoff { free },
            exempt_while_clean: None,
        }
    }

    /// A network with no recent failures for this target bypasses the
    /// slowdown: an attacker keeping the slowed-down slot busy can't starve
    /// an owner signing in from somewhere new. The network spends its
    /// exemption with its first failure (checked and reserved atomically, so
    /// only one attempt per network at a time gets it), and stays bounded by
    /// its own hard limit.
    pub fn exempt_while_clean(mut self, network_key: impl Into<String>) -> Self {
        self.exempt_while_clean = Some(network_key.into());
        self
    }
}

#[derive(Debug, Clone, Copy)]
struct Entry {
    kind: Kind,
    failures: u32,
    in_flight: u32,
    window_start: Instant,
    last_failure: Option<Instant>,
    locked_until: Option<Instant>,
    next_allowed: Option<Instant>,
}

impl Entry {
    fn fresh(kind: Kind, now: Instant) -> Self {
        Entry {
            kind,
            failures: 0,
            in_flight: 0,
            window_start: now,
            last_failure: None,
            locked_until: None,
            next_allowed: None,
        }
    }

    fn is_locked(&self, now: Instant) -> bool {
        self.locked_until.is_some_and(|u| u > now)
    }

    /// Whether the failure count still applies (otherwise it starts over).
    fn counting(&self, now: Instant) -> bool {
        match self.kind {
            Kind::Hard { .. } => {
                self.locked_until.is_none() && now.duration_since(self.window_start) < WINDOW
            }
            Kind::Backoff { .. } => self
                .last_failure
                .is_some_and(|t| now.duration_since(t) < WINDOW),
        }
    }

    fn is_live(&self, now: Instant) -> bool {
        self.in_flight > 0 || self.is_locked(now) || self.counting(now)
    }

    /// Restricts anyone right now (evicting it would help an attacker).
    fn is_restricting(&self, now: Instant) -> bool {
        self.is_locked(now) || self.next_allowed.is_some_and(|t| t > now)
    }
}

fn backoff_delay(over: u32) -> Duration {
    let doublings = (over.saturating_sub(1) / 5).min(5);
    (Duration::from_secs(1) * (1u32 << doublings)).min(MAX_BACKOFF)
}

#[derive(Clone, Default)]
pub struct LoginThrottle(Arc<Mutex<HashMap<String, Entry>>>);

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
    /// of them refuses it right now (counting in-flight attempts).
    pub fn begin(&self, limits: Vec<Limit>) -> Result<Attempt, Duration> {
        self.begin_at(limits, Instant::now())
    }

    fn begin_at(&self, mut limits: Vec<Limit>, now: Instant) -> Result<Attempt, Duration> {
        let mut entries = self.0.lock().unwrap();
        // Bypass budgets spent by this attempt, reserved with it below.
        let mut bypasses = Vec::new();
        for limit in &limits {
            let Some(e) = entries.get(&limit.key).filter(|e| e.is_live(now)) else {
                continue;
            };
            match limit.kind {
                Kind::Hard { max } => {
                    if let Some(until) = e.locked_until.filter(|u| *u > now) {
                        return Err(until - now);
                    }
                    if e.failures + e.in_flight >= max {
                        return Err(IN_FLIGHT_RETRY);
                    }
                }
                Kind::Backoff { free } => {
                    if e.failures + e.in_flight < free {
                        continue;
                    }
                    let clean = limit.exempt_while_clean.as_ref().is_some_and(|k| {
                        entries
                            .get(k)
                            .filter(|n| n.is_live(now))
                            .is_none_or(|n| n.failures + n.in_flight == 0)
                    });
                    let bypass = Limit::hard(format!("{}#bypass", limit.key), BYPASS_BUDGET);
                    let budget_left = entries
                        .get(&bypass.key)
                        .filter(|b| b.is_live(now))
                        .is_none_or(|b| {
                            !b.is_locked(now) && b.failures + b.in_flight < BYPASS_BUDGET
                        });
                    if clean && budget_left {
                        bypasses.push(bypass);
                    } else {
                        if e.in_flight > 0 {
                            return Err(IN_FLIGHT_RETRY);
                        }
                        if let Some(next) = e.next_allowed.filter(|t| *t > now) {
                            return Err(next - now);
                        }
                    }
                }
            }
        }
        limits.extend(bypasses);
        let new_keys = limits
            .iter()
            .filter(|l| !entries.contains_key(&l.key))
            .count();
        if entries.len() + new_keys > MAX_ENTRIES {
            evict(&mut entries, now, new_keys);
        }
        for limit in &limits {
            let e = entries
                .entry(limit.key.clone())
                .or_insert_with(|| Entry::fresh(limit.kind, now));
            if !e.is_live(now) {
                *e = Entry::fresh(limit.kind, now);
            }
            e.in_flight += 1;
        }
        drop(entries);
        Ok(Attempt {
            throttle: self.clone(),
            limits,
            settled: false,
        })
    }

    fn settle(&self, limits: &[Limit], ok: bool, now: Instant) {
        let mut entries = self.0.lock().unwrap();
        for limit in limits {
            let e = entries
                .entry(limit.key.clone())
                .or_insert_with(|| Entry::fresh(limit.kind, now));
            e.in_flight = e.in_flight.saturating_sub(1);
            if ok {
                if let Kind::Hard { .. } = limit.kind {
                    e.failures = 0;
                    e.locked_until = None;
                }
            } else {
                if !e.is_locked(now) && !e.counting(now) {
                    // The window ran out (or a lock expired) meanwhile: start over.
                    *e = Entry {
                        in_flight: e.in_flight,
                        ..Entry::fresh(limit.kind, now)
                    };
                }
                e.failures += 1;
                e.last_failure = Some(now);
                match limit.kind {
                    Kind::Hard { max } if e.failures >= max => {
                        e.locked_until = Some(now + LOCKOUT);
                    }
                    Kind::Backoff { free } if e.failures > free => {
                        e.next_allowed = Some(now + backoff_delay(e.failures - free));
                    }
                    _ => {}
                }
            }
            let done = e.in_flight == 0 && e.failures == 0 && !e.is_restricting(now);
            if done {
                entries.remove(&limit.key);
            }
        }
    }

    fn release(&self, limits: &[Limit]) {
        let mut entries = self.0.lock().unwrap();
        for limit in limits {
            if let Some(e) = entries.get_mut(&limit.key) {
                e.in_flight = e.in_flight.saturating_sub(1);
            }
        }
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

/// Make room for `needed` new keys. Expired entries go first, then the
/// oldest entries that restrict nobody yet (a flood of junk emails lands
/// here), and active lockouts / backoffs only if nothing else is left — the
/// soonest to expire first.
fn evict(entries: &mut HashMap<String, Entry>, now: Instant, needed: usize) {
    entries.retain(|_, e| e.is_live(now));
    let target = MAX_ENTRIES.saturating_sub(needed);
    if entries.len() <= target {
        return;
    }
    // Free a tenth at a time so eviction isn't paid on every insert.
    let excess = entries.len() - target + MAX_ENTRIES / 10;
    let mut candidates: Vec<(bool, Instant, String)> = entries
        .iter()
        .filter(|(_, e)| e.in_flight == 0)
        .map(|(k, e)| {
            let restricting = e.is_restricting(now);
            let order = if restricting {
                e.locked_until.or(e.next_allowed).unwrap_or(e.window_start)
            } else {
                e.window_start
            };
            (restricting, order, k.clone())
        })
        .collect();
    candidates.sort_unstable();
    for (_, _, key) in candidates.into_iter().take(excess) {
        entries.remove(&key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hard(key: &str) -> Vec<Limit> {
        vec![Limit::hard(key, MAX_FAILURES)]
    }

    fn fail_at(t: &LoginThrottle, limits: Vec<Limit>, now: Instant) {
        t.begin_at(limits, now).unwrap().settle_at(false, now);
    }

    #[test]
    fn networks_group_nearby_addresses() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert_eq!(
            network_of(ip("203.0.113.7")),
            network_of(ip("203.0.113.250"))
        );
        assert_ne!(network_of(ip("203.0.113.7")), network_of(ip("203.0.114.7")));
        // A whole /48 (256 customer /56s) is one bucket.
        assert_eq!(
            network_of(ip("2001:db8:1:ff00::1")),
            network_of(ip("2001:db8:1:1::1"))
        );
        assert_ne!(
            network_of(ip("2001:db8:1::1")),
            network_of(ip("2001:db8:2::1"))
        );
    }

    #[test]
    fn hard_limits_lock_after_max_failures_and_unlock_after_lockout() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        for _ in 0..MAX_FAILURES {
            fail_at(&t, hard("k"), now);
        }
        assert_eq!(t.begin_at(hard("k"), now).err(), Some(LOCKOUT));
        assert!(
            t.begin_at(hard("k"), now + LOCKOUT - Duration::from_secs(1))
                .is_err()
        );
        // Unlocking starts over: one more failure doesn't re-lock.
        fail_at(&t, hard("k"), now + LOCKOUT);
        assert!(t.begin_at(hard("k"), now + LOCKOUT).is_ok());
    }

    #[test]
    fn concurrent_attempts_count_against_the_limit() {
        // N parallel guesses are all reserved before any of them fails; the
        // (MAX_FAILURES + 1)th must be refused up front.
        let t = LoginThrottle::new();
        let held: Vec<Attempt> = (0..MAX_FAILURES)
            .map(|_| t.begin(hard("k")).expect("within limit"))
            .collect();
        assert_eq!(t.begin(hard("k")).err(), Some(IN_FLIGHT_RETRY));
        for a in held {
            a.fail();
        }
        assert!(
            t.begin(hard("k"))
                .err()
                .is_some_and(|d| d > IN_FLIGHT_RETRY),
            "locked"
        );
    }

    #[test]
    fn dropping_an_attempt_releases_it_without_counting_a_failure() {
        let t = LoginThrottle::new();
        for _ in 0..10 * MAX_FAILURES {
            drop(t.begin(hard("k")).unwrap());
        }
        assert!(t.begin(hard("k")).is_ok());
    }

    #[test]
    fn backoff_slows_down_but_never_locks_out() {
        let t = LoginThrottle::new();
        let g = || vec![Limit::backoff("email", 3)];
        let mut now = Instant::now();
        for _ in 0..3 {
            fail_at(&t, g(), now);
        }
        // Still free: the 4th attempt goes through, then spacing starts.
        fail_at(&t, g(), now);
        let wait = t.begin_at(g(), now).err().expect("spaced out");
        assert_eq!(wait, Duration::from_secs(1));
        now += wait;
        // After waiting, the next attempt is allowed — whoever sends it.
        let a = t.begin_at(g(), now).expect("allowed after the delay");
        // Only one attempt at a time once over the free budget.
        assert_eq!(t.begin_at(g(), now).err(), Some(IN_FLIGHT_RETRY));
        a.settle_at(true, now);
        // Success doesn't reset the per-email count.
        fail_at(&t, g(), now);
        assert!(t.begin_at(g(), now).is_err());
        // The delay grows but is capped.
        for _ in 0..100 {
            now += MAX_BACKOFF;
            fail_at(&t, g(), now);
        }
        assert_eq!(t.begin_at(g(), now).err(), Some(MAX_BACKOFF));
        assert!(t.begin_at(g(), now + MAX_BACKOFF).is_ok());
        // Decays after a quiet window.
        let quiet = now + WINDOW;
        for _ in 0..3 {
            fail_at(&t, g(), quiet);
        }
        assert!(t.begin_at(g(), quiet).is_ok());
    }

    #[test]
    fn clean_networks_bypass_the_backoff_once() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        let limits = |net: &str| {
            vec![
                Limit::hard(format!("net:{net}"), MAX_FAILURES),
                Limit::backoff("email", 3).exempt_while_clean(format!("net:{net}")),
            ]
        };
        // Attackers on networks a..d push the email into backoff and keep
        // its slot busy.
        for net in ["a", "b", "c", "d"] {
            fail_at(&t, limits(net), now);
        }
        let busy = t.begin_at(limits("e"), now).expect("slow slot");
        assert!(t.begin_at(limits("a"), now).is_err(), "dirty network waits");
        // An owner on a clean network still gets in, at any time...
        let owner = t
            .begin_at(limits("home"), now)
            .expect("clean network exempt");
        // ...but only one attempt at a time from it.
        assert!(t.begin_at(limits("home"), now).is_err());
        owner.settle_at(false, now);
        // After a failure the network is subject to the backoff too.
        assert!(t.begin_at(limits("home"), now).is_err());
        busy.settle_at(false, now);
    }

    #[test]
    fn clean_network_bypasses_have_a_budget() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        let limits = |net: u32| {
            vec![
                Limit::hard(format!("net:{net}"), MAX_FAILURES),
                Limit::backoff("email", 3).exempt_while_clean(format!("net:{net}")),
            ]
        };
        for net in 0..4 {
            fail_at(&t, limits(net), now);
        }
        // Fresh networks get through the backoff until the budget is spent.
        let mut passed = 0;
        for net in 100..300 {
            if let Ok(a) = t.begin_at(limits(net), now) {
                a.settle_at(false, now);
                passed += 1;
            }
        }
        // The 4th setup guess (past `free`, from a clean network) spent one.
        assert_eq!(passed, BYPASS_BUDGET - 1);
        // Device-token holders use their own limit and are unaffected.
        assert!(t.begin_at(hard("device:x"), now).is_ok());
    }

    #[test]
    fn success_clears_hard_limits() {
        let t = LoginThrottle::new();
        for _ in 0..MAX_FAILURES - 1 {
            t.begin(hard("k")).unwrap().fail();
        }
        t.begin(hard("k")).unwrap().succeed();
        for _ in 0..MAX_FAILURES - 1 {
            t.begin(hard("k")).unwrap().fail();
        }
        assert!(t.begin(hard("k")).is_ok());
    }

    #[test]
    fn keys_are_independent() {
        let t = LoginThrottle::new();
        for _ in 0..MAX_FAILURES {
            t.begin(hard("a")).unwrap().fail();
        }
        assert!(t.begin(hard("a")).is_err());
        assert!(t.begin(hard("b")).is_ok());
    }

    #[test]
    fn failures_outside_the_window_are_forgotten() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        for _ in 0..MAX_FAILURES - 1 {
            fail_at(&t, hard("k"), now);
        }
        let later = now + WINDOW;
        fail_at(&t, hard("k"), later);
        assert!(t.begin_at(hard("k"), later).is_ok());
    }

    #[test]
    fn a_junk_flood_evicts_junk_before_active_lockouts() {
        let t = LoginThrottle::new();
        let now = Instant::now();
        for i in 0..100 {
            for _ in 0..MAX_FAILURES {
                fail_at(&t, hard(&format!("victim{i}")), now);
            }
        }
        for i in 0..MAX_ENTRIES + 1000 {
            let at = now + Duration::from_millis(i as u64 % 1000);
            fail_at(&t, hard(&format!("junk{i}")), at);
        }
        assert!(t.len() <= MAX_ENTRIES);
        let later = now + Duration::from_secs(2);
        for i in 0..100 {
            assert!(
                t.begin_at(hard(&format!("victim{i}")), later).is_err(),
                "lock {i} evicted"
            );
        }
    }
}
