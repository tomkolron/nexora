//! Bounding the firmware artifact directory.
//!
//! Every build leaves a ~1 MB image on the same disk as the database, and
//! deleting a device removes its build rows but not the files. Left alone the
//! directory only grows until SQLite writes start failing.

use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, SystemTime};

use diesel::prelude::*;
use diesel::sqlite::SqliteConnection;

use crate::db::DbPool;
use crate::schema::firmware_builds;

/// Successful builds per device whose images are kept (the newest is what a
/// reconnecting device receives; older ones allow a re-push of a known-good build).
pub const KEEP_PER_DEVICE: usize = 3;
/// Unreferenced files younger than this are left alone: a build writes its image
/// a moment before its row records the path.
pub const ORPHAN_MIN_AGE: Duration = Duration::from_secs(3600);
const SWEEP_EVERY: Duration = Duration::from_secs(3600);

#[derive(Debug, Default, PartialEq)]
pub struct SweepResult {
    pub superseded: usize,
    pub orphans: usize,
}

pub fn start(pool: DbPool, firmware_dir: String) {
    std::thread::Builder::new()
        .name("firmware-cleanup".into())
        .spawn(move || {
            loop {
                if let Ok(mut conn) = pool.get() {
                    match sweep(&mut conn, Path::new(&firmware_dir), KEEP_PER_DEVICE, ORPHAN_MIN_AGE) {
                        Ok(r) if r != SweepResult::default() => log::info!(
                            "[ota] cleanup removed {} superseded and {} orphaned images",
                            r.superseded,
                            r.orphans
                        ),
                        Ok(_) => {}
                        Err(e) => log::error!("[ota] cleanup failed: {e}"),
                    }
                }
                std::thread::sleep(SWEEP_EVERY);
            }
        })
        .expect("spawn firmware-cleanup thread");
}

pub fn sweep(
    conn: &mut SqliteConnection,
    dir: &Path,
    keep: usize,
    orphan_min_age: Duration,
) -> QueryResult<SweepResult> {
    let mut result = SweepResult::default();

    // 1. Superseded images: everything past the newest `keep` successful builds.
    let rows: Vec<(String, String, Option<String>)> = firmware_builds::table
        .filter(firmware_builds::artifact_path.is_not_null())
        .order((firmware_builds::device_id.asc(), firmware_builds::created_at.desc()))
        .select((
            firmware_builds::id,
            firmware_builds::device_id,
            firmware_builds::artifact_path,
        ))
        .load(conn)?;
    let mut seen_for_device = 0usize;
    let mut current_device = String::new();
    for (id, device_id, path) in rows {
        if device_id != current_device {
            current_device = device_id;
            seen_for_device = 0;
        }
        seen_for_device += 1;
        if seen_for_device <= keep {
            continue;
        }
        // Only files of this directory: a generic image's build points at the
        // release's shared file (ota::release), which every device uses.
        if let Some(p) = path.filter(|p| Path::new(p).starts_with(dir)) {
            std::fs::remove_file(&p).ok();
        }
        diesel::update(firmware_builds::table.find(&id))
            .set(firmware_builds::artifact_path.eq::<Option<String>>(None))
            .execute(conn)?;
        result.superseded += 1;
    }

    // 2. Orphans: images no build row points at (deleted devices, failed builds).
    let referenced: HashSet<String> = firmware_builds::table
        .filter(firmware_builds::artifact_path.is_not_null())
        .select(firmware_builds::artifact_path)
        .load::<Option<String>>(conn)?
        .into_iter()
        .flatten()
        .filter_map(|p| Path::new(&p).file_name().map(|f| f.to_string_lossy().into_owned()))
        .collect();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Ok(result);
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".bin") || referenced.contains(&name) {
            continue;
        }
        let old_enough = entry
            .metadata()
            .and_then(|m| m.modified())
            .map(|t| now.duration_since(t).unwrap_or_default() >= orphan_min_age)
            .unwrap_or(false);
        if old_enough && std::fs::remove_file(entry.path()).is_ok() {
            result.orphans += 1;
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use diesel::connection::SimpleConnection;
    use diesel_migrations::MigrationHarness;

    fn setup() -> (SqliteConnection, std::path::PathBuf) {
        let mut conn = SqliteConnection::establish(":memory:").unwrap();
        conn.run_pending_migrations(crate::db::MIGRATIONS).unwrap();
        conn.batch_execute(
            "INSERT INTO users (id, name, email, mqtt_secret, created_at)
               VALUES ('u1', 'T', 't@x', 's', '2026-01-01 00:00:00');
             INSERT INTO managed_devices (id, user_id, name, created_at, updated_at)
               VALUES ('d1', 'u1', 'A', '2026-01-01', '2026-01-01'),
                      ('d2', 'u1', 'B', '2026-01-01', '2026-01-01');",
        )
        .unwrap();
        let dir = std::env::temp_dir().join(format!("nexora-fw-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        (conn, dir)
    }

    fn build(conn: &mut SqliteConnection, dir: &Path, id: &str, device: &str, day: u32) {
        let path = dir.join(format!("{id}.bin"));
        std::fs::write(&path, b"img").unwrap();
        conn.batch_execute(&format!(
            "INSERT INTO firmware_builds (id, user_id, device_id, version, status, artifact_path, created_at)
             VALUES ('{id}', 'u1', '{device}', '0.0.{day}', 'success', '{}', '2026-01-{day:02} 00:00:00');",
            path.display()
        ))
        .unwrap();
    }

    #[test]
    fn keeps_the_newest_images_per_device_and_removes_the_rest() {
        let (mut conn, dir) = setup();
        for day in 1..=5 {
            build(&mut conn, &dir, &format!("a{day}"), "d1", day);
        }
        build(&mut conn, &dir, "b1", "d2", 1);

        let r = sweep(&mut conn, &dir, 3, Duration::ZERO).unwrap();
        assert_eq!(r, SweepResult { superseded: 2, orphans: 0 });
        for kept in ["a3", "a4", "a5", "b1"] {
            assert!(dir.join(format!("{kept}.bin")).exists(), "{kept} should be kept");
        }
        for gone in ["a1", "a2"] {
            assert!(!dir.join(format!("{gone}.bin")).exists(), "{gone} should be removed");
        }
        let cleared: i64 = firmware_builds::table
            .filter(firmware_builds::artifact_path.is_null())
            .count()
            .get_result(&mut conn)
            .unwrap();
        assert_eq!(cleared, 2);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn removes_unreferenced_images_but_not_fresh_ones() {
        let (mut conn, dir) = setup();
        build(&mut conn, &dir, "a1", "d1", 1);
        std::fs::write(dir.join("deleted-device.bin"), b"img").unwrap();

        // A fresh orphan may be a build that hasn't recorded its path yet.
        let r = sweep(&mut conn, &dir, 3, Duration::from_secs(3600)).unwrap();
        assert_eq!(r.orphans, 0);
        assert!(dir.join("deleted-device.bin").exists());

        let r = sweep(&mut conn, &dir, 3, Duration::ZERO).unwrap();
        assert_eq!(r.orphans, 1);
        assert!(!dir.join("deleted-device.bin").exists());
        assert!(dir.join("a1.bin").exists());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_superseded_generic_build_leaves_the_shared_release_image() {
        let (mut conn, dir) = setup();
        let (_, release) = setup();
        // Every device's generic build points at the same release file.
        build(&mut conn, &release, "g1", "d1", 1);
        for day in 2..=5 {
            build(&mut conn, &dir, &format!("a{day}"), "d1", day);
        }
        let r = sweep(&mut conn, &dir, 3, Duration::ZERO).unwrap();
        assert_eq!(r.superseded, 2, "g1 and a2");
        assert!(!dir.join("a2.bin").exists());
        assert!(release.join("g1.bin").exists(), "the release image is not this directory's to delete");
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(release).ok();
    }
}
