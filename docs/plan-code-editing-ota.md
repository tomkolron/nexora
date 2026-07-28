# Plan — Editable Firmware Code, Conflict-Free Component Merge, Web Flash & Multi-Board OTA

Status: **in progress** · Owner: Tom · Created 2026-07-25

## Goal

Let users **edit their device's firmware source in the web/app**, have **auto-generated
component code merged into that source without ever clobbering their edits**, and
**flash & OTA-update it** — including a **first-flash-over-USB from the app** and support
for **boards beyond the ESP32-C3 Supermini**.

## Decisions (defaults chosen 2026-07-25; revisit if needed)

| # | Decision | Choice | Why |
|---|----------|--------|-----|
| 1 | Merge model | **Locked managed regions** | Strongest "no conflict" guarantee: generated snippets live in marked read-only regions; user owns everything else. |
| 2 | Editor | **CodeMirror 6** + `@replit/codemirror-vim` | Light bundle, works in Tauri desktop + mobile webview, per-line read-only for managed regions, optional vim. |
| 3 | Web flash | **Tauri native serial** (Rust plugin wrapping esptool) | Works cross-platform in the app we already ship; no browser-support cliff. Browser Web Serial can be a later fallback. |
| 4 | Boards | **ESP32-C3 Supermini (existing)** + **ESP32 DevKit** + **ESP32-S3** first; S2/C6 as stretch | DevKit env already exists; S3 is the most-requested. C6 needs a platform-package bump. |

## Current architecture (as-is)

- **Backend** `backend/src/ota/`
  - `sketch.rs` — `render(cfg: &Value) -> String` builds the *real* `.ino` from a
    component-config JSON. Emits `// GENERATED — do not edit.`; fully regenerated every build.
  - `web.rs` — `build_firmware_api` gathers components → `build_config_json` → spawns
    `run_build` which writes `sketch/nexora_device.ino` and runs `pio run -e <NEXORA_BUILD_ENV>`
    (single hardcoded env, default `c3_supermini`), stores `<build_id>.bin`, publishes the
    OTA manifest over MQTT. `upload_firmware_api`, `trigger_ota_api`, `download_firmware_api`.
  - DB: `firmware_builds`, `device_firmware`, `ota_events` (migration `2026-06-14-000003_create_ota`).
- **Firmware** `firmware/`
  - `platformio.ini` — `[common]` + envs `esp32dev`, `c3_supermini`. `NexoraDevice` library
    (`library/NexoraDevice`), OTA public key, partition table.
  - `flash_generic.sh` — CLI first-flash: writes a blank BLE-provisioning sketch, builds, esptool-flashes.
- **Frontend** `app/` (Next.js in Tauri) + `shared/ui`
  - `rooms/view/page.tsx` "Code" tab: shows a **read-only, client-side "reference" sketch**
    (`generateCode()`, ~L247) that is **NOT** the code the backend compiles. "Build & Update"
    calls `buildFirmware` → `triggerOta` (`shared/ui/src/lib/api.ts` L350-375).
  - Data model: `templates`(rooms) → `template_components`(config JSON per component) → `managed_devices`.

### Key problem this plan fixes
The code the user sees today is decorative and thrown away every build. There is **no stored,
editable, canonical source per device**. We introduce one, plus a **region-merge engine** so the
generator and the user can both write into the same file safely.

---

## Design: the region-merge engine (heart of the feature)

Canonical source is stored **per device** (server-side, source of truth) and edited in the app.
The file is a normal Arduino sketch with **managed regions** delimited by sentinel comments:

```cpp
// GENERATED HEADER (managed) — identity/opts
// >>> nexora:managed id=__header__
static const DeviceOptions OPTS = { ... };
NexoraDevice dev(OPTS);
// <<< nexora:managed id=__header__

// user-owned free region (never touched by the generator) ...

void setup() {
  // >>> nexora:managed id=registrations
  dev.addToggle("led", 4, false);
  dev.addSensor("temp", SensorType::DHT22, 15);
  // <<< nexora:managed id=registrations
  dev.enableLan();
  dev.begin();
}
// user callbacks / helpers below — freely editable
```

**Region kinds** (each keyed by a stable id):
- `__header__` — identity/DeviceOptions (regenerated from device record + wifi).
- `__includes__` — deduped includes for active components.
- `__globals__` — per-component global blocks (AUX/LG workers etc.), keyed per component key.
- `registrations` — the `dev.addX(...)` calls, one line/block per component key.
- `__setup_tasks__` — xTaskCreate/queue setup for components that need it.

**Merge algorithm** (`merge(existing_source, generated_regions) -> new_source`):
1. Parse `existing_source` into a sequence of spans: `Managed{id, body}` and `UserText`.
2. For each generated region id: if a managed span with that id exists, **replace its body**;
   otherwise **insert** it at the region's canonical anchor (header/globals near top,
   registrations/tasks inside `setup()` before `dev.begin();`).
3. Managed spans whose id no longer appears in the generated set (e.g. component deleted) are
   **removed** (their body + sentinels).
4. All `UserText` spans are preserved **verbatim**. User edits inside a managed region are, by
   contract, overwritten on regen — but the editor makes those regions **read-only**, so this
   can't happen by accident. Per-component granularity means adding component B never rewrites
   component A's region → **no conflicts**.
5. If a sketch has **no sentinels** (legacy/`custom`), treat the whole thing as one UserText
   span and only offer "insert snippet" (eject mode) — never auto-edit.

**Where it runs:** Rust, in `backend/src/ota/` (reuses `sketch.rs` snippet generators). The
frontend renders/edits; the backend owns merge + compile so the compiled artifact always matches
stored source. A read-only "preview merge" endpoint lets the UI show the result before saving.

**Idempotency:** `merge(merge(x)) == merge(x)`. Golden tests lock this down.

---

## Data model changes

New table `device_sketch` (server-side source of truth; **not** part of local-first sync initially):

```sql
CREATE TABLE device_sketch (
    device_id   TEXT PRIMARY KEY NOT NULL REFERENCES managed_devices(id),
    board       TEXT NOT NULL DEFAULT 'c3_supermini', -- pio env / board profile id
    source      TEXT NOT NULL,          -- canonical .ino with managed sentinels
    mode        TEXT NOT NULL DEFAULT 'managed', -- 'managed' | 'custom'
    base_hash   TEXT,                   -- hash of source at last successful build
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```
- `managed` mode → merge engine keeps regions in sync with components.
- `custom` mode → user fully owns the file; component add shows a copyable snippet only.
- `board` selects the PlatformIO env + pin-profile for build & flash.

Add `board` to `firmware_builds` (nullable, for provenance).

---

## Board registry (multi-board)

Single source of truth `backend/src/ota/boards.json` (embedded in the backend binary — kept
inside the crate so it's present in the `./backend` Docker build context; `pioEnv` values are
mirrored by hand into `firmware/platformio.ini`). Served to the flash flow and UI via `GET /boards`:

```json
{
  "c3_supermini": { "label": "ESP32-C3 Supermini", "pioEnv": "c3_supermini",
                    "chip": "esp32c3", "usbNative": true, "defaultLedPin": 8, "flashBaud": 460800 },
  "esp32dev":     { "label": "ESP32 DevKit",        "pioEnv": "esp32dev",
                    "chip": "esp32",   "usbNative": false, "defaultLedPin": 2, "flashBaud": 460800 },
  "esp32s3":      { "label": "ESP32-S3 DevKitC-1",  "pioEnv": "esp32s3",
                    "chip": "esp32s3", "usbNative": true, "defaultLedPin": 48, "flashBaud": 460800 }
}
```
- Add matching `[env:esp32s3]` (and later `esp32s2`, `esp32c6`) to `platformio.ini`.
- `run_build` takes the board's `pioEnv` instead of the hardcoded `NEXORA_BUILD_ENV`.
- Per-board default LED pin / GPIO hints surface in the component pin pickers (validation only; non-blocking).

---

## Task list

### Phase 0 — Foundations & schema  ✅ DONE
- [x] **0.1** Migration `device_sketch` (`2026-07-25-000001_device_sketch`) + `schema.rs`, `DeviceSketch`/`NewDeviceSketch` models, `db.rs` CRUD (`get/upsert/set_*`).
- [x] **0.2** `board` column added to `firmware_builds` (migration + schema + models + `create_build`).
- [x] **0.3** `backend/src/ota/boards.json` (inside the crate → present in the `./backend` Docker context) + `backend/src/ota/boards.rs` (embed via `include_str!("boards.json")`, parse, lookup, `resolve` fallback) + tests.
- [x] **0.4** Seed an initial managed sketch from components (in `get_sketch_api` and at build).

### Phase 1 — Region-merge engine (Rust)  ✅ DONE
- [x] **1.1** `backend/src/ota/regions.rs`: sentinel constants, span parser, `merge()`, `validate_balanced()`, `managed_ids()`.
- [x] **1.2** Refactored `sketch.rs` to `region_bodies()` + a fixed 4-region model (`includes`/`identity`/`globals`/`setup`); `render()` seeds a fresh managed skeleton with sentinels + user gaps. (Chose fixed anchored regions over per-component keys — equally conflict-free with read-only regions, simpler & more readable.)
- [x] **1.3** `generate_regions(cfg) -> Vec<Region>` shared by fresh-render and merge.
- [x] **1.4** Golden + idempotency + user-edit-preservation tests (9 passing): seed is a merge fixed-point; adding a component keeps user edits & updates registrations; custom/no-sentinel files untouched; balance validation.

### Phase 2 — Backend API  ✅ DONE
- [x] **2.1** `GET  /devices/{id}/sketch` → `{ source, board, mode, managed_regions }` (seeds if absent).
- [x] **2.2** `PUT  /devices/{id}/sketch` → save user source (rejects unbalanced sentinels).
- [x] **2.3** `POST /devices/{id}/sketch/merge-preview` → merged source + `changed` flag (no save).
- [x] **2.4** `POST /devices/{id}/sketch/settings` → set board and/or mode (validated).
- [x] **2.5** Rewired `build_firmware_api`: managed → merge current regions into stored source, save, compile **that**; custom → compile stored source as-is. `run_build(source, benv, …)` uses the board's pioEnv; aux staged by source inspection.
- [x] **2.6** Lazy merge chosen: component writes stay cheap; merge runs at build (and on demand via merge-preview). No change needed in `templates/web.rs`.
- [x] **2.7** `GET /boards` → board registry for the UI.
- [x] **client** `shared/ui/src/lib/api.ts`: `getSketch`, `saveSketch`, `mergeSketchPreview`, `setSketchSettings`, `listBoards` + types.

### Phase 3 — In-app code editor (CodeMirror 6 + vim)  ✅ DONE
- [x] **3.1** Editor deps added to the **app** (`@uiw/react-codemirror`, `@codemirror/lang-cpp`, `@codemirror/view`/`state`, `@codemirror/theme-one-dark`, `@replit/codemirror-vim`) — single top-level copy of CM core (no dup). Not in `shared/ui`.
- [x] **3.2** `app/src/components/SketchEditor.tsx`: cpp highlighting, line numbers, managed regions locked via `transactionFilter` + dimmed line decorations, oneDark theme tuned to the app.
- [x] **3.3** Vim toggle persisted in `localStorage` (`nexora.vim`).
- [x] **3.4** Replaced the client-side `generateCode()` reference block (deleted, ~164 lines) in `rooms/view/page.tsx` Code tab with `<SketchEditor>` (dynamic, `ssr:false`) bound to `getSketch`/`saveSketch`; Save, Revert, Copy, and "Sync components" (merge-preview → apply) buttons; unsaved (`● unsaved`) indicator. _(Minor follow-up: `beforeunload` nav guard.)_
- [x] **3.5** Board `<select>` in the Code tab (from `listBoards`), persisted via `setSketchSettings`.
- [x] **3.6** Managed ⇄ Custom toggle (Eject/Managed) with a confirm on eject.
- [x] **3.7** `runOta` saves the editor first when the edited device is being built.

- [x] **3.8** Same wiring ported to the **web frontend** (`frontend/`) — 2026-07-28. The
  editor components had been copied to `frontend/src/components/` and the deps added to
  `frontend/package.json`, but `frontend/src/app/rooms/view/page.tsx` was never updated: it
  still rendered the old read-only `generateCode()` block, so the site had no editable code.
  Ported: `SketchPanel` import + render, `boards`/`sketchSaveRef` state, `listBoards()` fetch,
  save-before-build in `runOta`, `pill()` helper; deleted the dead `generateCode()` (164 lines)
  and the now-unused `copied` state.

> Verified 2026-07-28: `next build` passes **end-to-end** for both `app/` and `frontend/`
> (`/rooms/view` ≈ 28.7 kB, CodeMirror in its own lazy chunk); `cargo check` clean; the 6
> `ota::regions` merge/idempotency tests pass.
>
> The previously-noted `shared/ui/Footer.tsx` type error (Chakra `as={NextLink}` vs the
> consumer's `@types/react`) was **blocking `next build` for both apps**, so the feature could
> not ship even once wired. Fixed with an `as={NextLink as ElementType}` cast (type-only; no
> runtime change).

### Phase 4 — Web/app first-flash over USB (Tauri native serial)
- [ ] **4.1** Tauri serial plugin/command in `app/src-tauri` (bundle or shell out to esptool; expose `list_serial_ports`, `flash_firmware(port, board, bins)`), progress events to the UI.
- [ ] **4.2** Backend endpoint to produce a **first-flash bundle** for a device+board: bootloader + partitions + app `.bin` (blank BLE-provisioning identity or device identity), zipped/streamed with a download token. Reuse `run_build`.
- [ ] **4.3** "Flash over USB" UI: pick port, show progress, handle reset/erase; success → guide to BLE/Wi-Fi provisioning.
- [ ] **4.4** Board-aware chip/offsets (mirror `flash_generic.sh` logic per board from `boards.json`).
- [ ] **4.5** (Stretch) Browser Web Serial fallback page in `frontend/` using esptool-js for non-app users.

### Phase 5 — Multi-board build & flash
- [ ] **5.1** Add `[env:esp32s3]` to `platformio.ini`; verify `NexoraDevice` compiles for it.
- [ ] **5.2** Board plumbed end-to-end: stored on `device_sketch`, chosen in UI, used by build + flash.
- [ ] **5.3** Per-board pin hints/validation in component editors (non-blocking warnings).
- [ ] **5.4** (Stretch) `esp32s2`, `esp32c6` (may need `platform = espressif32 @ <newer>` — isolate to avoid breaking pinned reproducible builds).

### Phase 6 — Tests, docs, safety
- [ ] **6.1** Rust unit/golden tests (Phase 1) green in CI; compile at least one board in CI smoke.
- [ ] **6.2** Frontend: editor read-only-region guard test; save/merge happy path.
- [ ] **6.3** Update `firmware/README.md` + `docs/plan-ota-updates.md` cross-links; short user doc for the editor & flashing.
- [ ] **6.4** Migration rollback tested; `custom`-mode sketches never auto-edited; sentinel-balance validation rejects corrupt saves.

## Risks & mitigations
- **Losing user edits** → managed regions are read-only in the editor + per-component keying + idempotent merge + golden tests. Custom mode never auto-edits.
- **Build correctness drift** (seen sketch ≠ flashed) → compile the *stored/merged* source, not a re-render; show the exact source that built.
- **Reproducible builds** → keep `espressif32 @ 6.5.0` pin for existing boards; new-core boards isolated behind their own env.
- **shared/ui React duplication** → never `npm install` there; add editor deps in the app, keep `shared/ui` peerDeps-only (memory `shared-ui-single-react`).
- **Server-side compiler load** → builds already serialized by `BUILD_LOCK`; keep timeout; per-board build dirs to avoid cache collisions.
- **Local-first sync** → `device_sketch` is server-authoritative for now (build concern), not in the offline sync set; revisit if offline editing is wanted.

## Suggested implementation order
0.1 → 0.3 → 1.1 → 1.2/1.3 → 1.4 → 2.1/2.2/2.3 → 2.5 → 3.1/3.2 → 3.4 → 2.7/3.5 → 5.1/5.2 → 4.* → stretch.
