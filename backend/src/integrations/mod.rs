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

/// Spawn a background task that polls all integrations via the sidecar every 30 s.
pub fn start_polling(pool: DbPool) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(tokio::time::Duration::from_secs(30)).await;
            // Check out a connection only long enough to load the integration list,
            // then release it before entering the async sidecar poll loop.
            let integrations = match pool.get() {
                Ok(mut c) => match db::get_all_integrations(&mut c) {
                    Ok(v) => v,
                    Err(_) => continue,
                },
                Err(_) => continue,
            };
            for integration in integrations {
                let cfg: serde_json::Value =
                    serde_json::from_str(&integration.config).unwrap_or_default();
                poll_integration(&pool, &integration.id, &integration.kind, &cfg).await;
            }
        }
    });
}

async fn poll_integration(
    pool: &DbPool,
    integration_id: &str,
    kind: &str,
    config: &serde_json::Value,
) {
    // Sidecar call — no DB connection held during the await.
    let devices = match sidecar::list_devices(kind, config).await {
        Ok(d) => d,
        Err(e) => {
            log::warn!("[integration:{kind}] poll failed for {integration_id}: {e}");
            if let Ok(mut conn) = pool.get() {
                db::set_integration_status(&mut conn, integration_id, "error", Some(&e)).ok();
            }
            return;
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

    // Second sidecar call — connection released before this await.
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
}
