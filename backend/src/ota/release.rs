//! The generic firmware images CI builds: one per board and version, the same
//! file for every device on that board (firmware/sketch/generic.cpp).
//!
//! CI's `firmware:release` job builds them and they ship inside the backend
//! image, next to a manifest:
//!
//! ```json
//! { "version": "2026.1104.120000+ab12cd34",
//!   "images": { "c3_supermini": { "file": "generic_c3_supermini.bin",
//!                                 "sha256": "…", "size": 1744522 } } }
//! ```
//!
//! Keys are board ids (boards.json). A board with no image here (or a server
//! built without them) falls back to compiling, until that path is removed.

use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
struct Manifest {
    version: String,
    images: HashMap<String, ManifestImage>,
}

#[derive(Deserialize)]
struct ManifestImage {
    file: String,
    sha256: String,
    size: i32,
    /// For flashing a new unit over USB (the factory panel).
    #[serde(default)]
    bootloader: Option<String>,
    #[serde(default)]
    partitions: Option<String>,
}

/// One board's image of the current release.
#[derive(Debug, Clone, PartialEq)]
pub struct ReleaseImage {
    pub version: String,
    pub path: PathBuf,
    pub sha256: String,
    pub size: i32,
    /// The rest of a full flash, when the release has them.
    pub bootloader: Option<PathBuf>,
    pub partitions: Option<PathBuf>,
}

pub fn release_dir() -> PathBuf {
    std::env::var("NEXORA_FIRMWARE_RELEASE_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("/app/firmware-release"))
}

/// The current release: its version and the boards it has an image for.
pub fn current() -> Option<(String, Vec<String>)> {
    current_in(&release_dir())
}

pub fn current_in(dir: &Path) -> Option<(String, Vec<String>)> {
    let raw = std::fs::read_to_string(dir.join("manifest.json")).ok()?;
    let manifest: Manifest = serde_json::from_str(&raw).ok()?;
    let mut boards: Vec<String> = manifest.images.into_keys().collect();
    boards.sort();
    Some((manifest.version, boards))
}

/// The current release's image for `board`, if CI built one and it is on disk.
pub fn for_board(board: &str) -> Option<ReleaseImage> {
    for_board_in(&release_dir(), board)
}

pub fn for_board_in(dir: &Path, board: &str) -> Option<ReleaseImage> {
    let raw = std::fs::read_to_string(dir.join("manifest.json")).ok()?;
    let manifest: Manifest = match serde_json::from_str(&raw) {
        Ok(m) => m,
        Err(e) => {
            log::error!("[ota] release manifest in {} unreadable: {e}", dir.display());
            return None;
        }
    };
    let image = manifest.images.get(board)?;
    // Bare file names only: the manifest must not point outside its directory.
    let names = std::iter::once(&image.file).chain(image.bootloader.iter()).chain(image.partitions.iter());
    if let Some(bad) = names.into_iter().find(|f| f.contains('/') || f.contains("..")) {
        log::error!("[ota] release manifest: bad file name {bad:?}");
        return None;
    }
    let path = dir.join(&image.file);
    if !path.is_file() {
        log::error!("[ota] release image {} is in the manifest but not on disk", path.display());
        return None;
    }
    Some(ReleaseImage {
        version: manifest.version.clone(),
        path,
        sha256: image.sha256.clone(),
        size: image.size,
        bootloader: image.bootloader.as_ref().map(|f| dir.join(f)).filter(|p| p.is_file()),
        partitions: image.partitions.as_ref().map(|f| dir.join(f)).filter(|p| p.is_file()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);
    impl Dir {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }
    fn empty_dir() -> Dir {
        let d = std::env::temp_dir().join(format!("nexora-release-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        Dir(d)
    }

    fn dir_with(manifest: &str, files: &[&str]) -> Dir {
        let d = empty_dir();
        std::fs::write(d.path().join("manifest.json"), manifest).unwrap();
        for f in files {
            std::fs::write(d.path().join(f), b"\xE9img").unwrap();
        }
        d
    }

    const MANIFEST: &str = r#"{"version":"2026.1104.120000+ab12cd34","images":{
        "c3_supermini":{"file":"generic_c3_supermini.bin","sha256":"aa","size":4}}}"#;

    #[test]
    fn a_board_in_the_manifest_gets_its_image() {
        let d = dir_with(MANIFEST, &["generic_c3_supermini.bin"]);
        let img = for_board_in(d.path(), "c3_supermini").unwrap();
        assert_eq!(img.version, "2026.1104.120000+ab12cd34");
        assert_eq!(img.path, d.path().join("generic_c3_supermini.bin"));
        assert_eq!((img.sha256.as_str(), img.size), ("aa", 4));
    }

    #[test]
    fn no_image_without_a_manifest_entry_or_the_file() {
        let d = dir_with(MANIFEST, &[]);
        assert!(for_board_in(d.path(), "c3_supermini").is_none(), "file missing");
        let d = dir_with(MANIFEST, &["generic_c3_supermini.bin"]);
        assert!(for_board_in(d.path(), "esp32dev").is_none(), "board not built");
        assert!(for_board_in(empty_dir().path(), "c3_supermini").is_none(), "no manifest");
    }

    #[test]
    fn the_manifest_cannot_point_outside_its_directory() {
        let d = dir_with(
            r#"{"version":"1","images":{"c3_supermini":{"file":"../x.bin","sha256":"aa","size":4}}}"#,
            &[],
        );
        assert!(for_board_in(d.path(), "c3_supermini").is_none());
    }
}
