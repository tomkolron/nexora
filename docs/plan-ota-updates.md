# Plan: OTA Firmware Updates + Config-Driven Firmware

Status: **Draft / pre-implementation**
Owner: —
Last updated: 2026-06-14

## 1. Goal

Let a user change what an ESP32 runs **entirely from the Nexora web app** and push
it to the device over the air:

1. A user defines a device's behavior with a **config** (toggles, sensor types,
   and the **GPIO pins** for each) in a web editor.
2. The backend **generates a thin sketch** from that config and **compiles it
   server-side** into a firmware binary.
3. The update is **triggered over MQTT**, the device **downloads it over HTTPS**,
   and **verifies that the binary genuinely came from our server** before flashing.
4. We **report** which devices updated, to what, and whether it worked.

Later milestones add **full source-code editing** in the same web editor, so a
user can go beyond our component scope, add their own features, and still push the
result OTA — without ever leaving the browser or installing a toolchain.

### Locked architectural decisions

| Decision | Choice |
|---|---|
| Source → `.bin` | **Server-side build service** (containerized `arduino-cli`/PlatformIO, build queue). Zero user tooling. |
| Firmware home | **Monorepo `firmware/` directory** — library + base sketch + build config live in this repo. |
| Editor v1 scope | **Config generation first** (toggles / sensor types / pins → generated thin sketch). Full-source editing is a later milestone. |
| "Verify our server" | Device pins our **TLS CA** *and* verifies an **Ed25519 signature** over the image with an embedded public key. Both must pass. |

## 2. Current architecture (what we build on)

| Concern | Today |
|---|---|
| Backend | Rust/actix-web, Diesel(SQLite), `rumqttc` `AsyncClient` wired in `backend/src/web.rs` |
| Backend MQTT | superuser; publishes to any `home/#`; already subscribes `home/#` and persists to `device_states` |
| HMAC infra | `hmac`+`sha2`+`base64` deps present; signed tokens in `backend/src/tokens.rs` |
| HTTP/TLS | prod terminates TLS at nginx (`nginx.conf`); backend serves :8080 behind it |
| Topics | `home/{user_id}/devices/{device_id}/{suffix}`; ACL allows `home/{username}/…` |
| Device auth | MQTT user = `user.id`, pass = `user.mqtt_secret` |
| Firmware **today** | **generated per room in the frontend** (`frontend/src/app/rooms/view/page.tsx → generateCode`), one self-contained `.ino`, PubSubClient + `WiFiClientSecure` with `setInsecure()`, hand-flashed by the user |
| Device model | `templates` → `template_components` (has `component_type`, `topic_suffix`, `cmd_suffix`, `config`, grid pos) → `managed_devices` → `device_states` |
| Deploy | docker-compose (`docker-compose.yml`), shared volumes; SQLite on disk |

The existing `generateCode` is the seed of the new generator — but it inlines
*everything* (WiFi, MQTT, reconnect, per-component handlers) into one growing file.
We move that boilerplate into a **library** and reduce the generated file to
config + glue.

## 3. Target architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│ Web editor (Next.js)                                                   │
│  • Config builder: toggles / sensors / pins   (v1)                     │
│  • Full source editor                          (later)                 │
└───────────────┬───────────────────────────────────────────────────────┘
                │ save config / source, "Build & Deploy"
                ▼
┌──────────────────────────────┐      enqueue      ┌────────────────────┐
│ Backend (actix)              │ ────────────────► │ Build worker        │
│  • device_source (config)    │                   │  (container)        │
│  • firmware_builds (queue)   │ ◄──────────────── │  arduino-cli +      │
│  • signs artifact, registers │   .bin + sha256   │  ESP32 core + cache │
│  • MQTT trigger              │                   │  generates sketch   │
│  • HTTPS download (signed)   │                   │  from config        │
│  • home/# → reporting        │                   └────────────────────┘
└──────┬───────────────────────┘
       │ MQTT ota/cmd            ▲ HTTPS GET /firmware/.../binary (cert-pinned)
       ▼                         │ + Ed25519 verify
┌────────────────────────────────────────────┐
│ ESP32 running the Nexora library            │
│  • config-driven base sketch                │
│  • OTA: download → verify sig+sha → apply   │
│  • reports fw + ota/status over MQTT        │
└────────────────────────────────────────────┘
```

## 4. Firmware monorepo layout (`firmware/`)

```
firmware/
  library/NexoraDevice/          # the reusable Arduino library
    library.properties
    src/
      NexoraDevice.h / .cpp      # WiFi+MQTT+reconnect+ping/pong, lifecycle
      NexoraOTA.h / .cpp         # OTA: cmd parse, HTTPS download, verify, apply, rollback, report
      NexoraConfig.h             # config struct (components, pins, sensor types)
      components/                # Toggle, Sensor(DHT/DS18B20/analog…), AC(IR), TV(IR)
      crypto/                    # Ed25519 verify + sha256 (or wrap mbedTLS)
    examples/Basic/Basic.ino
  sketch/                        # the thin base sketch the generator fills in
    nexora_device.ino.tmpl       # template the build service renders from config
  boards/
    partitions_ota.csv           # dual-app OTA partition table (REQUIRED)
    platformio.ini / sketch.json # board + core + lib version pins
  build/
    Dockerfile                   # arduino-cli/PIO + ESP32 core baked in
    build.sh                     # render template → compile → emit .bin + sha256
  certs/
    server_ca.pem                # pinned into firmware for TLS validation
    ota_public_key.h             # Ed25519 public key embedded for image verify
  README.md
```

### 4.1 Nexora ESP library (`NexoraDevice`)

Moves all boilerplate out of the generated file. Public API (illustrative):

```cpp
#include <NexoraDevice.h>

NexoraDevice dev({
  .wifiSsid   = WIFI_SSID,
  .wifiPass   = WIFI_PASS,
  .broker     = "iot.trackbudget.app",
  .mqttPort   = 8883,
  .userId     = USER_ID,
  .mqttSecret = MQTT_SECRET,
  .deviceId   = DEVICE_ID,
  .fwVersion  = FW_VERSION,
});

void setup() {
  dev.addToggle ("led",  /*pin*/ 4);
  dev.addSensor ("temp", SensorType::DHT22, /*pin*/ 15);
  dev.addAC     ("ac",   /*ir pin*/ 23);
  dev.begin();          // WiFi + MQTT + OTA + ping/pong all handled inside
}

void loop() { dev.loop(); }
```

The library owns: WiFi connect/reconnect, MQTT connect with the existing topic
scheme, `ping`/`pong`, the per-component command handlers (reusing the proven
AC whole-state-JSON protocol from `frontend/src/lib/ac.ts`), state echo, periodic
sensor publish, **OTA** (`NexoraOTA`), and reporting `fw` + `ota/status`. It is
versioned via `library.properties` and pinned by the build service for
reproducibility.

### 4.2 Thin generated sketch

For **config generation (v1)** the generator emits only the `dev.addX(...)` calls
+ credentials + `FW_VERSION` from the device's config. Everything else lives in
the library. This is what makes the generated artifact small, reviewable, and
stable across feature additions (new features ship in the library, not by
rewriting every sketch).

### 4.3 Full source editing (later)

A user can switch a device to **custom** mode and edit the full sketch (and even
add files). The build service compiles whatever source is stored. The library is
still available to them (`#include <NexoraDevice.h>`), but they're free to ignore
it. This is the "don't restrict users to our scope" path. We keep the last
known-good build for rollback.

## 5. Server-side build service

The piece that makes "edit in webpage → push OTA" real.

- **Worker container** (`firmware/build/Dockerfile`): `arduino-cli` (or PlatformIO)
  with the **ESP32 core and all library versions pre-installed and pinned**, plus a
  warm **build cache** (arduino-cli build cache / `ccache`) to keep compiles in the
  ~10–60 s range. Added as a service in `docker-compose.yml`, sharing the firmware
  artifacts volume and able to read the DB / receive jobs.
- **Job flow**:
  1. User saves config/source and hits **Build & Deploy** → backend snapshots
     `device_source` into a `firmware_builds` row with `status=queued`.
  2. Worker claims the job (`queued → building`), renders the sketch from config
     (or uses the custom source), compiles against the pinned partition table
     (`partitions_ota.csv`).
  3. On success: worker emits `.bin`, computes `sha256`, **signs** the digest with
     the server **Ed25519 private key**, writes the artifact to the firmware
     volume, sets `status=success` + `version` + `sha256` + `signature` +
     `artifact_path` + build log. On failure: `status=failed` + captured log.
  4. Backend sees the successful build and proceeds to the OTA trigger (§7), either
     automatically (Build & Deploy) or when the user clicks **Deploy**.
- **Queue mechanism**: start simple — a `firmware_builds` table polled by the
  worker (works with the current SQLite + docker-compose setup, no new infra). Can
  move to a real queue later if build volume grows.
- **Reproducibility & safety**: pin core + library + arduino-cli versions; build in
  a clean workdir per job; cap build time + output size; never run user-supplied
  source with network/secrets beyond the toolchain.
- **Versioning**: `version` = semver or `cfgHash+build#`; embedded into the binary
  as `FW_VERSION` so the running device can report exactly what it runs.

## 6. Data model (Diesel migrations)

```sql
-- The current editable config/source for a device (decoupled from builds).
CREATE TABLE device_source (
    device_id    TEXT PRIMARY KEY NOT NULL REFERENCES managed_devices(id),
    mode         TEXT NOT NULL DEFAULT 'config',  -- config | custom
    config_json  TEXT NOT NULL DEFAULT '{}',      -- components + sensor types + pins
    custom_src   TEXT,                            -- full sketch when mode=custom
    updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One build = one compiled, signed artifact (the firmware "version").
CREATE TABLE firmware_builds (
    id            TEXT PRIMARY KEY NOT NULL,
    user_id       TEXT NOT NULL REFERENCES users(id),
    device_id     TEXT NOT NULL REFERENCES managed_devices(id),
    version       TEXT NOT NULL,
    source_kind   TEXT NOT NULL,        -- generated | custom
    config_json   TEXT,                 -- snapshot at build time
    status        TEXT NOT NULL DEFAULT 'queued', -- queued|building|success|failed
    log           TEXT,                 -- compiler output
    artifact_path TEXT,                 -- .bin location on the firmware volume
    size          INTEGER,
    sha256        TEXT,
    signature     TEXT,                 -- base64 Ed25519 over sha256
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Per-device OTA runtime state.
CREATE TABLE device_firmware (
    device_id        TEXT PRIMARY KEY NOT NULL REFERENCES managed_devices(id),
    current_build_id TEXT REFERENCES firmware_builds(id),
    target_build_id  TEXT REFERENCES firmware_builds(id),
    current_version  TEXT,
    ota_status       TEXT NOT NULL DEFAULT 'idle', -- idle|pending|downloading|applying|success|failed
    ota_progress     INTEGER NOT NULL DEFAULT 0,
    last_error       TEXT,
    last_ota_at      TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Append-only timeline → powers the "which devices updated" report.
CREATE TABLE ota_events (
    id          TEXT PRIMARY KEY NOT NULL,
    device_id   TEXT NOT NULL,
    user_id     TEXT NOT NULL,
    build_id    TEXT,
    version     TEXT NOT NULL,
    phase       TEXT NOT NULL,   -- triggered|downloading|applied|rebooted|failed
    detail      TEXT,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

Binaries live on a **mounted volume** (not in SQLite); the firmware artifacts dir
is shared between backend and the build worker.

## 7. Trigger, download, and "verify our server as the source"

### 7.1 MQTT trigger (backend → device)

Publish to `home/{user_id}/devices/{device_id}/ota/cmd` (existing ACL covers it):

```jsonc
{
  "build_id": "…",
  "version": "1.4.0",
  "url": "https://api.trackbudget.app/firmware/<build_id>/binary?device_id=…&token=…",
  "sha256": "…",
  "size": 1048576,
  "signature": "<base64 Ed25519 over sha256>",
  "expires": 1739551999
}
```

Device subscribes to its `ota/cmd` (handled inside `NexoraOTA`). The `sha256` and
`signature` travel over the authenticated MQTT channel, independent of the HTTPS
download.

### 7.2 HTTPS download (backend route)

`GET /firmware/{build_id}/binary?device_id=…&token=…`

- **Token auth**: short-lived HMAC token (via `tokens.rs`) over
  `(device_id, build_id, exp)`, minted in the trigger. Endpoint validates
  signature + expiry + ownership. No long-lived creds on the wire.
- ESP-friendly: correct `Content-Length`, `X-Firmware-Sha256`, optional `Range`.

### 7.3 Three-layer "came from our server" verification (device side)

1. **TLS with pinned CA** — the device uses `WiFiClientSecure` with our CA pinned
   (`firmware/certs/server_ca.pem`), **not** `setInsecure()`. The download path
   must validate the server identity (we are flashing executable code).
2. **SHA-256** — after download, the image digest must equal the `sha256` from the
   (authenticated) MQTT trigger.
3. **Ed25519 signature** — the image's digest must verify against the **public key
   embedded in the firmware** (`ota_public_key.h`), proving it was signed by our
   build service. This is the strongest sense of "verify our server as the source":
   even a compromised URL or CDN can't ship an image we didn't sign.

All three must pass before the new image is marked bootable.

## 8. Device-side OTA (`NexoraOTA`)

On `ota/cmd`:

1. Publish `…/ota/status` = `{"phase":"downloading"}`.
2. `httpUpdate.update(securePinnedClient, url)` streams into the inactive OTA
   partition (requires `partitions_ota.csv`).
3. Verify **sha256** + **Ed25519 signature** (§7.3). Abort + report on mismatch.
4. Mark bootable, publish `{"phase":"applied"}`, reboot.
5. On boot, report running version (retained `…/fw`); after a health check
   (WiFi+MQTT OK) call `esp_ota_mark_app_valid_cancel_rollback()`.
6. **Rollback**: if the new image fails to boot/connect within a watchdog window,
   the ESP32 bootloader reverts to the previous partition; report `failed` when
   reachable.

## 9. Reporting pipeline

- Device publishes phases to `…/ota/status` and version to retained `…/fw`.
- The backend **already subscribes `home/#`** (`backend/src/web.rs`). Extend that
  handler: when `suffix` starts with `ota/` or equals `fw`, write `ota_events` and
  update `device_firmware` (current/target/status/progress/error) instead of
  treating it as a generic device state.
- `GET /ota/report` (per build or per device) joins
  `device_firmware`/`firmware_builds`/`ota_events` → per-device rows +
  success/failed/pending counts → answers **"which devices got updated"**.

## 10. Frontend (web editor + OTA UI)

- **Config editor (v1)**: extend the existing room/layout editor
  (`frontend/src/app/rooms/view/page.tsx`) so each component gets a **GPIO pin** and
  sensors get a **sensor type** (DHT11/DHT22/DS18B20/analog…). The "Code" tab's
  `generateCode` is replaced by a **preview of the thin generated sketch** plus a
  **Build & Deploy** button.
- **Build status**: show `firmware_builds.status` + compiler log on failure.
- **OTA controls**: per-device current vs available version, **Deploy** button,
  live progress from `…/ota/status` (already received via `home/{uid}/#` in
  `useMqtt.ts`); per-room / all bulk deploy.
- **Report view**: rollout outcome (counts + per-device rows) from `GET /ota/report`.
- **Full source editor (later)**: a code editor bound to `device_source.custom_src`
  with the same Build & Deploy + OTA flow.

## 11. Backend API summary

| Method | Route | Purpose |
|---|---|---|
| GET/PUT | `/devices/{id}/source` | read/save config or custom source (`device_source`) |
| POST | `/devices/{id}/build` | snapshot source → enqueue `firmware_builds` |
| GET | `/devices/{id}/builds` | build history + status/log |
| POST | `/devices/{id}/ota` | trigger OTA of a build (mint token, MQTT publish) |
| POST | `/ota` | bulk OTA (room/all), staggered |
| GET | `/firmware/{build_id}/binary` | **device** download (token-auth, signed image) |
| GET | `/ota/report` | rollout report |

Internal: build worker claims/updates `firmware_builds`; `home/#` handler feeds
reporting.

## 12. Security

- **Flashing executable code** → integrity + authenticity are mandatory: **TLS CA
  pinning + sha256 + Ed25519 signature** (§7.3). Sign in the build worker; verify
  on device.
- **Expiring, scoped download tokens** (device+build).
- **Build isolation**: clean per-job workdir, pinned toolchain, time/size caps;
  treat custom source as untrusted input to the compiler (no secret access).
- **Rollback** on bad boot; watchdog.
- **Staggered rollouts** + **channels/canary** later to bound blast radius.
- **Partition scheme**: ship `partitions_ota.csv` from day one (dual app + otadata).

## 13. Phasing

- **Phase 0 — Firmware foundation.** Create `firmware/`: `NexoraDevice` library
  (port the proven logic out of `generateCode`), thin base sketch, OTA partition
  table, board/lib version pins, embedded CA + Ed25519 public key. Build it locally
  with `arduino-cli`; flash one device manually as the new baseline.
- **Phase 1 — Build service.** `firmware/build` container (toolchain + cache) +
  `firmware_builds` queue + signing + artifact volume; `docker-compose` service.
  Prove: config JSON → generated sketch → signed `.bin`.
- **Phase 2 — Device OTA core.** `NexoraOTA`: `ota/cmd` → download (pinned TLS) →
  verify sha+signature → apply → rollback; report `fw` + `ota/status`. Prove
  end-to-end on one device.
- **Phase 3 — Trigger + reporting (backend).** `/devices/{id}/build|ota`, `/ota`,
  `/firmware/{id}/binary`, signed tokens; extend `home/#` handler →
  `device_firmware`/`ota_events`; `/ota/report`.
- **Phase 4 — Web config editor + OTA UI.** Pins + sensor types in the editor,
  generated-sketch preview, Build & Deploy, per-device/bulk OTA, live progress,
  report view.
- **Phase 5 — Full source editing.** `custom` mode + raw source editor, building
  arbitrary sketches, same OTA flow.
- **Phase 6 — Hardening.** Channels/canary, staggering, optional Secure Boot +
  flash encryption, build-cache tuning.

## 14. Risks & open questions

- **Existing hand-flashed devices** have no OTA partition layout → one-time manual
  reflash onto the new baseline (Phase 0). Unavoidable for deployed units.
- **Build service is real infra**: a ~GB toolchain image, build minutes, a worker,
  caching. The decision is made (server-side); cost/throughput must be sized.
- **`setInsecure()` today** must become CA-pinned TLS on the OTA download path.
- **Cert/key rotation**: pinned CA and Ed25519 key are embedded in firmware →
  rotating them requires an OTA *before* the old ones expire. Plan a rotation
  story (e.g. ship next CA alongside current).
- **Custom source = arbitrary compiler input**: sandbox the build; cap resources;
  consider what happens when a user's custom build bricks a device (rollback
  covers boot failures, not logic that connects-then-misbehaves).
- **Build reproducibility**: pin everything; a silent core/lib bump could change
  behavior across rebuilds.
- **Binary storage growth**: artifacts on a volume; add retention/GC for old builds.

## 15. Acceptance criteria (Phase 1–4 / v1)

- In the web editor a user sets components + **pins** + **sensor types**, clicks
  **Build & Deploy**; the backend generates a thin sketch, compiles + signs it
  server-side, triggers OTA over MQTT.
- The device downloads over **CA-pinned HTTPS**, verifies **sha256 + Ed25519
  signature**, applies, reboots, and reports the new version.
- A tampered/unsigned/wrong-hash image is rejected; the device stays on its
  current firmware (rollback).
- The dashboard shows build status/logs, live OTA progress, and a **report of
  which devices updated** to which version.

## 16. Relationship to local-first plan

The `NexoraDevice` library is the shared home for the **local-first UDP/mDNS
stack** too (`plan-local-first-communication.md`). Building the OTA + library
foundation first means the local-first stack can later ship **as an OTA update**
to the fleet rather than requiring manual reflashes.
