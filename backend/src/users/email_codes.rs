//! Six-digit codes emailed to prove someone owns an address.
//!
//! Only the newest code for an (email, purpose) works; asking for a new one
//! retires the old. A code expires after `CODE_TTL_SECS` and dies after
//! `MAX_ATTEMPTS` wrong guesses, so guessing one blind succeeds with odds of
//! 5 in a million per code. Sending is rate-limited per address
//! (`RESEND_AFTER_SECS`, `MAX_PER_HOUR`), on top of the per-IP limit on /auth.

use chrono::{Duration, NaiveDateTime, Utc};
use diesel::prelude::*;
use hmac::{Hmac, Mac};
use rand::Rng;
use sha2::Sha256;

use crate::schema::email_codes;

pub const CODE_TTL_SECS: i64 = 10 * 60;
pub const MAX_ATTEMPTS: i32 = 5;
pub const RESEND_AFTER_SECS: i64 = 60;
pub const MAX_PER_HOUR: i64 = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    Signup,
    PasswordReset,
    /// The second step of a password sign-in from a device that isn't trusted.
    Login,
}

impl Purpose {
    fn as_str(self) -> &'static str {
        match self {
            Purpose::Signup => "signup",
            Purpose::PasswordReset => "password_reset",
            Purpose::Login => "login",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Issued {
    /// The new code, to email.
    Code(String),
    /// Too soon after the last code, or too many this hour.
    RetryAfter(std::time::Duration),
}

#[derive(Insertable)]
#[diesel(table_name = email_codes)]
struct NewCode<'a> {
    id: String,
    email: &'a str,
    purpose: &'a str,
    code_hash: String,
    attempts: i32,
    created_at: NaiveDateTime,
    expires_at: NaiveDateTime,
}

/// Keyed so a database leak doesn't give away live codes (a bare hash of a
/// six-digit number is reversed instantly).
fn hash_code(email: &str, purpose: Purpose, code: &str) -> String {
    let secret = std::env::var("SESSION_SECRET_KEY").expect("SESSION_SECRET_KEY must be set");
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key");
    mac.update(format!("email-code|{}|{email}|{code}", purpose.as_str()).as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Issues a new code for `email` (already normalized) unless rate-limited.
pub fn issue(conn: &mut SqliteConnection, email: &str, purpose: Purpose) -> QueryResult<Issued> {
    let now = Utc::now().naive_utc();
    conn.immediate_transaction(|conn| {
        prune(conn)?;
        let recent: Vec<(NaiveDateTime, Option<NaiveDateTime>)> = email_codes::table
            .filter(email_codes::email.eq(email))
            .filter(email_codes::purpose.eq(purpose.as_str()))
            .filter(email_codes::created_at.gt(now - Duration::hours(1)))
            .select((email_codes::created_at, email_codes::consumed_at))
            .order(email_codes::created_at.desc())
            .load(conn)?;
        // Spacing only while the last code is still waiting to be used: once
        // it's used, the next sign-in rightly needs a new one.
        if let Some((last, None)) = recent.first() {
            let wait = RESEND_AFTER_SECS - (now - *last).num_seconds();
            if wait > 0 {
                return Ok(Issued::RetryAfter(std::time::Duration::from_secs(wait as u64)));
            }
        }
        if recent.len() as i64 >= MAX_PER_HOUR {
            // The oldest of this hour's codes ages out first.
            let (oldest, _) = *recent.last().expect("non-empty");
            let wait = (oldest + Duration::hours(1) - now).num_seconds().max(1);
            return Ok(Issued::RetryAfter(std::time::Duration::from_secs(wait as u64)));
        }

        // Retire any earlier code: only the newest one works.
        diesel::update(
            email_codes::table
                .filter(email_codes::email.eq(email))
                .filter(email_codes::purpose.eq(purpose.as_str()))
                .filter(email_codes::consumed_at.is_null()),
        )
        .set(email_codes::consumed_at.eq(Some(now)))
        .execute(conn)?;

        let code = format!("{:06}", rand::thread_rng().gen_range(0..1_000_000));
        diesel::insert_into(email_codes::table)
            .values(NewCode {
                id: uuid::Uuid::new_v4().to_string(),
                email,
                purpose: purpose.as_str(),
                code_hash: hash_code(email, purpose, &code),
                attempts: 0,
                created_at: now,
                expires_at: now + Duration::seconds(CODE_TTL_SECS),
            })
            .execute(conn)?;
        Ok(Issued::Code(code))
    })
}

/// Whether `email` has a code for `purpose` that can still be used.
pub fn has_live_code(conn: &mut SqliteConnection, email: &str, purpose: Purpose) -> QueryResult<bool> {
    let now = Utc::now().naive_utc();
    let n: i64 = email_codes::table
        .filter(email_codes::email.eq(email))
        .filter(email_codes::purpose.eq(purpose.as_str()))
        .filter(email_codes::consumed_at.is_null())
        .filter(email_codes::expires_at.gt(now))
        .filter(email_codes::attempts.lt(MAX_ATTEMPTS))
        .count()
        .get_result(conn)?;
    Ok(n > 0)
}

/// Checks `code` against the live code for `email`, using it up on a match.
/// A miss counts against the code's attempts. Returns whether it matched.
pub fn redeem(
    conn: &mut SqliteConnection,
    email: &str,
    purpose: Purpose,
    code: &str,
) -> QueryResult<bool> {
    let code = code.trim();
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(false);
    }
    let now = Utc::now().naive_utc();
    conn.immediate_transaction(|conn| {
        let live: Option<(String, String, i32)> = email_codes::table
            .filter(email_codes::email.eq(email))
            .filter(email_codes::purpose.eq(purpose.as_str()))
            .filter(email_codes::consumed_at.is_null())
            .filter(email_codes::expires_at.gt(now))
            .filter(email_codes::attempts.lt(MAX_ATTEMPTS))
            .select((email_codes::id, email_codes::code_hash, email_codes::attempts))
            .order(email_codes::created_at.desc())
            .first(conn)
            .optional()?;
        let Some((id, stored, _)) = live else {
            return Ok(false);
        };
        let target = email_codes::table.filter(email_codes::id.eq(&id));
        if constant_time_eq(stored.as_bytes(), hash_code(email, purpose, code).as_bytes()) {
            diesel::update(target)
                .set(email_codes::consumed_at.eq(Some(now)))
                .execute(conn)?;
            Ok(true)
        } else {
            diesel::update(target)
                .set(email_codes::attempts.eq(email_codes::attempts + 1))
                .execute(conn)?;
            Ok(false)
        }
    })
}

/// Drops codes old enough to no longer be usable or count against a limit.
fn prune(conn: &mut SqliteConnection) -> QueryResult<usize> {
    let cutoff = Utc::now().naive_utc() - Duration::hours(1);
    diesel::delete(email_codes::table.filter(email_codes::created_at.lt(cutoff))).execute(conn)
}
