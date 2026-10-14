use actix_cors::Cors;
use actix_governor::{Governor, GovernorConfigBuilder};
use actix_web::{App, HttpResponse, HttpServer, http, web};
use rumqttc::{AsyncClient, Event, MqttOptions, Packet, QoS, TlsConfiguration, Transport};

use crate::auth_codes::PendingCodes;
use crate::commands::{
    create_command_api, delete_command_api, list_commands_api, update_command_api,
};
use crate::db::{DbPool, build_pool, run_migrations};
use crate::devices::{
    control_led_api, get_readings_api, insert_sensor_reading, mqtt_acl_api, mqtt_auth_api,
    mqtt_superuser_api, upsert_device_state,
};
use crate::integrations::{
    assign_device_room_api, create_integration_api, delete_integration_api,
    list_all_integration_devices_api, list_integration_devices_api, list_integrations_api,
    list_plugins_api, list_room_integration_devices_api, reorder_room_integration_devices_api,
    send_device_command_api, sync_integration_api,
};
use crate::ota::{
    boards_api, build_firmware_api, download_firmware_api, get_sketch_api, merge_preview_api,
    ota_status_api, save_sketch_api, sketch_settings_api, trigger_ota_api, upload_firmware_api,
};
use crate::templates::{
    create_component_api, create_device_api, create_template_api, decommission_device_api,
    delete_component_api, delete_device_api, delete_template_api, get_device_api, get_template_api,
    list_devices_api, list_templates_api, reorder_templates_api, update_component_api,
    update_device_api, update_template_api,
};
use crate::presence::{
    get_presence_api, pair_api, pick_api, refresh_api, save_automation_api, sweep_api, unpair_api,
};
use crate::sync::web::{changes_api, push_api, snapshot_api};
use crate::users::{
    dev_login, dev_login_enabled, dev_login_status, exchange_code, get_user_api,
    google_auth_callback, google_auth_start, signout,
};

async fn health(pool: web::Data<DbPool>) -> HttpResponse {
    // Verify DB connectivity: try to get a connection from the pool.
    let db_ok = pool.get().is_ok();
    let status = if db_ok { "ok" } else { "degraded" };
    let body = serde_json::json!({
        "status": status,
        "db": if db_ok { "connected" } else { "error" },
    });
    if db_ok {
        HttpResponse::Ok().json(body)
    } else {
        HttpResponse::ServiceUnavailable().json(body)
    }
}

pub async fn start_server(host: &str, port: u16) -> std::io::Result<()> {
    let pool = build_pool();
    run_migrations(&pool);

    if std::env::var("NEXORA_ENCRYPTION_KEY").is_err() {
        log::warn!(
            "[crypto] NEXORA_ENCRYPTION_KEY not set — integration credentials will be stored in plaintext"
        );
    }

    if dev_login_enabled() {
        log::warn!(
            "[auth] NEXORA_DEV_LOGIN is enabled — POST /auth/dev-login grants a session for ANY email. Dev/demo only, never enable this on a public deployment."
        );
    }

    let pending_codes = web::Data::new(PendingCodes::new());

    // Rate limit: max ~10 requests/minute per IP on auth endpoints.
    let auth_governor = GovernorConfigBuilder::default()
        .seconds_per_request(6) // 1 req/6 s = 10/min sustained
        .burst_size(5)
        .finish()
        .unwrap();

    // ── MQTT client ───────────────────────────────────────────────────────────
    let mqtt_host = std::env::var("MQTT_HOST").unwrap_or_else(|_| "localhost".to_string());
    let mqtt_port: u16 = std::env::var("MQTT_PORT")
        .unwrap_or_else(|_| "1883".to_string())
        .parse()
        .unwrap_or(1883);
    let mqtt_user = std::env::var("MQTT_USER").unwrap_or_else(|_| "homeuser".to_string());
    let mqtt_pass = std::env::var("MQTT_PASSWORD").expect("MQTT_PASSWORD must be set");

    let client_id =
        std::env::var("MQTT_CLIENT_ID").unwrap_or_else(|_| "nexora-backend".to_string());
    let mut mqtt_options = MqttOptions::new(client_id, &mqtt_host, mqtt_port);
    mqtt_options.set_credentials(mqtt_user, mqtt_pass);
    mqtt_options.set_keep_alive(std::time::Duration::from_secs(30));
    // MQTT_TLS=true lets a locally-run backend reach the prod broker over 8883.
    if std::env::var("MQTT_TLS")
        .map(|v| v == "true")
        .unwrap_or(false)
    {
        mqtt_options.set_transport(Transport::Tls(TlsConfiguration::Native));
    }

    let (mqtt_client, mut eventloop) = AsyncClient::new(mqtt_options, 10);
    let subscriber = mqtt_client.clone();
    let pool_for_mqtt = pool.clone();

    // Correlates probe replies with the tasks waiting on them. Shared between
    // the event loop (which receives) and the probing tasks (which wait).
    let probe_registry = std::sync::Arc::new(crate::presence::ProbeRegistry::new());
    let registry_for_mqtt = probe_registry.clone();

    tokio::spawn(async move {
        loop {
            match eventloop.poll().await {
                Ok(Event::Incoming(Packet::ConnAck(_))) => {
                    subscriber.subscribe("home/#", QoS::AtMostOnce).await.ok();
                }
                Ok(Event::Incoming(Packet::Publish(msg))) => {
                    let parts: Vec<&str> = msg.topic.splitn(5, '/').collect();
                    if parts.len() == 5 && parts[0] == "home" && parts[2] == "devices" {
                        let user_id = parts[1];
                        let device_id = parts[3];
                        let suffix = parts[4];
                        let payload = std::str::from_utf8(&msg.payload).unwrap_or("").trim();

                        // The whole probe namespace is transient correlation
                        // traffic, not device state. It has to be routed before
                        // the generic handling below, which would otherwise
                        // persist every message as "<device>/probe/...". The
                        // subscription is "home/#", so that includes the
                        // commands this process publishes itself — one row per
                        // node per poll, rewritten every cycle, forever.
                        if let Some(kind) = suffix.strip_prefix("probe/") {
                            if kind == "reply" {
                                match serde_json::from_str::<nexora_types::presence::ProbeReply>(
                                    payload,
                                ) {
                                    Ok(reply) => registry_for_mqtt.deliver(reply),
                                    Err(e) => log::warn!(
                                        "[probe] unparseable reply from {device_id}: {e}"
                                    ),
                                }
                            }
                            continue;
                        }

                        if let Ok(mut conn) = pool_for_mqtt.get() {
                            // OTA reports (fw / ota/status) feed device_firmware + ota_events.
                            match crate::ota::db::record_report(
                                &mut conn, user_id, device_id, suffix, payload,
                            ) {
                                Ok(true) => {}
                                _ => {
                                    if suffix == "log" {
                                        log::debug!("[device] {device_id}: {payload}");
                                    } else if suffix != "status"
                                        && suffix != "pong"
                                        && !suffix.starts_with("bridge/")
                                        && !payload.is_empty()
                                    {
                                        let key = format!("{}/{}", device_id, suffix);
                                        upsert_device_state(&mut conn, user_id, &key, payload).ok();
                                        if let Ok(val) = payload.parse::<f64>() {
                                            insert_sensor_reading(
                                                &mut conn, user_id, device_id, suffix, val,
                                            )
                                            .ok();
                                        }
                                    }
                                }
                            }
                            // Auto-trigger OTA when device comes online and a newer build is waiting.
                            if suffix == "status" && payload == "online" {
                                if let Ok(Some(build)) =
                                    crate::ota::db::latest_success_build(&mut conn, device_id)
                                {
                                    let artifact_ok = build
                                        .artifact_path
                                        .as_deref()
                                        .map(|p| std::path::Path::new(p).exists())
                                        .unwrap_or(false);
                                    if !artifact_ok {
                                        log::warn!(
                                            "[ota] auto-trigger skipped: artifact missing on disk for build={} device={}",
                                            build.id,
                                            device_id
                                        );
                                    } else {
                                        let fw = crate::ota::db::get_device_firmware(
                                            &mut conn, device_id,
                                        )
                                        .ok()
                                        .flatten();
                                        let current = fw
                                            .as_ref()
                                            .and_then(|f| f.current_version.as_deref())
                                            .unwrap_or("");
                                        if current != build.version {
                                            let base_url =
                                                std::env::var("NEXORA_FIRMWARE_BASE_URL")
                                                    .unwrap_or_else(|_| {
                                                        "https://127.0.0.1:8443".to_string()
                                                    });
                                            let dl_token =
                                                crate::tokens::create_download_token(&build.id);
                                            let url = format!(
                                                "{}/firmware/{}/binary?token={}",
                                                base_url.trim_end_matches('/'),
                                                build.id,
                                                dl_token
                                            );
                                            let expires = chrono::Utc::now().timestamp() + 3600;
                                            let manifest = serde_json::json!({
                                                "build_id": build.id, "version": build.version, "url": url,
                                                "sha256": build.sha256, "size": build.size, "signature": "", "expires": expires,
                                            });
                                            let topic = format!(
                                                "home/{}/devices/{}/ota/cmd",
                                                user_id, device_id
                                            );
                                            subscriber
                                                .publish(
                                                    &topic,
                                                    QoS::AtLeastOnce,
                                                    false,
                                                    manifest.to_string().as_bytes().to_vec(),
                                                )
                                                .await
                                                .ok();
                                            crate::ota::db::set_target(
                                                &mut conn,
                                                device_id,
                                                &build.version,
                                            )
                                            .ok();
                                            log::info!(
                                                "[ota] auto-triggered v{} → device={}",
                                                build.version,
                                                device_id
                                            );
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                Ok(_) => {}
                Err(e) => {
                    log::error!("MQTT event loop error: {}", e);
                    tokio::time::sleep(tokio::time::Duration::from_secs(5)).await;
                }
            }
        }
    });

    // Start background integration polling (every 30 s)
    crate::integrations::start_polling(pool.clone());

    // Presence detection. Only subjects whose automation is switched on get a
    // polling task, so this is inert until the user enables it.
    let presence_cfg = crate::presence::PresenceConfig::from_env();
    crate::presence::start(
        pool.clone(),
        crate::presence::Prober::new(mqtt_client.clone(), probe_registry.clone()),
        mqtt_client.clone(),
        presence_cfg,
    );

    let prober = web::Data::new(crate::presence::Prober::new(
        mqtt_client.clone(),
        probe_registry.clone(),
    ));
    let presence_config = web::Data::new(crate::presence::PresenceConfig::from_env());
    let mqtt_data = web::Data::new(mqtt_client);

    log::info!("Starting Nexora API at http://{}:{}", host, port);

    HttpServer::new(move || {
        let auth_governor = auth_governor.clone();
        let frontend_url = std::env::var("FRONTEND_URL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "http://localhost:3000".to_string());

        let cors = Cors::default()
            .allowed_origin(&frontend_url)
            .allowed_origin("http://localhost:3000")
            .allowed_origin("http://localhost:1420")
            .allowed_origin("capacitor://localhost")
            .allowed_origin("tauri://localhost")
            .allowed_origin("http://tauri.localhost")
            .allowed_origin("https://localhost")
            .allowed_origin("http://localhost")
            .allowed_methods(vec!["GET", "POST", "PUT", "DELETE", "OPTIONS"])
            .allowed_headers(vec![
                http::header::AUTHORIZATION,
                http::header::ACCEPT,
                http::header::CONTENT_TYPE,
            ])
            .supports_credentials()
            .max_age(3600);

        App::new()
            .wrap(cors)
            .app_data(web::Data::new(pool.clone()))
            .app_data(mqtt_data.clone())
            .app_data(prober.clone())
            .app_data(presence_config.clone())
            .app_data(pending_codes.clone())
            .app_data(web::PayloadConfig::new(16 * 1024 * 1024)) // firmware uploads (~1MB)
            .route("/health", web::get().to(health))
            // /exchange sits outside /auth so actix-web's scope router doesn't
            // swallow it. The UUID code is single-use and unguessable, so no
            // rate-limiter is needed.
            .route("/exchange", web::get().to(exchange_code))
            // Dev/demo login. Registered before the /auth scope so it matches
            // ahead of it and stays outside the OAuth rate limiter — reloading
            // the login page in a demo shouldn't 429 the form out of existence.
            // The handlers 404 unless NEXORA_DEV_LOGIN is set.
            .route("/auth/dev-login", web::get().to(dev_login_status))
            .route("/auth/dev-login", web::post().to(dev_login))
            // Auth — rate-limited (OAuth initiation and callback only)
            .service(
                web::scope("/auth")
                    .wrap(Governor::new(&auth_governor))
                    .route("/google", web::get().to(google_auth_start))
                    .route("/google/login", web::get().to(google_auth_start))
                    .route("/google/signup", web::get().to(google_auth_start))
                    .route("/google/callback", web::get().to(google_auth_callback))
                    .route("/signout", web::get().to(signout)),
            )
            // Users
            .route("/users/me", web::get().to(get_user_api))
            .route("/devices/led", web::post().to(control_led_api))
            // Templates
            .route("/templates", web::get().to(list_templates_api))
            .route("/templates", web::post().to(create_template_api))
            .route("/templates/reorder", web::put().to(reorder_templates_api))
            .route("/templates/{id}", web::get().to(get_template_api))
            .route("/templates/{id}", web::put().to(update_template_api))
            .route("/templates/{id}", web::delete().to(delete_template_api))
            .route(
                "/templates/{id}/components",
                web::post().to(create_component_api),
            )
            // Components
            .route("/components/{id}", web::put().to(update_component_api))
            .route("/components/{id}", web::delete().to(delete_component_api))
            // Managed devices
            .route("/devices", web::get().to(list_devices_api))
            .route("/devices", web::post().to(create_device_api))
            .route("/devices/{id}", web::get().to(get_device_api))
            .route("/devices/{id}", web::put().to(update_device_api))
            .route("/devices/{id}", web::delete().to(delete_device_api))
            .route(
                "/devices/{id}/decommission",
                web::post().to(decommission_device_api),
            )
            .route("/devices/{id}/readings", web::get().to(get_readings_api))
            // OTA
            .route(
                "/devices/{id}/ota/build",
                web::post().to(build_firmware_api),
            )
            .route(
                "/devices/{id}/ota/upload",
                web::post().to(upload_firmware_api),
            )
            .route("/devices/{id}/ota", web::post().to(trigger_ota_api))
            .route("/devices/{id}/ota", web::get().to(ota_status_api))
            .route(
                "/firmware/{build_id}/binary",
                web::get().to(download_firmware_api),
            )
            // Editable sketch + board registry
            .route("/devices/{id}/sketch", web::get().to(get_sketch_api))
            .route("/devices/{id}/sketch", web::put().to(save_sketch_api))
            .route(
                "/devices/{id}/sketch/merge-preview",
                web::post().to(merge_preview_api),
            )
            .route(
                "/devices/{id}/sketch/settings",
                web::post().to(sketch_settings_api),
            )
            .route("/boards", web::get().to(boards_api))
            // Commands (cross-room scenes)
            .route("/commands", web::get().to(list_commands_api))
            .route("/commands", web::post().to(create_command_api))
            .route("/commands/{id}", web::put().to(update_command_api))
            .route("/commands/{id}", web::delete().to(delete_command_api))
            // Integrations
            .route("/integrations/plugins", web::get().to(list_plugins_api))
            .route(
                "/integrations/all-devices",
                web::get().to(list_all_integration_devices_api),
            )
            .route("/integrations", web::get().to(list_integrations_api))
            .route("/integrations", web::post().to(create_integration_api))
            .route(
                "/integrations/{id}",
                web::delete().to(delete_integration_api),
            )
            .route(
                "/integrations/{id}/devices",
                web::get().to(list_integration_devices_api),
            )
            .route(
                "/integrations/{id}/sync",
                web::post().to(sync_integration_api),
            )
            .route(
                "/integrations/{id}/devices/{device_id}/room",
                web::put().to(assign_device_room_api),
            )
            .route(
                "/integrations/{id}/devices/{device_id}/command",
                web::post().to(send_device_command_api),
            )
            .route(
                "/rooms/{room_id}/integration-devices",
                web::get().to(list_room_integration_devices_api),
            )
            .route(
                "/rooms/{room_id}/integration-devices/order",
                web::put().to(reorder_room_integration_devices_api),
            )
            // Presence detection
            .route("/presence", web::get().to(get_presence_api))
            .route("/presence/pair", web::post().to(pair_api))
            .route("/presence/refresh", web::post().to(refresh_api))
            .route("/presence/subject", web::delete().to(unpair_api))
            .route("/presence/automation", web::put().to(save_automation_api))
            .route("/presence/sweep", web::post().to(sweep_api))
            .route("/presence/pick", web::post().to(pick_api))
            // Sync (local-first clients)
            .route("/sync/snapshot", web::get().to(snapshot_api))
            .route("/sync/changes", web::get().to(changes_api))
            .route("/sync/push", web::post().to(push_api))
            // MQTT auth (internal — called by mosquitto-go-auth)
            .route("/mqtt/auth", web::post().to(mqtt_auth_api))
            .route("/mqtt/superuser", web::post().to(mqtt_superuser_api))
            .route("/mqtt/acl", web::post().to(mqtt_acl_api))
    })
    .bind((host, port))?
    .run()
    .await
}
