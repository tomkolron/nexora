# App Updates

How the Nexora app (Tauri: Linux, Android, macOS) finds and installs new
versions. Firmware OTA for the ESP32 devices is separate, see
`plan-ota-updates.md`.

## What the user sees

- **Prompt.** A small card in the corner when a newer version is out:
  "Install & restart" (in-app) or "Download", and "Later", which hides it until
  the next version. The app checks 10 s after launch and every 6 hours, in
  release builds only.
- **Settings → App.** The installed version, "Check for updates", release
  notes when an update is available, and a switch to turn off the automatic
  checks.

## How each install updates

| Install | How | Why |
|---|---|---|
| Linux AppImage (`install.sh`, or the AppImage download) | In-app: downloads, verifies the signature, replaces the AppImage, restarts | The app owns its file (`$APPIMAGE`), no root needed |
| macOS `.app` | In-app, from the signed `.app.tar.gz` | |
| Windows (when built) | In-app, NSIS installer in passive mode | |
| Linux `.deb` | Download: opens the new `.deb` in the browser | Upgrading a package needs root |
| Android APK | Download: opens the new APK, the user taps it to install | Sideloaded; Android only lets the user approve an install |
| Any build without the updater public key, or a release published without signatures | Download | Nothing to verify an in-app install with |

`app/src-tauri/src/updater.rs` picks the path (`app_update_check`,
`app_update_install`), `app/src/lib/appUpdate.ts` holds the state the prompt
(`components/UpdatePrompt.tsx`) and the Settings page share.

## Where the data comes from

```
release:publish (CI) ──writes──▶ R2  releases/latest.json
                                     { version, notes, downloads{…}, platforms{…} }
                                          │
site /releases/latest   ◀─────────────────┤  download page, install.sh, "Download" path
site /releases/updater  ◀─────────────────┘  Tauri updater format, "In-app" path (204 = none)
```

- `downloads`: one URL per file (`android-arm64`, `linux-x86_64-deb`, …).
- `platforms`: the Tauri updater's targets (`linux-x86_64`, `darwin-aarch64`,
  `darwin-x86_64`, `windows-x86_64`), each `{ url, signature }`. Only bundles
  that have a `.sig` are listed.

The app reaches both routes on the same site as its API
(`NEXT_PUBLIC_API_URL` without `/api`), so the release bucket can move
without breaking installed apps.

## Security

- Every in-app update is a bundle signed with the updater private key
  (minisign). The app checks it against the public key it was built with
  before installing; a tampered or unsigned file is refused. The manifest
  itself isn't signed, only fetched over https.
- The private key exists only in GitLab CI variables (and your password
  manager). It is never committed. Setup: `.gitlab/RELEASE_SETUP.md` §1.
- Android installs are verified by Android itself: an APK only installs over
  the existing app when it's signed with the same keystore (§2).

## Versions

CI stamps the tag's version into each build (`scripts/tauri_release_config`);
`tauri.conf.json` keeps `0.1.0`. A build reports its version and compares it
(semver) with the manifest's. On Android the versionCode is derived from it, so
versions must only go up.

Dev builds (`tauri dev`) and local `tauri build`s report `0.1.0` and have no
public key: a manual check shows the latest release as a download.

## Testing an update by hand

1. Install an older release (e.g. with `install.sh`), or build one locally
   with the key exported and a lower version:
   `npm run tauri build -- --bundles appimage --config "$(../scripts/tauri_release_config 0.0.1)"`.
2. Publish a newer tag through CI (with the updater variables set).
3. Open the app; within ~10 s the prompt appears. "Install & restart" should
   come back up on the new version (Settings shows it).
4. Android: install an older APK, open the app, tap "Download" in the prompt,
   install the downloaded APK over it.
