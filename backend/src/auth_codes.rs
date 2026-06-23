use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

const CODE_TTL: Duration = Duration::from_secs(60);

/// Short-lived one-time codes for the mobile OAuth callback.
/// The backend redirects to `com.nexora.app://callback?code=<uuid>` instead of
/// passing the full JWT in the URL. The mobile app calls GET /auth/exchange?code=<uuid>
/// to swap it for a session token, which invalidates the code.
#[derive(Clone)]
pub struct PendingCodes(Arc<Mutex<HashMap<String, (String, Instant)>>>);

impl PendingCodes {
    pub fn new() -> Self {
        PendingCodes(Arc::new(Mutex::new(HashMap::new())))
    }

    pub async fn insert(&self, code: String, token: String) {
        let mut map = self.0.lock().await;
        map.retain(|_, (_, ts)| ts.elapsed() < CODE_TTL);
        map.insert(code, (token, Instant::now()));
    }

    /// Consume a code — returns the token and removes it so it can't be reused.
    /// Prunes expired entries on every call so the map can't grow unboundedly.
    pub async fn consume(&self, code: &str) -> Option<String> {
        let mut map = self.0.lock().await;
        map.retain(|_, (_, ts)| ts.elapsed() < CODE_TTL);
        let (token, _) = map.remove(code)?;
        Some(token)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn insert_and_consume() {
        let codes = PendingCodes::new();
        codes.insert("code1".into(), "tok1".into()).await;
        assert_eq!(codes.consume("code1").await, Some("tok1".into()));
    }

    #[tokio::test]
    async fn single_use() {
        let codes = PendingCodes::new();
        codes.insert("code1".into(), "tok1".into()).await;
        codes.consume("code1").await;
        assert_eq!(
            codes.consume("code1").await,
            None,
            "code must not be reusable"
        );
    }

    #[tokio::test]
    async fn unknown_code_returns_none() {
        let codes = PendingCodes::new();
        assert_eq!(codes.consume("nope").await, None);
    }

    #[tokio::test]
    async fn multiple_codes_independent() {
        let codes = PendingCodes::new();
        codes.insert("a".into(), "tok-a".into()).await;
        codes.insert("b".into(), "tok-b".into()).await;
        assert_eq!(codes.consume("a").await, Some("tok-a".into()));
        assert_eq!(codes.consume("b").await, Some("tok-b".into()));
    }
}
