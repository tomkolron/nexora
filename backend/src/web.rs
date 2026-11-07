use actix_cors::Cors;
use actix_governor::{Governor, GovernorConfigBuilder};
use actix_web::{App, HttpResponse, HttpServer, http, web};
use rumqttc::{AsyncClient, Event, MqttOptions, Packet, QoS, TlsConfiguration, Transport};

use crate::auth_codes::PendingCodes;
use crate::automations::engine::ScanReport;
use crate::automations::{
    create_automation_api, create_person_api, delete_automation_api, delete_person_api,
    get_settings_api, list_automations_api, list_neighbors_api, list_people_api, locate_api, put_settings_api,
    run_automation_api, set_automation_enabled_api, this_phone_api, update_automation_api, update_person_api,
};
use crate::commands::{
    create_command_api, delete_command_api, list_commands_api, update_command_api,
};
use crate::db::{DbPool, build_pool, run_migrations};
use crate::devices::ingest::Incoming;
use crate::devices::{
    get_readings_api, mqtt_acl_api, mqtt_auth_api, mqtt_superuser_api,
};
use crate::health::{dismiss_issue_api, health_overview_api, restart_device_api};
use crate::integrations::{
    assign_device_room_api, create_integration_api, delete_integration_api,
    list_all_integration_devices_api, list_integration_devices_api, list_integrations_api,
    list_plugins_api, list_room_integration_devices_api, reorder_room_integration_devices_api,
    send_device_command_api, sync_integration_api,
};
use crate::login_throttle::LoginThrottle;
use crate::ota::{
    boards_api, build_firmware_api, download_firmware_api, get_board_api, ota_status_api,
    set_board_api, trigger_ota_api, upload_firmware_api,
};
use crate::rate_limit::ClientIpKeyExtractor;
use crate::sync::web::{changes_api, push_api, snapshot_api};
use crate::templates::{
    create_component_api, create_device_api, create_template_api, decommission_device_api,
    delete_component_api, delete_device_api, delete_template_api, get_device_api, get_template_api,
    list_devices_api, list_templates_api, reorder_templates_api, set_template_hidden_api, update_component_api,
    update_device_api, update_template_api,
};
use crate::users::google_link::GoogleLinks;
use crate::users::{
    change_password, complete_google_link, exchange_code, get_user_api, google_auth_callback,
    forgot_password, google_auth_start, google_link_intent, login, reset_password, revoke_sessions,
    signout, signup, signup_start, update_profile,
};

async fn health(pool: web::Data<DbPool>) -> HttpResponse {
    // Verify DB connectivity: try to get a connection from the pool.
    let db_ok = pool.get().is_ok();
    let status = if db_ok { "ok" } else { "degraded" };
    let fw_src = crate::ota::release::release_dir();
    let body = serde_json::json!({
        "status": status,
        "db": if db_ok { "connected" } else { "error" },
        // "ok": devices' firmware will accept this server's updates.
        "ota_signing": crate::ota::signing::status(&fw_src).as_str(),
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
            "[crypto] NEXORA_ENCRYPTION_KEY not set — integration credentials will be stored in plaintext and homes can't save their Wi-Fi"
        );
    }

    // The key the generic images trust ships with them (scripts/build-firmware-release):
    // updates signed with any other would be refused by every device.
    match crate::ota::signing::check(&crate::ota::release::release_dir()) {
        Ok(()) => {}
        Err(e) => log::error!("[ota] updates will be refused: {e}"),
    }

    let pending_codes = web::Data::new(PendingCodes::new());
    let login_throttle = web::Data::new(LoginThrottle::new());
    let google_links = web::Data::new(GoogleLinks::new());
    let mailer = web::Data::new(crate::email::Mailer::from_env());

    // Rate limit: max ~10 requests/minute per client IP on auth endpoints.
    let auth_governor = GovernorConfigBuilder::default()
        .key_extractor(ClientIpKeyExtractor)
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

    // Room for a burst of requests (a health ping per device goes out at once,
    // before the broker even answers); try_publish drops beyond it.
    let (mqtt_client, mut eventloop) = AsyncClient::new(mqtt_options, 1024);
    let subscriber = mqtt_client.clone();
    let ingest = crate::devices::ingest::start(mqtt_client.clone());
    // Timers + presence rules; scan reports are routed to it, not to ingest.
    let presence = crate::automations::engine::start(pool.clone(), mqtt_client.clone());

    tokio::spawn(async move {
        loop {
            match eventloop.poll().await {
                Ok(Event::Incoming(Packet::ConnAck(_))) => {
                    // Not awaited here: subscribe() waits for room in the request
                    // queue, which only this loop empties. With the queue full
                    // (requests made while disconnected) it never returned, and
                    // every publish after it hung.
                    let subscriber = subscriber.clone();
                    tokio::spawn(async move {
                        subscriber.subscribe("home/#", QoS::AtMostOnce).await.ok();
                    });
                }
                Ok(Event::Incoming(Packet::Publish(msg))) => {
                    // Parse and queue only — the DB work happens on the ingest
                    // thread so a slow write can never stall the keepalive.
                    if let Some(mut m) = Incoming::parse(&msg.topic, &msg.payload) {
                        m.retained = msg.retain;
                        if let Some(report) = ScanReport::parse(&m) {
                            presence.push(report);
                        } else {
                            ingest.push(m);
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

    // Daily database snapshots (kept 7 days).
    crate::backup::start(pool.clone());

    // Builds the previous process was running will never finish; fail them so
    // clients stop showing (and the build guard stops enforcing) "building".
    if let Ok(mut conn) = pool.get() {
        match crate::ota::db::fail_interrupted_builds(&mut conn) {
            Ok(devices) => {
                for (user_id, device_id) in devices {
                    crate::ota::state::try_publish(&mut conn, &mqtt_client, &user_id, &device_id);
                }
            }
            Err(e) => log::error!("[ota] failing interrupted builds: {e}"),
        }
    }

    // Keep the firmware image directory bounded (hourly).
    crate::ota::cleanup::start(pool.clone(), crate::ota::web::firmware_dir());

    // Start background integration polling (every 30 s)
    crate::integrations::start_polling(pool.clone());

    // Home health: ping quiet devices, detect outages, diagnose (every minute).
    crate::health::start(pool.clone(), mqtt_client.clone());
    crate::ota::rollouts::start(pool.clone(), mqtt_client.clone());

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
            .app_data(pending_codes.clone())
            .app_data(login_throttle.clone())
            .app_data(google_links.clone())
            .app_data(mailer.clone())
            // Raw bodies (only firmware uploads take one): one app image, no more.
            .app_data(web::PayloadConfig::new(crate::ota::web::MAX_IMAGE_BYTES + 64 * 1024))
            // Auth — rate-limited per client IP (OAuth and password sign-in).
            .service(
                web::scope("/auth")
                    .wrap(Governor::new(&auth_governor))
                    .configure(configure_auth),
            )
            .configure(configure_api)
    })
    .bind((host, port))?
    .run()
    .await
}

/// Routes of the `/auth` scope. `start_server` wraps them in the per-IP rate
/// limiter; password guessing is additionally throttled per account
/// (`LoginThrottle`).
pub fn configure_auth(cfg: &mut web::ServiceConfig) {
    cfg.route("/google", web::get().to(google_auth_start))
        .route("/google/login", web::get().to(google_auth_start))
        .route("/google/signup", web::get().to(google_auth_start))
        .route("/google/callback", web::get().to(google_auth_callback))
        .route("/signup/start", web::post().to(signup_start))
        .route("/signup", web::post().to(signup))
        .route("/login/verify", web::post().to(crate::users::account::login_verify))
        .route("/login/resend", web::post().to(crate::users::account::login_resend))
        .route("/password/forgot", web::post().to(forgot_password))
        .route("/password/reset", web::post().to(reset_password))
        .route("/login", web::post().to(login))
        .route("/signout", web::get().to(signout));
}

/// Every API route except the rate-limited `/auth` scope, which needs the
/// governor built in `start_server`. Tests mount this so they exercise the
/// same route table production serves.
pub fn configure_api(cfg: &mut web::ServiceConfig) {
    cfg.route("/health", web::get().to(health))
        // /exchange sits outside /auth so actix-web's scope router doesn't
        // swallow it. The UUID code is single-use and unguessable, so no
        // rate-limiter is needed.
        .route("/exchange", web::get().to(exchange_code))
        // Users
        .route("/users/me", web::get().to(get_user_api))
        .route("/users/me", web::put().to(update_profile))
        .route("/users/me/password", web::post().to(change_password))
        .route("/users/me/sessions/revoke", web::post().to(revoke_sessions))
        .route(
            "/users/me/deletion",
            web::get().to(crate::users::delete::deletion_plan),
        )
        .route(
            "/users/me/delete",
            web::post().to(crate::users::delete::delete_account_api),
        )
        .route("/users/me/google/link", web::post().to(google_link_intent))
        .route(
            "/users/me/google/link/complete",
            web::post().to(complete_google_link),
        )
        // Shared homes (crate::homes)
        .route("/home/members", web::get().to(crate::homes::web::list_members))
        .route("/home/members/{user_id}", web::put().to(crate::homes::web::update_member))
        .route("/home/members/{user_id}", web::delete().to(crate::homes::web::remove_member))
        .route("/home/wifi", web::get().to(crate::homes::wifi::get_wifi))
        .route("/home/wifi", web::put().to(crate::homes::wifi::put_wifi))
        .route("/home/wifi", web::delete().to(crate::homes::wifi::delete_wifi))
        .route("/home/invites", web::get().to(crate::homes::web::list_invites))
        .route("/home/invites", web::post().to(crate::homes::web::create_invite))
        .route("/home/invites/{id}", web::delete().to(crate::homes::web::revoke_invite))
        .route("/home/invites/{id}/resend", web::post().to(crate::homes::web::resend_invite))
        .route("/invites/{token}", web::get().to(crate::homes::web::preview_invite))
        .route("/invites/{token}/accept", web::post().to(crate::homes::web::accept_invite))
        .route("/invites/{token}/signup", web::post().to(crate::homes::web::signup_with_invite))
        .route("/invites/{token}/decline", web::post().to(crate::homes::web::decline_invite))
        // Units we sell: set one up from its QR label
        .route("/units/lookup", web::post().to(crate::products::web::lookup_unit))
        .route("/units/claim", web::post().to(crate::products::web::claim_unit))
        // The factory panel (app admins only; everyone else gets 404)
        .route("/admin/products", web::get().to(crate::products::admin::list_products))
        .route("/admin/ota-keys", web::get().to(crate::products::admin::ota_keys))
        .route("/admin/units", web::post().to(crate::products::admin::register_unit))
        .route("/admin/firmware", web::post().to(crate::products::admin::request_firmware))
        .route("/admin/firmware/{id}", web::get().to(crate::products::admin::firmware_status))
        .route("/admin/firmware/{id}/{part}", web::get().to(crate::products::admin::firmware_part))
        // The accounts panel (app admins only)
        .route("/admin/accounts", web::get().to(crate::users::admin::list_api))
        .route("/admin/accounts/{id}", web::get().to(crate::users::admin::detail_api))
        .route("/admin/accounts/{id}", web::delete().to(crate::users::admin::delete_api))
        .route("/admin/devices/{id}", web::delete().to(crate::users::admin::delete_device_api))
        // Fleet rollouts of the firmware release (app admins only)
        .route("/admin/rollouts", web::get().to(crate::ota::rollouts::list_api))
        .route("/admin/rollouts", web::post().to(crate::ota::rollouts::create_api))
        .route("/admin/rollouts/preview", web::get().to(crate::ota::rollouts::preview_api))
        .route("/admin/rollouts/{id}", web::put().to(crate::ota::rollouts::update_api))
        .route("/admin/rollouts/{id}/devices", web::get().to(crate::ota::rollouts::devices_api))
        // The monitoring panel (app admins only)
        .route("/admin/monitoring", web::get().to(crate::monitoring::overview_api))
        .route("/admin/monitoring/devices/{id}", web::get().to(crate::monitoring::device_api))
        .route("/admin/monitoring/devices/{id}/logs", web::get().to(crate::monitoring::logs_api))
        .route("/admin/monitoring/devices/{id}/logs/request", web::post().to(crate::monitoring::request_logs_api))
        .route("/admin/monitoring/devices/{id}/restart", web::post().to(crate::monitoring::restart_api))
        .route("/admin/monitoring/devices/{id}/update", web::post().to(crate::monitoring::update_api))
        // Templates
        .route("/templates", web::get().to(list_templates_api))
        .route("/templates", web::post().to(create_template_api))
        .route("/templates/reorder", web::put().to(reorder_templates_api))
        .route("/templates/{id}/hidden", web::put().to(set_template_hidden_api))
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
        .route("/devices/{id}/login", web::post().to(crate::templates::web::device_login_api))
        .route(
            "/devices/{id}/decommission",
            web::post().to(decommission_device_api),
        )
        .route("/devices/{id}/readings", web::get().to(get_readings_api))
        .route("/devices/{id}/restart", web::post().to(restart_device_api))
        // Android home-screen widget (cloud fallback)
        .route("/widget/lights", web::get().to(crate::widget::widget_lights_api))
        .route("/widget/lights/{id}", web::post().to(crate::widget::widget_set_light_api))
        .route("/widget/commands/{id}", web::post().to(crate::widget::widget_run_command_api))
        // Home health
        .route("/home-health", web::get().to(health_overview_api))
        .route(
            "/home-health/issues/{id}/dismiss",
            web::post().to(dismiss_issue_api),
        )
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
        // Which board a device is (picks its generic image)
        .route("/devices/{id}/board", web::get().to(get_board_api))
        .route("/devices/{id}/board", web::put().to(set_board_api))
        .route("/boards", web::get().to(boards_api))
        // Commands (cross-room scenes)
        .route("/commands", web::get().to(list_commands_api))
        .route("/commands", web::post().to(create_command_api))
        .route("/commands/{id}", web::put().to(update_command_api))
        .route("/commands/{id}", web::delete().to(delete_command_api))
        // Automations (timers + presence rules). /automations/settings is
        // registered before /automations/{id} so it isn't taken for an id.
        .route("/automations", web::get().to(list_automations_api))
        .route("/automations", web::post().to(create_automation_api))
        .route("/automations/settings", web::get().to(get_settings_api))
        .route("/automations/settings", web::put().to(put_settings_api))
        .route("/automations/{id}", web::put().to(update_automation_api))
        .route("/automations/{id}", web::delete().to(delete_automation_api))
        .route(
            "/automations/{id}/enabled",
            web::put().to(set_automation_enabled_api),
        )
        .route("/automations/{id}/run", web::post().to(run_automation_api))
        // Presence (people whose phones drive arrive / leave rules)
        .route("/presence/people", web::get().to(list_people_api))
        .route("/presence/people", web::post().to(create_person_api))
        .route("/presence/people/{id}", web::put().to(update_person_api))
        .route("/presence/people/{id}", web::delete().to(delete_person_api))
        .route("/presence/neighbors", web::get().to(list_neighbors_api))
        .route("/presence/locate", web::post().to(locate_api))
        .route("/presence/people/{id}/this-phone", web::post().to(this_phone_api))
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
        // Sync (local-first clients)
        .route("/sync/snapshot", web::get().to(snapshot_api))
        .route("/sync/changes", web::get().to(changes_api))
        .route("/sync/push", web::post().to(push_api))
        // MQTT auth (internal — called by mosquitto-go-auth)
        .route("/mqtt/auth", web::post().to(mqtt_auth_api))
        .route("/mqtt/superuser", web::post().to(mqtt_superuser_api))
        .route("/mqtt/acl", web::post().to(mqtt_acl_api));
}
