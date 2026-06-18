use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

const CODE_TTL: Duration = Duration::from_secs(60);

/// Short-lived one-time codes for the mobile OAuth callback.
/// The backend redirects to `com.nexora.app://callback?code=<uuid>` instead of
/// passing the full JWT in the URL. The mobile app immediately exchanges the code
/// for a session token via `GET /auth/exchange?code=<uuid>`, which invalidates it.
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
    pub async fn consume(&self, code: &str) -> Option<String> {
        let mut map = self.0.lock().await;
        let entry = map.remove(code)?;
        if entry.1.elapsed() < CODE_TTL {
            Some(entry.0)
        } else {
            None // expired
        }
    }
}
