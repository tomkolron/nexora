# Nexora Architecture Overview

> **Last updated:** 2026-06-20

Nexora is an IoT smart-home platform that lets users configure, deploy firmware to, and control ESP32 microcontrollers through a web/mobile dashboard. It also integrates third-party smart home ecosystems (Govee, Hue, SwitchBot, LIFX and Shelly) into a unified interface. MQTT is the real-time communication backbone connecting devices, backend, and frontend.

---

## Table of Contents

1. [Tech Stack](#tech-stack)
2. [High-Level Architecture](#high-level-architecture)
3. [Directory Structure](#directory-structure)
4. [Backend (Rust / Actix-web)](#backend-rust--actix-web)
5. [Frontend (Next.js / Capacitor)](#frontend-nextjs--capacitor)
6. [Firmware (ESP32 / PlatformIO)](#firmware-esp32--platformio)
7. [Integration Runner (Python / FastAPI)](#integration-runner-python--fastapi)
8. [Database Schema](#database-schema)
9. [API Endpoints](#api-endpoints)
10. [MQTT Topic Scheme](#mqtt-topic-scheme)
11. [Core Flows](#core-flows)
12. [Security Model](#security-model)
13. [Deployment](#deployment)

---

## Tech Stack

| Layer | Technology |
|---|---|
| Backend API | Rust (edition 2024), Actix-web 4.4, Tokio |
| ORM / DB | Diesel 2.1, SQLite, r2d2 connection pool |
| MQTT Broker | Mosquitto with `mosquitto-go-auth` HTTP plugin |
| MQTT Client (backend) | rumqttc 0.24 |
| Integration Sidecar | Python 3.12, FastAPI |
| Frontend | Next.js 14 (App Router), React 18, TypeScript |
| UI Framework | Chakra UI v2, Framer Motion, React Grid Layout, Recharts |
| Mobile | Capacitor 8 (Android + iOS) |
| Firmware | Arduino / C++17, PlatformIO, custom NexoraDevice library |
| BLE Provisioning | Web Bluetooth / Capacitor BLE |
| Auth | Google OAuth 2.0, email + password (Argon2id), HMAC-SHA256 session tokens |
| Encryption | AES-256-GCM (integration credentials at rest) |
| Deployment | Docker Compose, Nginx reverse proxy, GitLab CI/CD |

---

## High-Level Architecture

```
                         +------------------+
                         |   Cloudflare     |
                         |   (DNS + TLS)    |
                         +--------+---------+
                                  |
                         +--------+---------+
                         |      Nginx       |
                         | (reverse proxy)  |
                         | HTTPS + MQTTS    |
                         +---+---------+----+
                             |         |
              +--------------+    +----+-------------------+
              |                   |                        |
    +---------v--------+  +------v-------+  +--------------v---------+
    |    Frontend       |  | Mosquitto   |  |  Backend (Rust)        |
    |  (Next.js 14)     |  | MQTT Broker |  |  Actix-web API         |
    |  port 3000        |  | port 1883   |  |  port 8080             |
    +---------+---------+  +------+-------+  +---+--------+----------+
              |                   |              |        |
              |    WebSocket      |    TCP/MQTTS |        | HTTP
              +--------->---------+<-------------+        |
                                  |                       |
                                  |              +--------v-----------+
                          +-------v--------+     | Integration Runner |
                          |   ESP32        |     | (Python/FastAPI)   |
                          |   Devices      |     | port 8000          |
                          +----------------+     +--------------------+
                                                          |
                                                 +--------v----------+
                                                 | Third-Party APIs  |
                                                 | Govee, Hue, LIFX  |
                                                 | SwitchBot, etc.   |
                                                 +-------------------+
```

**Communication paths:**
- **Browser/App <-> Backend**: REST over HTTPS (API calls, auth)
- **Browser/App <-> Mosquitto**: MQTT over WebSocket (real-time state)
- **ESP32 <-> Mosquitto**: MQTT over TLS (port 8883, device telemetry + commands)
- **Backend <-> Mosquitto**: MQTT over TCP (subscribes to `home/#`, publishes OTA/commands)
- **Backend <-> Integration Runner**: HTTP (plugin validation, device discovery, commands)
- **Mosquitto <-> Backend**: HTTP callbacks (MQTT auth/ACL delegation)

---

## Directory Structure

```
nexora/
├── backend/                    # Rust API server
│   ├── Cargo.toml
│   ├── diesel.toml
│   ├── Dockerfile
│   ├── migrations/             # 15 Diesel SQL migrations
│   ├── src/
│   │   ├── main.rs             # Entry point
│   │   ├── lib.rs              # Module declarations
│   │   ├── web.rs              # HTTP server + MQTT client setup + routes
│   │   ├── db.rs               # Connection pool + migration runner
│   │   ├── schema.rs           # Diesel-generated table definitions
│   │   ├── tokens.rs           # HMAC-SHA256 session tokens
│   │   ├── crypto.rs           # AES-256-GCM encryption
│   │   ├── auth_codes.rs       # One-time mobile auth codes
│   │   ├── users/              # User model, OAuth, profile
│   │   ├── devices/            # Device states, MQTT auth, sensor readings
│   │   ├── templates/          # Rooms, components, managed devices
│   │   ├── commands/           # Scene/command management
│   │   ├── ota/                # Settings delivery, generic images, OTA push
│   │   └── integrations/       # Third-party integration management
│   └── integration_runner/     # Python sidecar
│       ├── main.py             # FastAPI app + plugin loader
│       ├── plugin_base.py      # Abstract plugin interface
│       ├── bridge_client.py    # HTTP-over-MQTT bridge client
│       └── plugins/            # 10 integration plugins
│
├── frontend/                   # Next.js 14 web + Capacitor mobile
│   ├── src/
│   │   ├── app/                # App Router pages
│   │   ├── components/         # ~31 React components
│   │   ├── lib/                # API client, BLE, commands, MQTT config
│   │   ├── hooks/              # useMqtt, useIsWide, useKeyboardShortcuts
│   │   ├── contexts/           # Modal + Theme contexts
│   │   └── theme.ts            # Chakra dark theme
│   ├── android/, ios/          # Capacitor native shells
│   └── capacitor.config.ts
│
├── firmware/                   # ESP32 device firmware
│   ├── platformio.ini          # Build config
│   ├── library/NexoraDevice/   # Core device library (WiFi, MQTT, sensors, OTA, BLE)
│   ├── protocols/              # Protocol implementations (AUX AC cloud)
│   ├── sketch/                 # generic.cpp (the image every device runs), nexora_roots.h
│   └── boards/, keys/          # Partition tables, OTA signing keys
│
├── mosquitto/config/           # Mosquitto broker config
├── docs/                       # Planning docs + this file
├── scripts/                    # Dev/prod startup, APK build, key generation
├── docker-compose.yml          # Production (5 services)
├── docker-compose.dev.yml      # Development
├── nginx.conf                  # Reverse proxy + MQTTS termination
└── .gitlab-ci.yml              # CI/CD pipeline
```

---

## Backend (Rust / Actix-web)

### Module Structure

Each domain module follows a consistent pattern:

```
module/
├── mod.rs       # Re-exports
├── models.rs    # Diesel Queryable/Insertable structs, API request/response types
├── db.rs        # Database query functions
└── web.rs       # HTTP handler functions (route handlers)
```

### Modules

| Module | Responsibility |
|---|---|
| `users` | Google OAuth flow, email + password sign-up/sign-in (`account.rs`, `password.rs`), user creation/lookup, profile |
| `devices` | MQTT broker auth (Mosquitto go-auth callbacks), device state persistence, sensor reading storage with auto-pruning (5000 rows per topic) |
| `templates` | Room and component CRUD, managed device assignment, grid layout persistence |
| `products` | Products we sell (`products.json`) and their units: factory registration, QR setup codes, adding a unit to a home |
| `commands` | Scene commands -- named sets of component-to-state mappings |
| `automations` | Server-side timers (one-shot / weekly) and presence rules (arrive / leave via LAN scans); background runner. See `docs/automations.md` |
| `health` | Home health: per-device connectivity/vitals (`device_health`), connection history (`device_events`, 30-day / 1000-per-device retention), diagnosed issues (`health_issues`). A monitor thread pings quiet devices, marks unresponsive ones offline and re-evaluates every home each minute |
| `ota` | Device updates: settings documents from component config (`settings.rs`), the CI-built generic images (`release.rs`), OTA push over MQTT, progress tracking. Nothing is compiled on the server |
| `integrations` | Third-party integration CRUD, credential encryption, delegates to Python sidecar for device discovery and command execution |
| `tokens` | HMAC-SHA256 session, firmware-download and device tokens (sessions: 7-day TTL, revocable via `users.session_version`) |
| `login_throttle` | In-memory lockout / backoff after failed password checks (per email+network, per email, per device, per user) |
| `crypto` | AES-256-GCM encrypt/decrypt for integration credentials |
| `email` | Outgoing email through Resend (`RESEND_API_KEY` + `EMAIL_FROM`); `EMAIL_DELIVERY=log` logs instead (dev). Codes live in `email_codes` (keyed hash, 10 min, 5 attempts, 1 per minute and 5 per hour per address) — `users/email_codes.rs` |
| `auth_codes` | In-memory one-time code store for mobile OAuth (60-second TTL) |

### Entry Point (`web.rs`)

`web.rs` is the central orchestrator. It:
1. Initializes the database pool and runs migrations
2. Creates a shared MQTT client (rumqttc `AsyncClient`)
3. Spawns a background Tokio task for the MQTT event loop (subscribes to `home/#`)
4. Spawns a background Tokio task for integration polling (30-second cycle)
5. Registers all HTTP routes with Actix-web
6. Configures CORS, rate limiting, and cookie sessions

### MQTT Event Loop

The backend subscribes to `home/#` and processes every incoming message:

| Topic Pattern | Action |
|---|---|
| `home/{uid}/devices/{did}/fw` | Record firmware version in `device_firmware` |
| `home/{uid}/devices/{did}/ota/status` | Record OTA progress/result in `device_firmware` + `ota_events` |
| `home/{uid}/devices/{did}/log` | Debug log (not persisted) |
| `home/{uid}/devices/{did}/status` = "online" | Auto-trigger pending OTA if any |
| `home/{uid}/devices/{did}/pong` | Ignored (frontend liveness); refreshes last-seen |
| `home/{uid}/devices/{did}/status`, `/health` | Connection events + vitals in `device_health` / `device_events` |
| `home/{uid}/devices/{did}/bridge/*` | Ignored (bridge traffic) |
| Everything else | Upsert to `device_states`; if numeric and charted, also insert to `sensor_readings` |

---

## Frontend (Next.js / Capacitor)

### Rendering Strategy

All pages use `'use client'` -- the app is fully client-side rendered. There is no SSR or server component usage.

### State Management

- **SWR** for API data fetching with automatic revalidation
- **React useState** for local component state
- **Custom `useMqtt` hook** for real-time MQTT state (wraps `mqtt` npm over WebSocket)
- **Context providers** for modals and theme

### Key Pages

| Route | Purpose |
|---|---|
| `/dashboard` | Main view: draggable room cards with live device state, scene command buttons |
| `/rooms` | Room list (create, rename, delete) |
| `/rooms/view?id=X` | Room detail: component grid editor, firmware builder, device debug panel |
| `/devices` | ESP32 device management, BLE provisioning, decommission |
| `/commands` | Scene command CRUD |
| `/integrations` | Third-party integration setup and device management |
| `/provision` | Standalone BLE provisioning flow |
| `/login`, `/signup` | Google or email + password sign-in / sign-up (shared `LoginSignup`) |
| `/profile` | Name, email, avatar, sign-in methods, add/change password, sign out (everywhere) — `shared/ui/src/screens/ProfileScreen.tsx` |

### Mobile Architecture

Capacitor wraps the Next.js static export into native Android/iOS shells. Platform-specific behavior:
- **Auth**: Deep-link callback (`com.nexora.app://callback`) + Capacitor Preferences for token storage
- **BLE**: `@capacitor-community/bluetooth-le` plugin for device provisioning
- **Navigation**: `MobileHeader` + `MobileTabBar` replace desktop `NavBar`

---

## Firmware (ESP32 / PlatformIO)

### NexoraDevice Library

The `library/NexoraDevice/` package provides the full device runtime:

| File | Responsibility |
|---|---|
| `NexoraConfig.h` | Component and device configuration structs |
| `NexoraDevice.h/.cpp` | Main runtime: WiFi connect, MQTT connect, sensor loops, command handling |
| `NexoraBLEProv.h/.cpp` | BLE provisioning: receives WiFi + MQTT credentials over BLE |
| `NexoraBridge.h/.cpp` | HTTP-over-MQTT bridge mode for LAN device access |
| `NexoraOTA.h/.cpp` | Over-the-air update client (download + flash) |
| `NexoraAuxCloud.h` | AUX AC cloud protocol header |

### Generic Images and Settings

Every device on a board runs the same firmware: `firmware/sketch/generic.cpp`, built once per board
and version by CI (`firmware:release`, `scripts/build-firmware-release`) and shipped inside the
backend image (`/app/firmware-release`, read by `ota/release.rs`). Nothing per device is compiled
in. Credentials come from setup; components, startup rules, timezone and status LED come as
**settings**: a JSON document (`ota/settings.rs`) the backend keeps retained on
`home/{home}/devices/{device}/settings`. The device saves it to NVS and restarts into it
(`NexoraSettings.cpp`), and reports the rev it runs on `settings/applied`. The settings topic is
the device's and the server's alone (it can hold an AUX cloud login). Boards with no generic image
(today esp32dev and esp32s3) aren't supported for updates.

### Products

Units we sell are flashed with their board's generic image carrying their factory settings (their
components with their own pins, LED, and the server's broker), written into a reserved block of the
image by `products/factory_image.rs`; see "Products we sell" under API Endpoints.

### Supported Hardware

- **Boards**: ESP32-DevKit, ESP32-C3 SuperMini
- **Sensors**: SHTC3, DHT11, DHT22, DS18B20
- **Actuators**: Relay/LED (GPIO toggle), IR transmitter (AC/TV protocols)
- **Protocols**: AUX Cloud AC, LG WebOS TV (local WebSocket)

---

## Integration Runner (Python / FastAPI)

### Plugin Architecture

Every integration plugin extends `PluginBase` (ABC) and implements:

```python
class PluginBase(ABC):
    async def validate(config: dict) -> dict          # Verify credentials
    async def list_devices(config: dict) -> list      # Discover devices
    async def get_states(config: dict, devices) -> dict  # Poll current states
    async def send_command(config: dict, device, command, params) -> dict  # Control device
```

### Available Plugins

| Plugin | Protocol | Auth Method |
|---|---|---|
| `govee` | Cloud REST API | API key |
| `hue` | Local HTTP (Bridge) | IP + username token |
| `switchbot` | Cloud REST API | Token + secret (HMAC) |
| `lifx` | Cloud REST API | OAuth token |
| `shelly` | Local HTTP | IP address |

### Bridge Client

`bridge_client.py` routes HTTP requests through ESP32 devices over MQTT. This enables the cloud-hosted sidecar to reach LAN-only devices (e.g., a Hue Bridge on the user's local network) by relaying requests through an ESP32 running bridge firmware.

---

## Database Schema

### Entity-Relationship Summary

```
users
  |-- 1:N --> templates (rooms)
  |             |-- 1:N --> template_components (CASCADE)
  |             |-- 1:N --> managed_devices (nullable FK)
  |             |-- 1:N --> integration_devices (room assignment, nullable FK)
  |
  |-- 1:N --> commands (scenes)
  |-- 1:N --> integrations
  |             |-- 1:N --> integration_devices (CASCADE)
  |
  |-- 1:N --> managed_devices
  |             |-- 1:1 --> device_firmware
  |             |-- 1:N --> firmware_builds
  |
  |-- 1:N --> device_states (composite PK: user_id + device_id)
  |-- 1:N --> sensor_series --> sensor_readings (raw, 24 h) + sensor_rollups (5-min means, 7 days)
```

### Tables

| Table | Purpose | Key Fields |
|---|---|---|
| `users` | User accounts | id, email (unique), vendor (`Google` = Google sign-in linked), password_hash (Argon2id, nullable), session_version, mqtt_secret, home_commands_position |
| `templates` | Rooms | id, user_id, name, position |
| `template_components` | Room components | id, template_id, component_type, topic_suffix, config (JSON), grid layout |
| `managed_devices` | ESP32 devices | id, user_id, template_id (nullable), name |
| `device_units` | Units we sold, registered at the factory | serial (chip MAC) PK, model, code_hash (sha256 of the setup code), home_id/device_id once added (cleared by decommissioning) |
| `device_states` | Last-known device state | (user_id, device_id) PK, state |
| `sensor_series` | One per (home, device, topic) with history | id, user_id, device_id, topic (unique) |
| `sensor_readings` | Raw sensor readings, last 24 h | series_id, recorded_at (unix s), value; index (series_id, recorded_at) |
| `sensor_rollups` | 5-minute means of older readings, kept 7 days | (series_id, bucket) PK, value, samples |
| `commands` | Scene definitions | id, user_id, actions (JSON), show_on_home |
| `firmware_builds` | Build artifacts + status | id, device_id, version, status, artifact_path |
| `device_firmware` | Per-device OTA state | device_id PK, current/target version, ota_status, progress |
| `ota_events` | OTA audit log | device_id, version, phase, detail |
| `integrations` | Third-party configs | id, user_id, kind, config (encrypted), status |
| `integration_devices` | Discovered third-party devices | id, integration_id, external_id, state, room_id, position |

---

## API Endpoints

### Authentication

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/auth/google` | Initiate Google OAuth (state=web, tauri, mobile or desktop:<port>; `?link=` connects Google to the signed-in account) |
| `GET` | `/auth/google/callback` | OAuth callback (set cookie or mobile redirect) |
| `POST` | `/auth/signup/start` | Emails a 6-digit code to `{email}` → `202 {verification: "email"}` (an address with an account gets a "you already have an account" email instead, same answer); `200 {verification: "none"}` when email is off |
| `POST` | `/auth/signup` | Email + password sign-up `{email, password, name?, code}` → `{token, user}` + session cookie (`code` required while email is on) |
| `POST` | `/auth/password/forgot` | Emails a reset code to `{email}` if it has an account (`202` either way; `503 email_unavailable` when email is off) |
| `POST` | `/auth/password/reset` | `{email, code, new_password}` → sets the password, signs out every other session, `{token, user}` + session cookie |
| `POST` | `/auth/login` | Email + password sign-in `{email, password, remember?, trusted_token?}` → `{token, user}` + session cookie. A device that isn't remembered gets `202 {verification: "email_code", challenge}` and a 6-digit code by email instead (not when email is off) |
| `POST` | `/auth/login/verify` | `{challenge, code, remember}` → signed in; with `remember`, also a 14-day "remember this device" token (`nexora_trusted` cookie / `trusted_token`) that skips the code. Not extended by use; a password change or "sign out everywhere" ends it |
| `POST` | `/auth/login/resend` | `{challenge}` → a new code (once a minute, 5 an hour) |
| `GET` | `/auth/signout` | Clear session, redirect to /login |
| `GET` | `/exchange` | Exchange one-time code for session token (mobile) |

All `/auth/*` routes share the per-IP rate limit. Password errors are generic
(`401 invalid_credentials` for wrong password, unknown email, or a Google-only
account). Five failures in 15 minutes lock that *email + client network*
(IPv4 /24, IPv6 /48) for 15 minutes (`429 locked_out`, also for unknown
emails). Past 50 failures per email across all networks, attempts for that
email are spaced out (1 s doubling to 30 s, one at a time); a network with no
recent failures for that email bypasses the spacing until its first failure, at
most 15 times per email per 15 minutes (so rotating through fresh networks, e.g.
a proxy pool, doesn't buy unbounded guesses). Devices that signed in before send a signed device
token (`nexora_device` cookie on web, `device_token` in the body from the app;
bound to the email and the account's `session_version`, so a password change or
"sign out of all devices" withdraws it) and skip the per-email slowdown.
Residual trade-off: under a sustained distributed attack that keeps spending the
bypass budget, an owner on a brand-new device without a device token may have to
wait for the backoff (up to ~30 s between attempts, with `Retry-After`); devices
that signed in before are unaffected.
Attempts are reserved before the Argon2 check, so parallel guesses count.

### Shared homes

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/home/members` | Owner and members of the caller's home, with roles (limits shown to owner/admins and to each member for themselves) |
| `PUT` | `/home/members/{user_id}` | Change a member's `role` and/or `access` limits (owner/admin; only the owner touches admins) |
| `DELETE` | `/home/members/{user_id}` | Remove a member (owner/admin), or `me` to leave |
| `GET` | `/home/invites` | Pending invites (owner/admin) |
| `POST` | `/home/invites` | `{email, role, access?}` → emails the invitee a single-use link valid 7 days (worded for whether the address already has an account) → `{…, sent: true}`; the link is never returned to the inviter. Without email on the server: `sent: false` plus `{url, token}` to share. A new invite to the same address replaces the old one; 20 invite emails per home per hour |
| `DELETE` | `/home/invites/{id}` | Cancel an invite |
| `POST` | `/home/invites/{id}/resend` | Emails it again with a new link (the old one stops working) and a fresh week; once a minute |
| `GET` | `/invites/{token}` | Public preview: home name, inviter, role, invited `email`, `has_account`; signed in, also `signed_in_as` and `join_problem` (`wrong_account`, `has_own_home`, `already_member`, `own_home`) |
| `POST` | `/invites/{token}/accept` | Join, signed in as the invited address (not for accounts that already have rooms/devices or a home) |
| `POST` | `/invites/{token}/signup` | `{name?, password}`: creates the invitee's account and joins in one step, signed in. The emailed link proves the address, so no code. Only for addresses without an account (`409 account_exists`: sign in instead) |
| `POST` | `/invites/{token}/decline` | The invitee says no; the link stops working |

`GET /users/me` includes `home: {id, role, owner_name, shared, restricted, access, lan_keys}`:
`access` is the caller's own limits; `lan_keys` (device id → key) signs direct LAN control, sent
to the owner only.
Devices get their own login for setup from `POST /devices/{id}/login` (owner and admins; see
Device logins below).

App side (`shared/ui/src/lib/home.ts`): MQTT topics use `home.id` while the MQTT login stays the
account's own; LAN direct control is owner-only; the local-first copies (IndexedDB, SQLite) are kept
per account *and* home, so joining or leaving starts from a full snapshot. Pages: **People**
(`/people`: members, roles, limits, invite links) and the invite landing page (`/invite?token=…`,
public: sign up or in, join, get the app).

### Products we sell (QR setup)

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/units/lookup` | Public. `{code}` → `{model, name, ble_name, claimed}`. Wrong codes count against the caller's network (10 per 15 minutes) |
| `POST` | `/units/claim` | Owner/admin. `{code, room_id \| room_name, name?}` → adds the unit as a device in that room, with its components tied to it (`201`); again from the same home returns the same device (`200`), with no room needed; `409 claimed_elsewhere` while it's in another home. Only decommissioning the device (`POST /devices/{id}/decommission`, which also wipes its Wi-Fi and login) frees the unit; a deleted device can be added again to the same home only |
| `GET` | `/admin/products` | App admin. Models with their board (chip, flash offsets) and default pins |
| `POST` | `/admin/firmware` | App admin. `{model, pins}` → `{id, status: "ready" \| "failed"}`: the board's generic image with that unit's factory settings written in (no compiling); then fetch `/admin/firmware/{id}/{bootloader\|partitions\|firmware}` |
| `POST` | `/admin/units` | App admin. `{model, mac, pins, force?}` → `{serial, pins, code, setup_url, ble_name}`; registering a chip again issues a new code (the old label stops working); a unit in someone's home needs `force` |

App admins are the emails in `NEXORA_APP_ADMINS`; every `/admin/*` route is a 404 for anyone else,
and `/users/me` says `app_admin: true` for them.

A unit's serial is its chip MAC. The factory panel (`/admin/factory`, Chrome on a desktop) gets the
unit's firmware (the generic image with factory settings from `backend/src/products/products.json`
and the unit's pins), flashes it over USB (Web Serial), reads the
MAC, registers the unit and shows its QR label (`{FRONTEND_URL}/setup?c=<code>`) to print. The code
is shown once and stored only as a hash; a lost label means registering the unit again. Units boot
into Bluetooth setup as `Nexora DDEEFF` (last 3 MAC bytes), and their firmware only trusts the
pinned root certificates in `firmware/sketch/nexora_roots.h` and only installs signed updates.

App side: `/setup` (`shared/ui/src/screens/SetupScreen.tsx`, public) reads the code from the link, or
from the camera (BarcodeDetector) or typing when opened from **Devices → Add device**. It gets the
person signed up or in, adds the unit to a room, connects over Bluetooth to that unit's name only,
sends Wi-Fi plus the device id and the unit's own login (returned by the claim), then waits for it on
`/home-health`.
Bluetooth works in Chrome (Android, desktop) and the desktop app; the phone apps have no Bluetooth
plugin yet, so the page says to use one of those.

### Users

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/users/me` | Get authenticated user profile + MQTT credentials + `auth_methods {google, password}` |
| `PUT` | `/users/me` | Change display name `{name}` |
| `POST` | `/users/me/password` | Set or change password `{current_password?, new_password}`; revokes other sessions, returns a new `{token}` |
| `POST` | `/users/me/sessions/revoke` | Sign out every session, including this one |
| `POST` | `/users/me/google/link` | Single-use link intent `{link}` (10 min) for `/auth/google/login?link=…` |
| `POST` | `/users/me/google/link/complete` | Native apps finish a link with the completion code from the callback `{code}` |

### Rooms (Templates)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/templates` | List all rooms |
| `POST` | `/templates` | Create room |
| `PUT` | `/templates/reorder` | Reorder dashboard layout |
| `GET` | `/templates/{id}` | Get room with components |
| `PUT` | `/templates/{id}` | Update room |
| `DELETE` | `/templates/{id}` | Delete room |
| `POST` | `/templates/{id}/components` | Add component |

### Components

| Method | Path | Purpose |
|---|---|---|
| `PUT` | `/components/{id}` | Update component |
| `DELETE` | `/components/{id}` | Delete component |

### Devices (ESP32)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/devices` | List all devices |
| `POST` | `/devices` | Create device |
| `GET` | `/devices/{id}` | Get device with states |
| `PUT` | `/devices/{id}` | Update device |
| `DELETE` | `/devices/{id}` | Delete device |
| `POST` | `/devices/{id}/decommission` | Wipe and unassign device |
| `GET` | `/devices/{id}/readings` | Sensor time-series data |

### OTA

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/devices/{id}/ota/build` | Update: send settings, plus the board's generic image if the device isn't on it (`400` for an unsupported board) |
| `GET`/`PUT` | `/devices/{id}/board` | The device's board (picks its generic image) |
| `POST` | `/devices/{id}/ota/upload` | Upload pre-built .bin |
| `POST` | `/devices/{id}/ota` | Push OTA to device |
| `GET` | `/devices/{id}/ota` | Get OTA status + events |
| `GET` | `/firmware/{build_id}/binary` | Download firmware artifact |

### Device health

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/home-health` | All devices (ESP32 + integrations) with status/vitals, open issues by severity |
| `POST` | `/devices/{id}/restart` | Ask a device to reboot |

### Commands (Scenes)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/commands` | List commands |
| `POST` | `/commands` | Create command |
| `PUT` | `/commands/{id}` | Update command |
| `DELETE` | `/commands/{id}` | Delete command |

### Integrations

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/integrations/plugins` | List available plugin types (with `available` / `unavailable_reason`) |
| `GET` | `/integrations` | List user's integrations |
| `POST` | `/integrations` | Validate credentials, create, and discover devices (returns `status` / `error` / `device_count`) |
| `DELETE` | `/integrations/{id}` | Delete integration |
| `GET` | `/integrations/{id}/devices` | List integration devices |
| `POST` | `/integrations/{id}/sync` | Force-sync devices |
| `PUT` | `/integrations/{id}/devices/{did}/room` | Assign device to room |
| `POST` | `/integrations/{id}/devices/{did}/command` | Control device |
| `GET` | `/integrations/all-devices` | All integration devices for user |
| `GET` | `/rooms/{rid}/integration-devices` | Integration devices in room |
| `PUT` | `/rooms/{rid}/integration-devices/order` | Reorder integration devices |

### Internal (Mosquitto Auth)

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/mqtt/auth` | MQTT user authentication |
| `POST` | `/mqtt/superuser` | MQTT superuser check |
| `POST` | `/mqtt/acl` | MQTT topic ACL check |

---

## MQTT Topic Scheme

```
home/{userId}/
  devices/{deviceId}/
    {componentKey}           # State (device publishes)
    {componentKey}_cmd       # Command (app publishes, device subscribes)
    {componentKey}/ac_cmd    # Consolidated AC command (JSON)
    {componentKey}/{field}   # AC sub-fields: power, temp, mode, fan, swing
    status                   # "online" on connect; broker publishes "offline" (last will)
    health                   # Heartbeat JSON every 60 s: rssi, uptime, heap, min_heap, reset
    restart                  # Reboot request (devices page)
    ping / pong              # Liveness heartbeat
    fw                       # Firmware version report
    ota/cmd                  # OTA manifest (backend -> device)
    ota/status               # OTA progress (device -> backend)
    nvs_clear                # Decommission signal
    log                      # Debug logs
    bridge/req               # HTTP bridge request
    bridge/res               # HTTP bridge response
  builds/{buildId}           # Build status notification
```

**ACL rule**: Users can only access topics under `home/{their_user_id}/#`.

---

## Core Flows

### Device Control

```
User taps toggle in dashboard
  -> Frontend publishes MQTT: home/{userId}/devices/{deviceId}/{cmdSuffix}
  -> ESP32 receives command, actuates relay
  -> ESP32 echoes new state: home/{userId}/devices/{deviceId}/{topicSuffix}
  -> Backend persists state to device_states table
  -> Frontend receives state via WebSocket MQTT, updates UI
```

### OTA Firmware Update

```
User clicks "Update settings"
  -> POST /devices/{id}/ota/build
  -> Backend publishes the settings (retained): home/{userId}/devices/{deviceId}/settings
  -> Device on the current generic image: saves them, restarts into them. Done.
  -> Otherwise a build row points at the release image, and (device online) the backend
     publishes the OTA manifest: home/{userId}/devices/{deviceId}/ota/cmd
     (offline: sent when it next comes online)
  -> ESP32 downloads .bin from GET /firmware/{buildId}/binary
  -> ESP32 reports progress via MQTT ota/status topic
  -> ESP32 reboots, reports version on fw topic
  -> Backend confirms update, marks OTA complete
```

### BLE Provisioning

```
User creates device via API, clicks "Sync" in UI
  -> Web Bluetooth / Capacitor BLE scans for NexoraDevice service UUID
  -> Writes characteristics: WiFi SSID, password, MQTT broker, port,
     userId, mqttSecret, deviceId
  -> Writes commit="1" to trigger NVS save + reboot
  -> ESP32 boots, connects WiFi, connects MQTT, publishes "online"
```

### Third-Party Integration Polling

```
Every 30 seconds (background Tokio task):
  -> Load all integrations from DB
  -> For each: decrypt config, call sidecar list_devices()
  -> Upsert discovered devices to integration_devices table
  -> For each: call sidecar get_states()
  -> Update device states in DB
  -> Frontend fetches via API (SWR revalidation)
```

### Authentication (Web)

```
1. User clicks "Sign in with Google"
2. GET /auth/google (state=web) -> redirect to Google
3. Google redirects to GET /auth/google/callback?code=...&state=web
4. Backend exchanges code for tokens, fetches Google user info
5. Creates or finds user by email + vendor
6. Generates HMAC-SHA256 session token (7-day TTL)
7. Sets HttpOnly session_token cookie
8. Redirects to /dashboard
```

### Authentication (Email + password)

```
1. POST /auth/login {email, password} (or /auth/signup)
2. Per-email lockout check, Argon2id verify on the blocking pool
3. Response: {token} + HttpOnly session_token cookie
4. Web uses the cookie; the Tauri app stores the token (plugin-store) and sends it as Bearer
```

### Authentication (Mobile)

```
1. App opens in-app browser to GET /auth/google?mobile=true
2. Same OAuth dance as web
3. Callback generates session token + one-time UUID code
4. Redirects to com.nexora.app://callback?code={uuid}
5. Capacitor deep-link listener catches URL
6. App calls GET /auth/exchange?code={uuid} -> receives token
7. Token stored in Capacitor Preferences, injected via Axios interceptor
```

---

## Security Model

### Authentication

- **Web**: HttpOnly, Secure, SameSite=None cookie with HMAC-SHA256 signed token
- **Mobile / desktop app**: Bearer token in Authorization header. When a Bearer header is present the cookie is ignored; native requests are sent without credentials
- **Token payload**: `{user_id, exp, iat, sv}` with 7-day expiration. `sv` must equal the
  user's `session_version`; a password change or "sign out of all devices" bumps it,
  revoking every older token. Tokens without `sv`/`iat` (issued before these existed)
  count as version 0 and as not freshly signed in.
- **Passwords**: Argon2id (m=19 MiB, t=2, p=1), random salt, PHC string in `users.password_hash`.
  Min 10 / max 128 characters, block-list of common passwords, not the email; no composition
  rules. Unknown emails verify against a dummy hash so timing doesn't reveal accounts.
  Hashing runs on the blocking pool.

### Account linking

- One account per email (case-insensitive).
- Email sign-up never attaches to an existing account (Google or password); it answers
  with a generic "couldn't create an account" message. Without email verification sign-up
  can't fully hide that an address is registered; the per-IP rate limit bounds probing.
- Google sign-in never attaches to an existing password account, because that account's
  email was never verified (an attacker could pre-register a victim's address). The callback
  refuses with `auth_error=account_exists`; the owner signs in with the password and uses
  **Profile → Connect Google**. That creates a single-use server-side intent whose id travels
  in the OAuth state. The callback consumes it and requires a Google account whose
  *verified* email matches. On web, the same browser must also present the intent user's
  session cookie. In the native apps, the callback only returns a single-use completion code,
  which the app redeems with its own Bearer token (`/users/me/google/link/complete`). So a
  victim who is sent someone else's link URL can't attach their Google identity to that
  account.
- Google identities with an unverified email never create or enter an account.
- A Google user can add a password from the profile only within 15 minutes of signing in
  (`iat`), so a stolen older session can't plant a permanent credential.
- With email on (Resend), sign-up needs a 6-digit code emailed to the address, and a forgotten
  password is reset with an emailed code (which signs out every other session). Neither step
  reveals whether an address has an account. With email off, sign-up skips the code and reset
  by email is unavailable; the backend logs a warning at startup.

### Authorization

- A **home** is identified by its owner's user id: rooms, devices, commands,
  automations, MQTT topics (`home/{home_id}/…`) and flashed firmware are all
  keyed by it. Other accounts join through invite links (`home_members`, one
  home per account) and then see that home instead of their own.
- Roles: **owner** (everything), **admin** (everything but changing the owner
  or other admins), **member** (use devices, create commands and automations),
  **guest** (use devices and run commands). Members and guests can further be
  limited per room, ESP32 or integration device to `view` or `none` (hidden);
  a device's own limit beats its room's (`member_access`).
- Every handler resolves `homes::require_home` (user + home + role + limits),
  filters every query by the home id, checks `require_manage` /
  `require_author` before changes, and hides what a limited member can't see
  (lists, room components, sync snapshots, health, readings).
- Automations run with the home's rights, so a member can only create, change,
  run, pause or delete one whose every target they control.
- Devices get their **own** MQTT login at setup (Device logins below); firmware
  carries no login at all. Update manifests (with the image's download link) go to the
  device alone, never back to the client that triggered the update.
- MQTT ACL: a user may use `home/{their_user_id}/#` (devices set up before
  device logins still log in as the owner). A member of another home may subscribe within it; the broker
  re-checks read access per delivered message, so hidden devices' topics never
  reach them. Everyone in another home, admins included, may publish only
  `…_cmd` to devices they control, `ping` to devices they can see, and
  `app/probe`, and never reads `ota/cmd`; admins are never limited and also
  read `builds/`. LAN (direct-to-device) control stays owner-only: it is
  signed with the owner's device secret.

### MQTT Auth

- Mosquitto delegates auth to backend via `mosquitto-go-auth` HTTP plugin
- Users authenticate with `user_id` (username) and `mqtt_secret` (password)
- Devices authenticate as themselves: `<home id>.<device id>` with their own secret and
  their device id as client id (`backend/src/devices/login.rs`, table `device_logins`), and
  may only use `home/<home id>/devices/<device id>/…`. Their secret goes into their build
  and over Bluetooth setup, never the owner's password; decommissioning ends it. Direct LAN
  control is signed with each device's own LAN key.
- Rotation: only the owner and admins are ever given a device's login. When an admin is
  removed, leaves or is demoted, every device in the home gets a new secret and LAN key.
  Each is sealed (AES-256-GCM, bound to the device id) with a key the device made itself
  and sends on `…/keys` (only the device may publish it, only the server may read it; the
  first one counts), and kept retained on `…/keys/new`. A device that was offline logs in
  with an older secret as `<home id>.<device id>~rekey` (client id `<device id>~rekey`),
  which may only read `keys/new`; its first login with the new secret ends the old ones.
  No person's login may touch `keys` topics. The device key lives in its own NVS namespace
  (`nexora_k`), so a Wi-Fi reset keeps it; erasing the whole flash makes a new one, and such
  a device must be set up again after the next rotation.
- Devices still logging in as the owner (its account, their device id as client id) are
  updated to the generic image automatically (`devices/migrate.rs`; up to 3 tries, 6 hours
  apart, only for devices this server has sent firmware). That image sends its key even on
  the owner's login (the broker allows that exchange, and reading its settings, from the
  device's own client id only); the server seals the device's own login to it on `keys/new`,
  and the device saves it and restarts.
- Only the backend's internal MQTT user has superuser privileges

### OTA Update Signing

- Every OTA manifest is Ed25519-signed over `version\nurl\nsha256\nsize\nexpires` with `NEXORA_OTA_SIGNING_KEY` (`backend/src/ota/signing.rs`)
- Firmware verifies it with the public key in `firmware/keys/ota_public_key.h` and refuses unsigned or mis-signed manifests (`NexoraOTA.cpp`, rweather Crypto)
- Several keys can be trusted and held at once, so the key rotates with no USB flash: devices report theirs on `ota/keys`, `/admin/ota-keys` says when an old one can go (docs/secrets.md)
- Firmware builds are refused when the header trusts a key the server can't sign with; `/health` reports `ota_signing`

### Credential Protection

- Integration configs and each home's saved Wi-Fi (`home_wifi`, network name and password) encrypted at rest with AES-256-GCM
- Saved Wi-Fi is never stored without the key (`crypto::encrypt_secret`); integration configs still fall back to plaintext
- Stored as `enc:<base64(nonce + ciphertext)>`
- Encryption key from `NEXORA_ENCRYPTION_KEY` (a Compose secret, in `secrets/<env>.env`)

### Rate Limiting

- Auth endpoints: 10 requests/minute per IP, burst of 5 (actix-governor)
- Password checks: lockout per email + network (5 failures / 15 min), backoff per email after 50 (known devices exempt) (`login_throttle`)
- `/exchange` exempt (protected by unguessable UUID)

### Network Security

- Nginx drops connections to unrecognized hostnames (returns 444)
- MQTTS on port 8883 for ESP32 device connections (TLS termination at Nginx)
- WebSocket MQTT proxied through Nginx at `/mqtt`

---

## Deployment

### Docker Services (Production)

| Service | Image | Port | Purpose |
|---|---|---|---|
| `backend` | Custom (Rust; carries the generic firmware images) | 8080 | API server |
| `frontend` | Custom (Next.js standalone) | 3000 | Web UI |
| `mosquitto` | iegomez/mosquitto-go-auth | 1883 | MQTT broker |
| `integration_runner` | Custom (Python FastAPI) | 8000 | Plugin sidecar |
| `nginx` | nginx:alpine | 80, 443, 8883 | Reverse proxy + TLS |

### Volumes

- `./data:/data` -- SQLite database, uploaded firmware and factory images

Nothing is compiled on the server: it has no PlatformIO and no firmware source mounted.

### CI/CD (GitLab)

- **Test stage**: TypeScript type-check (`npm run typecheck`) for frontend changes; `firmware:release` builds the generic firmware images (it fails without the OTA public key, `OTA_PUBLIC_KEY_H`).
- **Build stage**: Docker builds for `backend`, `frontend`, `integration_runner` pushed to `registry.gitlab.com/tomkolron/nexora/<service>`. Tags: `<commit-sha>` + `production`.
- **Deploy stage**: SSH to production, `git fetch --prune`, `docker login`, `docker compose --env-file .env.production pull`, `docker compose up -d --wait --remove-orphans`. No rebuilds on the VPS.
