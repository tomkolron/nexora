//! Email + password credentials: input validation and Argon2id hashing.
//!
//! The rules follow NIST SP 800-63B rather than composition rules: a minimum
//! length, a maximum (Argon2 work is per byte of input), and a block-list of
//! passwords that are guessed first. The frontends mirror these rules in
//! shared/ui/src/lib/auth.ts so users see problems before submitting; the
//! backend is the authority.

use std::sync::OnceLock;

use argon2::Argon2;
use argon2::password_hash::{
    PasswordHash, PasswordHasher, PasswordVerifier, SaltString, rand_core::OsRng,
};

pub const PASSWORD_MIN_CHARS: usize = 10;
pub const PASSWORD_MAX_CHARS: usize = 128;
pub const NAME_MAX_CHARS: usize = 80;
const EMAIL_MAX_LEN: usize = 254;
const EMAIL_LOCAL_MAX_LEN: usize = 64;

/// Passwords attackers try first. Matched case-insensitively. Anything at or
/// above the minimum length that is a trivial variation (all one character,
/// the user's email) is rejected separately.
const COMMON_PASSWORDS: &[&str] = &[
    "1234567890",
    "12345678910",
    "123456789012",
    "0123456789",
    "0987654321",
    "1q2w3e4r5t",
    "1qaz2wsx3edc",
    "qwertyuiop",
    "asdfghjkl;",
    "qwerty1234",
    "qwerty12345",
    "qwerty123456",
    "password12",
    "password123",
    "password1234",
    "passw0rd123",
    "p@ssw0rd123",
    "iloveyou123",
    "letmein123",
    "welcome123",
    "admin12345",
    "administrator",
    "abc1234567",
    "abcdefghij",
    "football123",
    "baseball123",
    "starwars123",
    "sunshine123",
    "princess123",
    "superman123",
    "trustno1234",
    "changeme123",
    "nexora1234",
    "nexora12345",
    "smarthome123",
];

/// Lower-cases and trims an email and checks it is plausibly deliverable.
/// Deliberately loose (no RFC 5322 parser): one `@`, a non-empty local part,
/// a dotted domain, no whitespace or control characters.
pub fn normalize_email(raw: &str) -> Result<String, &'static str> {
    let email = raw.trim().to_lowercase();
    if email.is_empty() {
        return Err("Enter your email address.");
    }
    if email.len() > EMAIL_MAX_LEN {
        return Err("That email address is too long.");
    }
    let invalid = "Enter a valid email address.";
    if email.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(invalid);
    }
    let (local, domain) = email.split_once('@').ok_or(invalid)?;
    if local.is_empty() || local.len() > EMAIL_LOCAL_MAX_LEN || domain.contains('@') {
        return Err(invalid);
    }
    let labels: Vec<&str> = domain.split('.').collect();
    if labels.len() < 2
        || labels
            .iter()
            .any(|l| l.is_empty() || l.starts_with('-') || l.ends_with('-'))
    {
        return Err(invalid);
    }
    Ok(email)
}

/// Checks a new password against the policy. `email` (normalized) is used to
/// reject passwords that are just the user's address.
pub fn validate_password(password: &str, email: &str) -> Result<(), &'static str> {
    let len = password.chars().count();
    if len < PASSWORD_MIN_CHARS {
        return Err("Password must be at least 10 characters.");
    }
    if len > PASSWORD_MAX_CHARS {
        return Err("Password must be at most 128 characters.");
    }
    if password.trim().is_empty() {
        return Err("Password can't be only spaces.");
    }
    if password.chars().any(|c| c.is_control()) {
        return Err("Password contains characters that aren't allowed.");
    }
    let mut chars = password.chars();
    let first = chars.next();
    if chars.all(|c| Some(c) == first) {
        return Err("Password can't be one repeated character.");
    }
    let lowered = password.to_lowercase();
    let local = email.split('@').next().unwrap_or_default();
    if lowered == email || (!local.is_empty() && lowered == local) {
        return Err("Password can't be your email address.");
    }
    if COMMON_PASSWORDS.contains(&lowered.as_str()) {
        return Err("That password is too common. Choose another.");
    }
    Ok(())
}

/// Trims a display name and checks its length.
pub fn normalize_name(raw: &str) -> Result<String, &'static str> {
    let name = raw.trim();
    if name.is_empty() {
        return Err("Enter your name.");
    }
    if name.chars().count() > NAME_MAX_CHARS {
        return Err("Name must be at most 80 characters.");
    }
    if name.chars().any(|c| c.is_control()) {
        return Err("Name contains characters that aren't allowed.");
    }
    Ok(name.to_string())
}

/// Argon2id with the crate defaults (m=19 MiB, t=2, p=1 — the OWASP baseline)
/// and a random 16-byte salt, as a self-describing PHC string. CPU-heavy: call
/// from `web::block`, not directly on the async runtime.
pub fn hash_password(password: &str) -> Result<String, String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| e.to_string())
}

/// Verifies `password` against a stored PHC string. The final digest
/// comparison is constant-time (password-hash compares with `subtle`).
///
/// With `stored == None` (unknown email, or an account without a password) a
/// fixed dummy hash is verified instead, so the response takes as long as a
/// real check and timing doesn't reveal which emails have accounts. Always
/// false in that case. Also CPU-heavy: call from `web::block`.
pub fn verify_password(password: &str, stored: Option<&str>) -> bool {
    let (phc, real) = match stored {
        Some(s) => (s, true),
        None => (dummy_hash(), false),
    };
    let Ok(parsed) = PasswordHash::new(phc) else {
        log::error!("[auth] stored password hash is not a valid PHC string");
        return false;
    };
    let ok = Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok();
    ok && real
}

fn dummy_hash() -> &'static str {
    static DUMMY: OnceLock<String> = OnceLock::new();
    DUMMY.get_or_init(|| {
        hash_password("nexora-dummy-password-for-timing").expect("hashing a constant cannot fail")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails_are_normalized() {
        assert_eq!(
            normalize_email("  Alice@Example.COM ").unwrap(),
            "alice@example.com"
        );
        assert_eq!(
            normalize_email("a.b+tag@sub.example.io").unwrap(),
            "a.b+tag@sub.example.io"
        );
    }

    #[test]
    fn malformed_emails_are_rejected() {
        for bad in [
            "",
            "   ",
            "alice",
            "alice@",
            "@example.com",
            "alice@example",
            "alice@@example.com",
            "al ice@example.com",
            "alice@example..com",
            "alice@.example.com",
            "alice@-x.com",
            "alice@exa\nmple.com",
        ] {
            assert!(normalize_email(bad).is_err(), "accepted {bad:?}");
        }
        let long_local = format!("{}@example.com", "a".repeat(65));
        assert!(normalize_email(&long_local).is_err());
        let long = format!("a@{}.com", "b".repeat(260));
        assert!(normalize_email(&long).is_err());
    }

    #[test]
    fn password_policy() {
        let email = "alice@example.com";
        assert!(validate_password("correct horse battery", email).is_ok());
        assert!(validate_password("Tr0ub4dor&3x", email).is_ok());

        assert!(validate_password("short", email).is_err());
        assert!(validate_password("123456789", email).is_err(), "9 chars");
        assert!(validate_password(&"x".repeat(129), email).is_err());
        assert!(
            validate_password(&"x".repeat(128), email).is_err(),
            "repeated char"
        );
        assert!(validate_password("          ", email).is_err());
        assert!(validate_password("aaaaaaaaaaaa", email).is_err());
        assert!(
            validate_password("Password123", email).is_err(),
            "common, case-insensitive"
        );
        assert!(validate_password("ALICE@EXAMPLE.COM", email).is_err());
        assert!(validate_password("alicealice", "alicealice@example.com").is_err());
        assert!(validate_password("tab\tinside pw", email).is_err());
        // Length counts characters, not bytes.
        assert!(validate_password("ééééééééé", email).is_err());
        assert!(validate_password("éèêëéèêëéè", email).is_ok());
    }

    #[test]
    fn names() {
        assert_eq!(normalize_name("  Alice  ").unwrap(), "Alice");
        assert!(normalize_name("   ").is_err());
        assert!(normalize_name(&"n".repeat(81)).is_err());
        assert!(normalize_name("a\u{0}b").is_err());
    }

    #[test]
    fn hash_and_verify() {
        let hash = hash_password("correct horse battery").unwrap();
        assert!(hash.starts_with("$argon2id$"), "{hash}");
        assert!(verify_password("correct horse battery", Some(&hash)));
        assert!(!verify_password("correct horse batterY", Some(&hash)));
        // Salted: the same password hashes differently each time.
        assert_ne!(hash, hash_password("correct horse battery").unwrap());
    }

    #[test]
    fn missing_or_corrupt_hash_never_verifies() {
        assert!(!verify_password("nexora-dummy-password-for-timing", None));
        assert!(!verify_password("anything", Some("not-a-phc-string")));
    }
}
