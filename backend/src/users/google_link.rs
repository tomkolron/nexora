//! Server-side state for connecting Google to an existing account.
//!
//! Linking must prove two things about *the same person*: they hold the
//! Nexora session, and they control the Google account. A token in the OAuth
//! URL can't prove the first (anyone can be sent that URL), so:
//!
//! 1. `POST /users/me/google/link` creates a single-use **intent** for the
//!    signed-in user and returns its id, which travels in the OAuth `state`.
//! 2. The callback consumes the intent and checks the Google email. Then:
//!    - **web**: the same browser must present the session cookie of the
//!      intent's user, and the link is made right there;
//!    - **native apps** (the flow runs in the system browser, which has no
//!      session): the callback only mints a single-use **completion** code
//!      that goes back to the app like a sign-in code, and the app finishes
//!      with `POST /users/me/google/link/complete` using its Bearer token,
//!      which must belong to the intent's user.
//!
//! So a victim who opens an attacker's link URL can never attach their Google
//! identity to the attacker's account: their browser or app holds the
//! victim's session (or none), not the attacker's.
//!
//! In memory, like `auth_codes`: losing pending links on restart only means
//! pressing "Connect" again.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const INTENT_TTL: Duration = Duration::from_secs(10 * 60);
const COMPLETION_TTL: Duration = Duration::from_secs(5 * 60);
/// Prefix that tells the app's code handler a code finishes a link rather
/// than signs in (it shares the `code` parameter with sign-in codes).
pub const COMPLETION_PREFIX: &str = "link-";

#[derive(Debug, Clone, PartialEq)]
pub struct Completion {
    pub user_id: String,
    pub picture: Option<String>,
}

#[derive(Default)]
struct State {
    /// intent id -> (user id, created)
    intents: HashMap<String, (String, Instant)>,
    /// completion code -> (completion, created)
    completions: HashMap<String, (Completion, Instant)>,
}

#[derive(Clone, Default)]
pub struct GoogleLinks(Arc<Mutex<State>>);

impl GoogleLinks {
    pub fn new() -> Self {
        Self::default()
    }

    /// A new intent for `user_id`, replacing any earlier one of theirs (so
    /// the map holds at most one per user).
    pub fn create_intent(&self, user_id: &str) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let mut s = self.0.lock().unwrap();
        s.intents
            .retain(|_, (uid, at)| uid != user_id && at.elapsed() < INTENT_TTL);
        s.intents
            .insert(id.clone(), (user_id.to_string(), Instant::now()));
        id
    }

    pub fn intent_exists(&self, id: &str) -> bool {
        let s = self.0.lock().unwrap();
        s.intents
            .get(id)
            .is_some_and(|(_, at)| at.elapsed() < INTENT_TTL)
    }

    /// Consume an intent: the user id it was made for, once.
    pub fn take_intent(&self, id: &str) -> Option<String> {
        let mut s = self.0.lock().unwrap();
        let (uid, at) = s.intents.remove(id)?;
        (at.elapsed() < INTENT_TTL).then_some(uid)
    }

    /// A single-use code the native app redeems to finish the link.
    pub fn create_completion(&self, completion: Completion) -> String {
        let code = format!("{COMPLETION_PREFIX}{}", uuid::Uuid::new_v4());
        let mut s = self.0.lock().unwrap();
        s.completions
            .retain(|_, (_, at)| at.elapsed() < COMPLETION_TTL);
        s.completions
            .insert(code.clone(), (completion, Instant::now()));
        code
    }

    pub fn take_completion(&self, code: &str) -> Option<Completion> {
        let mut s = self.0.lock().unwrap();
        let (c, at) = s.completions.remove(code)?;
        (at.elapsed() < COMPLETION_TTL).then_some(c)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intents_are_single_use_and_one_per_user() {
        let links = GoogleLinks::new();
        let first = links.create_intent("u1");
        let second = links.create_intent("u1");
        let other = links.create_intent("u2");
        assert!(!links.intent_exists(&first), "replaced by the newer intent");
        assert!(links.intent_exists(&second));
        assert_eq!(links.take_intent(&second).as_deref(), Some("u1"));
        assert_eq!(links.take_intent(&second), None, "reused");
        assert_eq!(links.take_intent(&other).as_deref(), Some("u2"));
        assert_eq!(links.take_intent("made-up"), None);
    }

    #[test]
    fn completions_are_single_use() {
        let links = GoogleLinks::new();
        let c = Completion {
            user_id: "u1".into(),
            picture: None,
        };
        let code = links.create_completion(c.clone());
        assert!(code.starts_with(COMPLETION_PREFIX));
        assert_eq!(links.take_completion(&code), Some(c));
        assert_eq!(links.take_completion(&code), None);
    }
}
