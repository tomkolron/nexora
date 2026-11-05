//! Shared harness for the HTTP-level integration tests: a fresh migrated SQLite
//! file per test, the production route table, and helpers to act as a user.
#![allow(dead_code)]

use std::path::PathBuf;
use std::sync::Once;

use actix_web::body::MessageBody;
use actix_web::dev::{Service, ServiceResponse};
use actix_web::test;
use diesel::prelude::*;
use diesel_migrations::MigrationHarness;
use nexora::db::{DbPool, MIGRATIONS, build_pool_for};
use nexora::users::db::create_user;
use nexora::users::models::NewUser;
use rumqttc::{AsyncClient, EventLoop, MqttOptions};
use serde_json::Value;

pub const TEST_SECRET: &str = "test-session-secret-key-0123456789";

static ENV: Once = Once::new();

/// Process-wide env the handlers read. Set once, before any test touches it.
pub fn init_env() {
    ENV.call_once(|| {
        // SAFETY: called once, before any test thread reads these variables.
        unsafe {
            std::env::set_var("SESSION_SECRET_KEY", TEST_SECRET);
            std::env::set_var("FRONTEND_URL", "http://localhost:3000");
            std::env::set_var("GOOGLE_CLIENT_ID", "test-client-id");
            std::env::set_var("REDIRECT_URI", "http://localhost:8080/auth/google/callback");
            // `Ctx::app_admin` signs in as this account.
            std::env::set_var("NEXORA_APP_ADMINS", "factory@example.com");
            // Closed port: sidecar calls fail fast instead of hanging.
            std::env::set_var("INTEGRATION_RUNNER_URL", "http://127.0.0.1:9");
            std::env::set_var(
                "NEXORA_FIRMWARE_DIR",
                std::env::temp_dir().join("nexora-test-firmware"),
            );
            std::env::set_var("NEXORA_FIRMWARE_RELEASE_DIR", release_fixture());
        }
    });
}

/// The release a test server updates devices with (ota::release): a fake
/// generic image for the C3 SuperMini, as CI's firmware:release ships one.
pub const RELEASE_VERSION: &str = "2026.1104.120000+test";

/// A small but well-formed generic app image: the app descriptor magic where
/// uploads look for it, an empty factory-settings block (products::
/// factory_image), and the checksum and SHA-256 esptool appends.
pub fn generic_image() -> Vec<u8> {
    use sha2::Digest;
    let mut data = 0xABCD_5432u32.to_le_bytes().to_vec();
    data.extend_from_slice(b"generic");
    data.extend_from_slice(b"NXFACTORY1:");
    data.resize(data.len() + 1024 - 11, 0);
    let mut img = vec![0xE9, 1, 2, 0x20];
    img.resize(24, 0);
    img[23] = 1; // hash appended
    img.extend_from_slice(&0x3C00_0000u32.to_le_bytes());
    img.extend_from_slice(&(data.len() as u32).to_le_bytes());
    img.extend_from_slice(&data);
    while img.len() % 16 != 15 {
        img.push(0);
    }
    img.push(data.iter().fold(0xEFu8, |s, b| s ^ b));
    let hash = sha2::Sha256::digest(&img);
    img.extend_from_slice(&hash);
    img
}

fn release_fixture() -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("nexora-test-release-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let image = generic_image();
    for (name, bytes) in [
        ("generic_c3_supermini.bin", image.as_slice()),
        ("generic_c3_supermini.bootloader.bin", b"boot".as_slice()),
        ("generic_c3_supermini.partitions.bin", b"parts".as_slice()),
    ] {
        std::fs::write(dir.join(name), bytes).unwrap();
    }
    let manifest = serde_json::json!({ "version": RELEASE_VERSION, "images": { "c3_supermini": {
        "file": "generic_c3_supermini.bin", "sha256": "test", "size": image.len(),
        "bootloader": "generic_c3_supermini.bootloader.bin", "partitions": "generic_c3_supermini.partitions.bin",
    }}});
    std::fs::write(dir.join("manifest.json"), manifest.to_string()).unwrap();
    dir
}

pub struct TestUser {
    pub id: String,
    pub mqtt_secret: String,
    pub token: String,
}

pub struct Ctx {
    pub pool: DbPool,
    /// Shared with the app so tests can plant link intents / completions.
    pub links: actix_web::web::Data<nexora::users::google_link::GoogleLinks>,
    /// Emails the app "sent" (see `Ctx::with_email_off` for a server without email).
    pub mailer: actix_web::web::Data<nexora::email::Mailer>,
    pub outbox: std::sync::Arc<std::sync::Mutex<Vec<nexora::email::Email>>>,
    pub mqtt: AsyncClient,
    // Kept alive so publishes queue instead of failing; never polled, so
    // nothing reaches a broker.
    _eventloop: EventLoop,
    db_path: PathBuf,
}

impl Drop for Ctx {
    fn drop(&mut self) {
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", self.db_path.display()));
        }
    }
}

impl Ctx {
    pub fn new() -> Self {
        init_env();
        let db_path = std::env::temp_dir().join(format!("nexora-test-{}.db", uuid::Uuid::new_v4()));
        let pool = build_pool_for(db_path.to_str().unwrap());
        pool.get()
            .unwrap()
            .run_pending_migrations(MIGRATIONS)
            .unwrap();
        let (mailer, outbox) = nexora::email::Mailer::capture();
        let (mqtt, eventloop) =
            AsyncClient::new(MqttOptions::new("nexora-test", "127.0.0.1", 1), 10_000);
        Ctx {
            pool,
            links: actix_web::web::Data::new(nexora::users::google_link::GoogleLinks::new()),
            mailer: actix_web::web::Data::new(mailer),
            outbox,
            mqtt,
            _eventloop: eventloop,
            db_path,
        }
    }

    /// A server with email off: sign-up takes no code, reset is unavailable.
    pub fn with_email_off(mut self) -> Self {
        self.mailer = actix_web::web::Data::new(nexora::email::Mailer::Disabled);
        self
    }

    /// Emails sent so far, oldest first.
    pub fn sent(&self) -> Vec<nexora::email::Email> {
        self.outbox.lock().unwrap().clone()
    }

    /// The six-digit code in the newest email to `to`, if it has one.
    pub fn last_code(&self, to: &str) -> Option<String> {
        let sent = self.sent();
        let email = sent.iter().rev().find(|e| e.to == to)?;
        email
            .text
            .split(|c: char| !c.is_ascii_digit())
            .find(|w| w.len() == 6)
            .map(str::to_string)
    }

    /// The invite token in the newest email to `to` (its link's `token=`).
    pub fn invite_token(&self, to: &str) -> Option<String> {
        let sent = self.sent();
        let email = sent.iter().rev().find(|e| e.to == to)?;
        let at = email.text.find("token=")? + "token=".len();
        Some(email.text[at..].split(|c: char| c.is_whitespace()).next()?.to_string())
    }

    /// Moves every emailed code `secs` into the past (rate limits, expiry).
    pub fn age_email_codes(&self, secs: i64) {
        diesel::sql_query(format!(
            "UPDATE email_codes SET created_at = datetime(created_at, '-{secs} seconds'), \
             expires_at = datetime(expires_at, '-{secs} seconds')"
        ))
        .execute(&mut self.conn())
        .unwrap();
    }

    pub fn conn(
        &self,
    ) -> r2d2::PooledConnection<diesel::r2d2::ConnectionManager<SqliteConnection>> {
        self.pool.get().unwrap()
    }

    /// The app admin (NEXORA_APP_ADMINS), created the first time it's asked for.
    pub fn app_admin(&self) -> TestUser {
        use diesel::prelude::*;
        use nexora::schema::users;
        let existing: Option<(String, String)> = users::table
            .filter(users::email.eq("factory@example.com"))
            .select((users::id, users::mqtt_secret))
            .first(&mut self.conn())
            .optional()
            .unwrap();
        match existing {
            Some((id, mqtt_secret)) => TestUser { token: nexora::tokens::create_token(&id), id, mqtt_secret },
            None => self.user("factory"),
        }
    }

    pub fn user(&self, name: &str) -> TestUser {
        let u = create_user(
            &mut self.conn(),
            NewUser::new(
                name.into(),
                format!("{name}@example.com"),
                None,
                Some("google".into()),
            ),
        )
        .unwrap();
        TestUser {
            token: nexora::tokens::create_token(&u.id),
            id: u.id,
            mqtt_secret: u.mqtt_secret,
        }
    }
}

/// The service `app!` builds, so helpers can take it generically.
pub trait Svc<B>:
    Service<actix_http::Request, Response = ServiceResponse<B>, Error = actix_web::Error>
{
}
impl<T, B> Svc<B> for T where
    T: Service<actix_http::Request, Response = ServiceResponse<B>, Error = actix_web::Error>
{
}

/// Who a request is sent as.
#[derive(Clone, Copy)]
pub enum As<'a> {
    Anonymous,
    Bearer(&'a TestUser),
    Cookie(&'a TestUser),
}

#[macro_export]
macro_rules! app {
    ($ctx:expr) => {
        actix_web::test::init_service(
            actix_web::App::new()
                .app_data(actix_web::web::Data::new($ctx.pool.clone()))
                .app_data(actix_web::web::Data::new($ctx.mqtt.clone()))
                .app_data(actix_web::web::Data::new(
                    nexora::auth_codes::PendingCodes::new(),
                ))
                .app_data(actix_web::web::Data::new(
                    nexora::login_throttle::LoginThrottle::new(),
                ))
                .app_data($ctx.links.clone())
                .app_data($ctx.mailer.clone())
                // No per-IP governor here: tests share one peer address.
                .service(actix_web::web::scope("/auth").configure(nexora::web::configure_auth))
                .configure(nexora::web::configure_api),
        )
        .await
    };
}

/// A string body starting with this is sent as a (fake) ESP32 app image:
/// `json!("esp32-image:v1")` uploads an image whose contents include "v1".
pub const IMAGE_PREFIX: &str = "esp32-image:";

/// The smallest bytes the upload check accepts: the 0xE9 image magic, the
/// app descriptor magic at byte 32, then `tag` so different tags give
/// different checksums.
pub fn fake_image(tag: &str) -> Vec<u8> {
    let mut bytes = vec![0u8; 32];
    bytes[0] = 0xE9;
    bytes.extend_from_slice(&0xABCD_5432u32.to_le_bytes());
    bytes.extend_from_slice(tag.as_bytes());
    bytes
}

pub fn request(method: &str, uri: &str, who: As, body: Option<&Value>) -> actix_http::Request {
    let mut req = match method {
        "GET" => test::TestRequest::get(),
        "POST" => test::TestRequest::post(),
        "PUT" => test::TestRequest::put(),
        "DELETE" => test::TestRequest::delete(),
        m => panic!("unsupported method {m}"),
    }
    .uri(uri);
    match who {
        As::Anonymous => {}
        As::Bearer(u) => {
            req = req.insert_header(("Authorization", format!("Bearer {}", u.token)));
        }
        As::Cookie(u) => {
            req = req.cookie(actix_web::cookie::Cookie::new(
                "session_token",
                u.token.clone(),
            ));
        }
    }
    if let Some(b) = body {
        req = match b.as_str().and_then(|t| t.strip_prefix(IMAGE_PREFIX)) {
            // A firmware upload: raw image bytes, not JSON.
            Some(tag) => req
                .insert_header(("content-type", "application/octet-stream"))
                .set_payload(fake_image(tag)),
            None => req.set_json(b),
        };
    }
    req.to_request()
}

/// Sends a request and returns (status, JSON body or Null).
pub async fn send<S: Svc<B>, B: MessageBody>(
    app: &S,
    method: &str,
    uri: &str,
    who: As<'_>,
    body: Option<&Value>,
) -> (u16, Value) {
    let resp = test::call_service(app, request(method, uri, who, body)).await;
    let status = resp.status().as_u16();
    let bytes = test::read_body(resp).await;
    let json = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, json)
}
