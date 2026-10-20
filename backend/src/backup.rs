//! Local SQLite snapshots.
//!
//! Every user, room, scene and integration lives in one SQLite file. These
//! snapshots cover the common accidents (a bad migration, a mistaken delete);
//! they sit on the same disk, so copying the directory off the machine is still
//! needed to survive losing the disk itself.

use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::{DateTime, NaiveDateTime, Utc};
use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;

use crate::db::DbPool;

/// Daily snapshots kept.
pub const KEEP_DAILY: usize = 7;
const EVERY: Duration = Duration::from_secs(24 * 3600);
/// A failed snapshot is retried this much later rather than a day later.
const RETRY_AFTER: Duration = Duration::from_secs(3600);
const DAILY_PREFIX: &str = "nexora-daily-";
const STAMP_FORMAT: &str = "%Y%m%dT%H%M%SZ";

/// Where snapshots go: NEXORA_BACKUP_DIR, else `backups/` next to the database.
pub fn backup_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("NEXORA_BACKUP_DIR") {
        return PathBuf::from(dir);
    }
    let db = std::env::var("DATABASE_URL").unwrap_or_default();
    Path::new(&db)
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
        .join("backups")
}

/// Writes a consistent copy of the open database to `dir/<name>`.
/// VACUUM INTO is safe while other connections read and write (WAL).
pub fn snapshot(conn: &mut SqliteConnection, dir: &Path, name: &str) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    let path = dir.join(name);
    // VACUUM INTO refuses to overwrite.
    std::fs::remove_file(&path).ok();
    diesel::sql_query("VACUUM INTO ?")
        .bind::<diesel::sql_types::Text, _>(path.to_string_lossy())
        .execute(conn)
        .map_err(|e| format!("VACUUM INTO {}: {e}", path.display()))?;
    Ok(path)
}

/// Deletes all but the newest `keep` files in `dir` starting with `prefix`.
/// Names embed a sortable timestamp, so name order is age order.
pub fn prune(dir: &Path, prefix: &str, keep: usize) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut names: Vec<String> = entries
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with(prefix) && n.ends_with(".db"))
        .collect();
    names.sort();
    let excess = names.len().saturating_sub(keep);
    names
        .iter()
        .take(excess)
        .filter(|n| std::fs::remove_file(dir.join(n)).is_ok())
        .count()
}

fn timestamp() -> String {
    Utc::now().format(STAMP_FORMAT).to_string()
}

/// Snapshot before applying migrations, so a bad one can be rolled back by
/// restoring the file. Only called when migrations are pending.
pub fn before_migrations(conn: &mut SqliteConnection) {
    let dir = backup_dir();
    match snapshot(
        conn,
        &dir,
        &format!("nexora-premigration-{}.db", timestamp()),
    ) {
        Ok(p) => log::info!("[backup] pre-migration snapshot: {}", p.display()),
        Err(e) => log::error!("[backup] pre-migration snapshot failed: {e}"),
    }
}

/// How long until the next daily snapshot is due: zero if there is none, else
/// a day after the newest one. Restarts therefore don't add snapshots, which
/// would push the older days out of the KEEP_DAILY window.
pub fn next_due(dir: &Path, now: DateTime<Utc>) -> Duration {
    let newest = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let stamp = name
                .strip_prefix(DAILY_PREFIX)?
                .strip_suffix(".db")?
                .to_string();
            NaiveDateTime::parse_from_str(&stamp, STAMP_FORMAT).ok()
        })
        .max();
    match newest {
        Some(t) => (t.and_utc() + EVERY - now)
            .to_std()
            .unwrap_or(Duration::ZERO),
        None => Duration::ZERO,
    }
}

/// Daily snapshot thread. The first runs at startup only if the newest daily
/// snapshot is over a day old.
pub fn start(pool: DbPool) {
    std::thread::Builder::new()
        .name("db-backup".into())
        .spawn(move || {
            let dir = backup_dir();
            loop {
                let wait = next_due(&dir, Utc::now());
                if !wait.is_zero() {
                    std::thread::sleep(wait);
                    continue;
                }
                match pool.get() {
                    Ok(mut conn) => {
                        let name = format!("{DAILY_PREFIX}{}.db", timestamp());
                        match snapshot(&mut conn, &dir, &name) {
                            Ok(p) => {
                                let removed = prune(&dir, DAILY_PREFIX, KEEP_DAILY);
                                log::info!(
                                    "[backup] snapshot {} (removed {removed} old)",
                                    p.display()
                                );
                            }
                            Err(e) => {
                                log::error!("[backup] snapshot failed: {e}");
                                std::thread::sleep(RETRY_AFTER);
                            }
                        }
                    }
                    Err(e) => {
                        log::error!("[backup] no DB connection: {e}");
                        std::thread::sleep(RETRY_AFTER);
                    }
                }
            }
        })
        .expect("spawn db-backup thread");
}

#[cfg(test)]
mod tests {
    use super::*;
    use diesel::connection::SimpleConnection;

    fn temp_dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("nexora-backup-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn snapshot_is_a_readable_copy_of_the_database() {
        let dir = temp_dir();
        let db = dir.join("live.db");
        let mut conn = SqliteConnection::establish(&db.to_string_lossy()).unwrap();
        conn.batch_execute(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('kept');",
        )
        .unwrap();

        let snap = snapshot(&mut conn, &dir.join("backups"), "s.db").unwrap();
        // A second snapshot with the same name replaces the first.
        snapshot(&mut conn, &dir.join("backups"), "s.db").unwrap();

        #[derive(QueryableByName)]
        struct Row {
            #[diesel(sql_type = diesel::sql_types::Text)]
            v: String,
        }
        let mut copy = SqliteConnection::establish(&snap.to_string_lossy()).unwrap();
        let rows: Vec<Row> = diesel::sql_query("SELECT v FROM t")
            .load(&mut copy)
            .unwrap();
        assert_eq!(
            rows.into_iter().map(|r| r.v).collect::<Vec<_>>(),
            vec!["kept"]
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn restarts_do_not_take_another_snapshot_within_a_day() {
        let dir = temp_dir();
        let now = DateTime::parse_from_rfc3339("2026-10-18T12:00:00Z")
            .unwrap()
            .to_utc();
        assert_eq!(
            next_due(&dir, now),
            Duration::ZERO,
            "no snapshot yet: take one now"
        );

        std::fs::write(dir.join(format!("{DAILY_PREFIX}20261018T090000Z.db")), b"").unwrap();
        std::fs::write(dir.join(format!("{DAILY_PREFIX}20261017T090000Z.db")), b"").unwrap();
        std::fs::write(dir.join("nexora-premigration-20261018T115900Z.db"), b"").unwrap();
        assert_eq!(
            next_due(&dir, now),
            Duration::from_secs(21 * 3600),
            "next one 24 h after 09:00"
        );

        let next_day = now + chrono::Duration::hours(22);
        assert_eq!(next_due(&dir, next_day), Duration::ZERO);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn prune_keeps_the_newest_snapshots() {
        let dir = temp_dir();
        for day in 1..=9 {
            std::fs::write(
                dir.join(format!("{DAILY_PREFIX}202610{day:02}T000000Z.db")),
                b"",
            )
            .unwrap();
        }
        std::fs::write(dir.join("nexora-premigration-20261001T000000Z.db"), b"").unwrap();

        assert_eq!(prune(&dir, DAILY_PREFIX, 7), 2);
        let mut left: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(
            left.len(),
            8,
            "7 daily + the untouched pre-migration snapshot"
        );
        assert!(left[0].starts_with(DAILY_PREFIX) && left[0].contains("20261003"));
        assert!(left.iter().any(|n| n.starts_with("nexora-premigration-")));
        std::fs::remove_dir_all(dir).ok();
    }
}
