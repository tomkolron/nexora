pub mod db;
pub mod models;
pub mod sidecar;
pub mod web;

pub use web::{
    assign_device_room_api, create_integration_api, delete_integration_api,
    list_all_integration_devices_api, list_integration_devices_api, list_integrations_api,
    list_plugins_api, list_room_integration_devices_api, reorder_room_integration_devices_api,
    send_device_command_api, sync_integration_api,
};

use crate::db::DbPool;

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

const POLL_INTERVAL: Duration = Duration::from_secs(30);
/// Integrations polled at the same time. Each poll is mostly waiting on a
/// third-party API, so one slow or dead hub must not hold up everyone else's.
const MAX_CONCURRENT_POLLS: usize = 8;
const MAX_BACKOFF: Duration = Duration::from_secs(15 * 60);

/// Delay before retrying an integration that has failed `failures` times in a
/// row: 30 s, 1 min, 2 min, … capped at 15 min.
pub fn backoff_delay(failures: u32) -> Duration {
    let factor = 1u32 << failures.saturating_sub(1).min(10);
    (POLL_INTERVAL * factor).min(MAX_BACKOFF)
}

/// Per-integration failure streaks, so a broken integration is retried less
/// and less often instead of costing every cycle its full timeout.
#[derive(Default)]
pub struct Backoff {
    entries: HashMap<String, (u32, Instant)>,
}

/// The poller's backoff, shared so a successful manual Sync (or a fresh
/// connect) puts a backed-off integration straight back on the normal poll
/// interval instead of leaving it stale for up to MAX_BACKOFF.
static BACKOFF: LazyLock<Mutex<Backoff>> = LazyLock::new(Default::default);

fn lock(backoff: &Mutex<Backoff>) -> std::sync::MutexGuard<'_, Backoff> {
    backoff.lock().unwrap_or_else(|e| e.into_inner())
}

/// Clears `id`'s failure streak so the poller polls it again on the next cycle.
fn mark_healthy(id: &str) {
    lock(&BACKOFF).record(id, true, Instant::now());
}

impl Backoff {
    pub fn is_due(&self, id: &str, now: Instant) -> bool {
        self.entries.get(id).is_none_or(|(_, next)| now >= *next)
    }

    pub fn record(&mut self, id: &str, ok: bool, now: Instant) {
        if ok {
            self.entries.remove(id);
        } else {
            let failures = self.entries.get(id).map_or(0, |(n, _)| *n) + 1;
            self.entries
                .insert(id.to_string(), (failures, now + backoff_delay(failures)));
        }
    }
}

/// Polls every due integration concurrently (at most MAX_CONCURRENT_POLLS at
/// a time) and records the outcomes in `backoff`. `poll` returns whether the
/// integration answered.
pub async fn run_cycle<T, F, Fut>(items: Vec<(String, T)>, backoff: &Mutex<Backoff>, poll: F)
where
    T: Send + 'static,
    F: Fn(T) -> Fut,
    Fut: std::future::Future<Output = bool> + Send + 'static,
{
    let now = Instant::now();
    let permits = Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_POLLS));
    let mut set = tokio::task::JoinSet::new();
    let due: Vec<(String, T)> = {
        let b = lock(backoff);
        items
            .into_iter()
            .filter(|(id, _)| b.is_due(id, now))
            .collect()
    };
    for (id, item) in due {
        let permits = permits.clone();
        let fut = poll(item);
        set.spawn(async move {
            let _permit = permits.acquire_owned().await.expect("semaphore closed");
            (id, fut.await)
        });
    }
    while let Some(res) = set.join_next().await {
        if let Ok((id, ok)) = res {
            lock(backoff).record(&id, ok, Instant::now());
        }
    }
}

/// Spawn a background task that polls all integrations via the sidecar every 30 s.
pub fn start_polling(pool: DbPool) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(POLL_INTERVAL).await;
            // Check out a connection only long enough to load the integration list,
            // then release it before entering the async sidecar polls.
            let integrations = match pool.get() {
                Ok(mut c) => match db::get_all_integrations(&mut c) {
                    Ok(v) => v,
                    Err(_) => continue,
                },
                Err(_) => continue,
            };
            let items = integrations
                .into_iter()
                .map(|i| (i.id.clone(), i))
                .collect();
            let pool = pool.clone();
            run_cycle(items, &BACKOFF, move |integration| {
                let pool = pool.clone();
                async move {
                    let cfg: serde_json::Value =
                        serde_json::from_str(&integration.config).unwrap_or_default();
                    sync_integration(&pool, &integration.id, &integration.kind, &cfg)
                        .await
                        .is_ok()
                }
            })
            .await;
        }
    });
}

/// Discovers an integration's devices through the sidecar, upserts them, caches
/// their state and records the outcome in the integration's status/error. Used
/// by the poller, the manual "Sync" button and right after connecting, so a new
/// integration shows its devices immediately instead of after the next poll.
///
/// No DB connection is held across a sidecar await.
pub async fn sync_integration(
    pool: &DbPool,
    integration_id: &str,
    kind: &str,
    config: &serde_json::Value,
) -> Result<usize, String> {
    let devices = match sidecar::list_devices(kind, config).await {
        Ok(d) => d,
        Err(e) => {
            log::warn!("[integration:{kind}] sync failed for {integration_id}: {e}");
            if let Ok(mut conn) = pool.get() {
                db::set_integration_status(&mut conn, integration_id, "error", Some(&e)).ok();
            }
            return Err(e);
        }
    };

    let device_ids: Vec<String> = devices.iter().map(|d| d.external_id.clone()).collect();

    // Write device list to DB, then release the connection before the next await.
    if let Ok(mut conn) = pool.get() {
        db::set_integration_status(&mut conn, integration_id, "connected", None).ok();
        for dev in &devices {
            db::upsert_integration_device(
                &mut conn,
                integration_id,
                &dev.external_id,
                &dev.name,
                &dev.device_type,
            )
            .ok();
        }
    }

    mark_healthy(integration_id);

    // Second sidecar call — connection released before this await. A failed
    // state fetch keeps the devices; their state just refreshes on the next poll.
    match sidecar::get_states(kind, config, &device_ids).await {
        Ok(states) => {
            if let Ok(mut conn) = pool.get() {
                for (external_id, state) in &states {
                    db::set_device_state(&mut conn, integration_id, external_id, state).ok();
                }
            }
        }
        Err(e) => {
            log::warn!("[integration:{kind}] state fetch failed for {integration_id}: {e}");
        }
    }
    Ok(devices.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_successful_sync_clears_the_pollers_backoff() {
        let now = Instant::now();
        lock(&BACKOFF).record("manual-sync", false, now);
        lock(&BACKOFF).record("manual-sync", false, now);
        assert!(!lock(&BACKOFF).is_due("manual-sync", now));
        mark_healthy("manual-sync");
        assert!(lock(&BACKOFF).is_due("manual-sync", now));
    }

    #[test]
    fn backoff_doubles_and_caps() {
        assert_eq!(backoff_delay(1), Duration::from_secs(30));
        assert_eq!(backoff_delay(2), Duration::from_secs(60));
        assert_eq!(backoff_delay(3), Duration::from_secs(120));
        assert_eq!(backoff_delay(10), MAX_BACKOFF);
        assert_eq!(backoff_delay(1000), MAX_BACKOFF);
    }

    #[tokio::test]
    async fn one_slow_integration_does_not_delay_the_others() {
        let backoff = Mutex::new(Backoff::default());
        let items: Vec<(String, u64)> = (0..8)
            .map(|i| (format!("i{i}"), if i == 0 { 1500 } else { 200 }))
            .collect();
        let started = Instant::now();
        run_cycle(items, &backoff, |ms| async move {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            true
        })
        .await;
        // Serially this would take 1.5 s + 7 × 0.2 s = 2.9 s.
        assert!(
            started.elapsed() < Duration::from_millis(2000),
            "took {:?}",
            started.elapsed()
        );
    }

    async fn cycle(backoff: &Mutex<Backoff>, polled: Arc<std::sync::Mutex<Vec<String>>>) {
        let items = vec![("dead".to_string(), false), ("ok".to_string(), true)];
        run_cycle(items, backoff, move |ok| {
            let polled = polled.clone();
            async move {
                polled
                    .lock()
                    .unwrap()
                    .push(if ok { "ok" } else { "dead" }.to_string());
                ok
            }
        })
        .await;
    }

    #[tokio::test]
    async fn a_failing_integration_is_skipped_until_its_backoff_expires() {
        let backoff = Mutex::new(Backoff::default());
        let polled = Arc::new(std::sync::Mutex::new(Vec::new()));
        cycle(&backoff, polled.clone()).await;
        cycle(&backoff, polled.clone()).await;
        // First cycle polls both; the second skips the one that just failed.
        let mut seen = polled.lock().unwrap().clone();
        seen.sort();
        assert_eq!(seen, vec!["dead", "ok", "ok"]);
        let backoff = backoff.into_inner().unwrap();
        assert!(!backoff.is_due("dead", Instant::now()));
        assert!(backoff.is_due("dead", Instant::now() + Duration::from_secs(31)));
        assert!(backoff.is_due("ok", Instant::now()));
    }
}
