use diesel::prelude::*;
use diesel::r2d2::{self, ConnectionManager, CustomizeConnection};
use diesel::sqlite::SqliteConnection;
use diesel_migrations::{EmbeddedMigrations, MigrationHarness, embed_migrations};

pub type DbPool = r2d2::Pool<ConnectionManager<SqliteConnection>>;

pub const MIGRATIONS: EmbeddedMigrations = embed_migrations!("migrations");

/// Enable WAL mode and a reasonable busy timeout on every new SQLite connection.
/// WAL allows concurrent reads while a write is in progress, which is critical
/// because the MQTT event loop, integration poller, and HTTP handlers all write
/// concurrently.
#[derive(Debug)]
struct SqlitePragmas;

impl CustomizeConnection<SqliteConnection, diesel::r2d2::Error> for SqlitePragmas {
    fn on_acquire(&self, conn: &mut SqliteConnection) -> Result<(), diesel::r2d2::Error> {
        // busy_timeout first: switching a new database to WAL takes an
        // exclusive lock, and the pool opens its connections at once. Without
        // the timeout the ones that lose the race fail with "database is
        // locked" instead of waiting.
        diesel::sql_query("PRAGMA busy_timeout = 5000")
            .execute(conn)
            .map_err(|e| diesel::r2d2::Error::QueryError(e))?;
        diesel::sql_query("PRAGMA journal_mode = WAL")
            .execute(conn)
            .map_err(|e| diesel::r2d2::Error::QueryError(e))?;
        diesel::sql_query("PRAGMA foreign_keys = ON")
            .execute(conn)
            .map_err(|e| diesel::r2d2::Error::QueryError(e))?;
        Ok(())
    }
}

/// A connection outside the pool, with the same pragmas, for a long-lived
/// thread that must not wait behind request handlers for a pooled one.
pub fn establish_dedicated() -> Result<SqliteConnection, String> {
    let database_url = std::env::var("DATABASE_URL").map_err(|_| "DATABASE_URL must be set")?;
    let mut conn = SqliteConnection::establish(&database_url).map_err(|e| e.to_string())?;
    SqlitePragmas.on_acquire(&mut conn).map_err(|e| e.to_string())?;
    Ok(conn)
}

pub fn build_pool() -> DbPool {
    let database_url = std::env::var("DATABASE_URL").expect("DATABASE_URL must be set");
    build_pool_for(&database_url)
}

/// A pool for `database_url` with the production pragmas (WAL, busy timeout,
/// foreign keys). Tests use it so they run against the same constraints.
pub fn build_pool_for(database_url: &str) -> DbPool {
    // Switch the file to WAL on one connection before the pool opens its ten
    // at once. WAL sticks to the file, so the pool's own PRAGMA is then a
    // no-op. Racing the switch can fail with "database is locked" even with a
    // busy timeout (SQLite returns BUSY at once when waiting could deadlock),
    // and a connection that does wait can push build() past its 5 s limit.
    if let Ok(mut conn) = SqliteConnection::establish(database_url) {
        let _ = SqlitePragmas.on_acquire(&mut conn);
    }
    let manager = ConnectionManager::<SqliteConnection>::new(database_url);
    r2d2::Pool::builder()
        .connection_customizer(Box::new(SqlitePragmas))
        // Fail a request after 5 s instead of r2d2's 30 s default; handlers
        // turn that into a 503 (see db_conn!) the client can retry.
        .connection_timeout(std::time::Duration::from_secs(5))
        .build(manager)
        .expect("Failed to create DB pool")
}

pub fn run_migrations(pool: &DbPool) {
    let conn = &mut pool
        .get()
        .expect("Failed to get DB connection for migrations");
    if conn.has_pending_migration(MIGRATIONS).unwrap_or(false) {
        crate::backup::before_migrations(conn);
    }
    conn.run_pending_migrations(MIGRATIONS)
        .expect("Failed to run migrations");
    log::info!("Migrations complete");
}

/// Checks a connection out of the pool inside a handler, or returns
/// 503 Service Unavailable from it when the pool is exhausted.
macro_rules! db_conn {
    ($pool:expr) => {
        match $pool.get() {
            Ok(c) => c,
            Err(e) => {
                log::error!("[db] no connection available: {e}");
                return actix_web::HttpResponse::ServiceUnavailable()
                    .insert_header(("Retry-After", "2"))
                    .json(serde_json::json!({"error": "database busy, try again"}));
            }
        }
    };
}
pub(crate) use db_conn;

#[cfg(test)]
mod tests {
    use super::*;
    use actix_web::{App, test, web};

    #[actix_web::test]
    async fn an_exhausted_pool_returns_503_instead_of_panicking() {
        let pool: DbPool = r2d2::Pool::builder()
            .max_size(1)
            .connection_timeout(std::time::Duration::from_millis(100))
            .build(ConnectionManager::<SqliteConnection>::new(":memory:"))
            .unwrap();
        let _held = pool.get().unwrap();

        let app = test::init_service(
            App::new()
                .app_data(web::Data::new(pool.clone()))
                .route("/templates", web::get().to(crate::templates::list_templates_api)),
        )
        .await;
        let resp = test::call_service(&app, test::TestRequest::get().uri("/templates").to_request()).await;
        assert_eq!(resp.status(), 503);
        assert_eq!(resp.headers().get("Retry-After").unwrap(), "2");
    }
}
