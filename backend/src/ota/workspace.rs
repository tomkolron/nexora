//! One PlatformIO workspace per board, so the firmware builds for different
//! boards don't undo each other.
//!
//! The firmware turns on ESP-IDF options Arduino's prebuilt libraries leave
//! out (`custom_sdkconfig` in platformio.ini: Wi-Fi Easy Connect), so
//! PlatformIO rebuilds those libraries for the board, minutes of work, and
//! remembers it in two places: `sdkconfig.defaults` in the project directory
//! and the rebuilt libraries in its packages directory. Both hold one board at
//! a time; building another board in the same pair reinstalls the framework
//! and rebuilds it all again, and a C3 and an ESP32 build in turn would do so
//! every time. So each board gets its own pair:
//!
//! - a project directory that links to everything in `firmware/`, with its own
//!   `sketch/` (the rendered sketch is written per build) and room for the
//!   files that rebuild leaves behind;
//! - its own PlatformIO core directory (`PLATFORMIO_CORE_DIR`), at the cost of
//!   its own copy of the toolchain and framework;
//! - its own build output directory (`PLATFORMIO_BUILD_DIR`): PlatformIO wipes
//!   one that last built another project.
//!
//! A run that rebuilt the libraries fails once at the end (the rebuild removes
//! files SCons still means to write), so [`run_pio`] runs it again once.

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Files PlatformIO writes into a project that must stay per board.
const PER_BOARD: &[&str] = &[".pio", "sketch", "sdkconfig.defaults", "managed_components", ".dummy", "dependencies.lock", "CMakeLists.txt"];
/// Sketch files written per build, never linked.
const PER_BUILD_SKETCH: &[&str] = &["nexora_device.ino", "NexoraAuxCloud.cpp"];
/// What a run that rebuilt the board's libraries prints.
const REBUILT_LIBS: &str = "Compile Arduino IDF libs";

pub(crate) struct Workspace {
    /// Where to run `pio` (its `sketch/` takes the rendered sketch).
    pub project: PathBuf,
    /// `PLATFORMIO_CORE_DIR` for this board.
    pub core: PathBuf,
    /// `PLATFORMIO_BUILD_DIR` for this board: images land in `<build>/<env>/`.
    pub build: PathBuf,
}

impl Workspace {
    /// Not built yet: its first run downloads the toolchain and rebuilds the
    /// libraries, so it gets more time.
    pub fn is_cold(&self) -> bool {
        !self.project.join("sdkconfig.defaults").exists()
    }
}

/// Where the per-board workspaces live.
#[derive(Clone)]
pub(crate) struct Roots {
    /// Project directories, one per board.
    pub projects: PathBuf,
    /// PlatformIO core directories, one per board.
    pub cores: PathBuf,
    /// Build output directories, one per board.
    pub builds: PathBuf,
}

impl Roots {
    /// Projects in `NEXORA_PIO_WORKSPACES`, else `pio_workspaces/` next to the
    /// build output directory; cores in `boards/` inside PlatformIO's own core
    /// directory, so a cache volume mounted there keeps them; build output in
    /// `pio_build_dir/<board>`.
    pub fn from_env(pio_build_dir: &str) -> Self {
        let projects = std::env::var("NEXORA_PIO_WORKSPACES").map(PathBuf::from).unwrap_or_else(|_| {
            Path::new(pio_build_dir).parent().unwrap_or(Path::new(".")).join("pio_workspaces")
        });
        let core = std::env::var("PLATFORMIO_CORE_DIR").map(PathBuf::from).unwrap_or_else(|_| {
            std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(".")).join(".platformio")
        });
        Roots { projects, cores: core.join("boards"), builds: PathBuf::from(pio_build_dir) }
    }
}

/// The workspace for `board` (a boards.json id), linked up to date with
/// `fw_src`. Cheap: only links, refreshed each call. Call it holding the
/// build lock.
pub(crate) fn workspace(fw_src: &str, roots: &Roots, board: &str) -> io::Result<Workspace> {
    let fw_src = std::fs::canonicalize(fw_src)?;
    let project = roots.projects.join(board);
    let core = roots.cores.join(board);
    let build = roots.builds.join(board);
    std::fs::create_dir_all(project.join("sketch"))?;
    std::fs::create_dir_all(&core)?;
    std::fs::create_dir_all(&build)?;
    link_entries(&fw_src, &project, PER_BOARD)?;
    link_entries(&fw_src.join("sketch"), &project.join("sketch"), PER_BUILD_SKETCH)?;
    Ok(Workspace { project, core, build })
}

/// Links every entry of `src` into `dst` except `skip`, and removes links in
/// `dst` whose target is gone. Real files and directories in `dst` are left
/// alone.
fn link_entries(src: &Path, dst: &Path, skip: &[&str]) -> io::Result<()> {
    for entry in std::fs::read_dir(dst)? {
        let path = entry?.path();
        if path.is_symlink() && !path.exists() {
            std::fs::remove_file(&path)?;
        }
    }
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let name = entry.file_name();
        if skip.iter().any(|s| name == *s) || name.to_string_lossy().starts_with("sdkconfig.") {
            continue;
        }
        let link = dst.join(&name);
        if link.symlink_metadata().is_ok() {
            continue; // already linked, or a real per-board file
        }
        std::os::unix::fs::symlink(entry.path(), &link)?;
    }
    Ok(())
}

/// Runs a `pio` command (built fresh by `make` for each attempt) with
/// `timeout`, and once more if the first run rebuilt the board's libraries and
/// then failed. Returns (succeeded, logs of every attempt).
pub(crate) fn run_pio(
    make: impl Fn() -> std::process::Command,
    timeout: Duration,
    run: impl Fn(std::process::Command, Duration) -> io::Result<(bool, String)>,
) -> io::Result<(bool, String)> {
    let (ok, logs) = run(make(), timeout)?;
    if ok || !logs.contains(REBUILT_LIBS) {
        return Ok((ok, logs));
    }
    log::info!("[ota] the board's libraries were rebuilt; building again");
    let (ok, again) = run(make(), timeout)?;
    Ok((ok, format!("{logs}\n--- after rebuilding the board's libraries ---\n{again}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nexora-ws-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn each_board_gets_its_own_project_linked_to_the_firmware() {
        let root = tmp();
        let fw = root.join("fw");
        std::fs::create_dir_all(fw.join("library/NexoraDevice")).unwrap();
        std::fs::create_dir_all(fw.join("sketch")).unwrap();
        std::fs::write(fw.join("platformio.ini"), "[env:x]").unwrap();
        std::fs::write(fw.join("sketch/product.cpp"), "p").unwrap();
        std::fs::write(fw.join("sketch/nexora_device.ino"), "someone else's build").unwrap();
        std::fs::write(fw.join("sdkconfig.defaults"), "host").unwrap();
        let roots = Roots { projects: root.join("ws"), cores: root.join("core"), builds: root.join("build") };

        let c3 = workspace(&fw.to_string_lossy(), &roots, "c3_supermini").unwrap();
        let esp = workspace(&fw.to_string_lossy(), &roots, "esp32dev").unwrap();
        assert_ne!(c3.project, esp.project);
        assert_ne!(c3.core, esp.core);
        assert_ne!(c3.build, esp.build);
        assert!(c3.project.join("platformio.ini").is_symlink());
        assert!(c3.project.join("library").is_symlink());
        assert!(c3.project.join("sketch/product.cpp").is_symlink());
        assert!(!c3.project.join("sketch").is_symlink(), "sketch/ is per board");
        assert!(!c3.project.join("sketch/nexora_device.ino").exists(), "the sketch is written per build");
        assert!(!c3.project.join("sdkconfig.defaults").exists(), "the rebuild's marker is per board");
        assert!(c3.is_cold());

        // A file added to the firmware shows up; a removed one goes.
        std::fs::write(fw.join("sketch/new.h"), "n").unwrap();
        std::fs::remove_file(fw.join("sketch/product.cpp")).unwrap();
        std::fs::write(c3.project.join("sdkconfig.defaults"), "c3").unwrap();
        let c3 = workspace(&fw.to_string_lossy(), &roots, "c3_supermini").unwrap();
        assert!(c3.project.join("sketch/new.h").is_symlink());
        assert!(c3.project.join("sketch/product.cpp").symlink_metadata().is_err());
        assert!(!c3.is_cold());
        assert_eq!(std::fs::read_to_string(c3.project.join("sdkconfig.defaults")).unwrap(), "c3", "left alone");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_run_that_rebuilt_the_libraries_runs_again_once() {
        let runs = std::cell::Cell::new(0);
        let fake = |logs: &'static str, ok_from: u32| {
            let runs = &runs;
            move |_: std::process::Command, _: Duration| {
                runs.set(runs.get() + 1);
                Ok((runs.get() >= ok_from, logs.to_string()))
            }
        };
        let cmd = || std::process::Command::new("true");
        let t = Duration::from_secs(1);

        let (ok, logs) = run_pio(cmd, t, fake("*** Compile Arduino IDF libs for x ***\nError", 2)).unwrap();
        assert!(ok && runs.get() == 2 && logs.contains("after rebuilding"));

        runs.set(0);
        let (ok, _) = run_pio(cmd, t, fake("error: x was not declared", 2)).unwrap();
        assert!(!ok && runs.get() == 1, "an ordinary failure isn't retried");

        runs.set(0);
        let (ok, _) = run_pio(cmd, t, fake("*** Compile Arduino IDF libs ***", 3)).unwrap();
        assert!(!ok && runs.get() == 2, "only once");
    }
}
