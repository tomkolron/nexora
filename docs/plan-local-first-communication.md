# Plan: Local-First Communication

Status: **Draft / pre-implementation**
Owner: —
Last updated: 2026-06-14

## 1. Goal

Today every command and every state update round-trips through the **cloud MQTT
broker** (`iot.trackbudget.app:8883`). Even when the phone and the ESP32 device
are sitting on the *same* Wi-Fi, a button tap travels:

```
phone → internet → broker → internet → device → internet → broker → internet → phone
```

This adds latency, consumes WAN bandwidth, and means the home stops working the
moment the internet (or our broker) is down.

**Local-first communication**: when a client and a device share a LAN, they talk
**directly** over the local network. The cloud path remains as the durable
source of truth and the remote-access fallback, but on-LAN control becomes a
fast, offline-capable path.

From the original request, two client scenarios:

- **Phone (Capacitor app)** → devices via **UDP packets** on the local network.
- **Desktop, over the LAN** → devices, using **mDNS for device recognition**.

This document specifies a single coherent design that satisfies both: **mDNS for
discovery, UDP for transport**, with a broadcast-based discovery fallback for
mobile where multicast mDNS is unreliable.

## 2. Current architecture (what we build on)

| Concern | Today |
|---|---|
| Transport | MQTT only (TLS 8883 for devices, ws 9001 for browser) |
| Topic shape | `home/{user_id}/devices/{device_id}/{suffix}` |
| Command suffixes | `<topic_suffix>_cmd`, `ac_cmd`, `power_cmd`, `volume_cmd`, `app_cmd` |
| State suffixes | `<topic_suffix>`, `power`, `temp`, `mode`, `fan`, `swing`, … |
| Liveness | app publishes `…/ping`, device replies `…/pong`; app times out at `PONG_TIMEOUT_MS` |
| Device auth | MQTT username = `user.id`, password = `user.mqtt_secret` (per-user) |
| Broker authz | `mosquitto-go-auth` → backend `/mqtt/{auth,superuser,acl}`; ACL allows `home/{username}/…` |
| State persistence | backend subscribes `home/#`, upserts into `device_states` (`backend/src/web.rs`) |
| Firmware | **generated in the frontend** (`frontend/src/app/rooms/view/page.tsx → generateCode`), PubSubClient + `WiFiClientSecure` with `setInsecure()` |
| App MQTT client | `frontend/src/hooks/useMqtt.ts` (mqtt.js over websockets) |
| AC protocol | whole-state JSON on one topic (`frontend/src/lib/ac.ts`) — reuse this verbatim locally |

The crucial reusable asset is the **suffix/payload command model**. The local
protocol should carry the *exact same* `{suffix, payload}` semantics so that
`ac.ts`, `commands.ts`, and the widget code can drive either transport with no
change to their logic.

## 3. Design overview

```
                       ┌─────────────────────────────┐
                       │        Cloud (unchanged)     │
                       │  Mosquitto  ──►  Rust backend │
                       │     ▲                ▲        │
                       └─────┼────────────────┼────────┘
                  MQTTS 8883 │ (durable, remote, DB)   │
                             │                         │
   ┌─────────────────────────┴─────┐        ┌──────────┴───────────┐
   │  ESP32 device                 │        │  Clients              │
   │  • MQTT client (as today)     │        │  • Phone (Capacitor)  │
   │  • mDNS responder _nexora._udp│◄──────►│  • Desktop (bridge/   │
   │  • UDP listener :51999        │  LAN   │     Tauri)            │
   │  • HMAC auth + state echo     │  UDP   │                       │
   └───────────────────────────────┘        └──────────────────────┘
```

- **Discovery**: devices advertise an mDNS service `_nexora._udp.local` with TXT
  records. Clients that can do multicast resolve it; mobile additionally uses a
  **UDP broadcast `DISCOVER`** as a fallback (see §6).
- **Transport**: control + state over **UDP datagrams** on a fixed port. UDP fits
  the fire-and-forget control model and is the only thing we can realistically
  expose from a Capacitor native plugin and from an ESP32 cheaply.
- **Authentication**: every datagram is HMAC-signed (§7). Without this, any host
  on the Wi-Fi could control the home.
- **Consistency**: cloud MQTT stays the durable store. After a local actuation
  the device still echoes resulting state to MQTT when it has WAN, so the backend
  DB (`device_states`) and other clients converge (§8).

## 4. Local protocol specification (`nexora-lan/1`)

Versioned, JSON-over-UDP (compact, debuggable; can move to CBOR later). Single
UDP port per device, default **51999**. Every message:

```jsonc
{
  "v": 1,                 // protocol version
  "t": "CMD",             // message type (see below)
  "did": "<device_id>",   // target/source device id
  "uid": "<user_id>",     // owner (scopes the shared key)
  "id": "ulid",           // message id (for ACK correlation + replay window)
  "ts": 1739551234,       // unix seconds (replay guard)
  "body": { … },          // type-specific
  "mac": "base64-hmac"    // HMAC-SHA256 over canonical(v,t,did,uid,id,ts,body)
}
```

### Message types

| `t` | Direction | `body` | Reply |
|---|---|---|---|
| `DISCOVER` | client → broadcast | `{}` | `ANNOUNCE` (unicast) |
| `ANNOUNCE` | device → client | `{ip, port, fw, proto, caps, name}` | — |
| `CMD` | client → device | `{key, payload}` where `key` = MQTT suffix (e.g. `ac_cmd`, `led_cmd`), `payload` = same bytes as MQTT | `ACK` then `STATE` |
| `ACK` | device → client | `{id, ok, err?}` | — |
| `STATE` | device → client | `{entries: {<key>: <value>}}` mirroring state suffixes | — |
| `PING` | client → device | `{}` | `PONG` |
| `PONG` | device → client | `{fw, uptime}` | — |

**Key reuse:** `CMD.body.key` is literally the topic suffix the app already
computes (`cmdSuffix`, `ac_cmd`, …) and `payload` is the identical string it
already publishes. `STATE.entries` keys are the state suffixes the app already
reads from `messages[...]`. So the app layer above transport is unchanged; only a
`send(deviceId, key, payload)` indirection chooses transport.

`DISCOVER`/`ANNOUNCE` may be sent **unauthenticated** for discovery (they leak
only presence + device id), but `ANNOUNCE` must still be verified before trust is
granted, and `CMD` **must** be authenticated.

## 5. Device side (ESP32)

Added to the generated firmware (and ideally to a unified base firmware — see
§11 and the OTA plan, which both push toward one config-driven binary).

1. **mDNS responder** (`ESPmDNS.h`):
   - `MDNS.begin(device_id)` and `MDNS.addService("nexora", "udp", 51999)`.
   - TXT records: `did`, `uid`, `fw`, `proto=1`, `caps` (comma list of component
     types: `toggle,ac,tv,sensor`).
2. **UDP listener** (`WiFiUDP` on 51999):
   - Parse datagram → verify `mac` (§7) → dispatch by `t`.
   - `CMD`: run the **same handler body** as the MQTT `callback()` switch (the
     generated `callbackBody`), then reply `ACK` + `STATE` to the sender's IP/port.
   - `DISCOVER`: reply `ANNOUNCE` unicast.
   - `PING`: reply `PONG`.
3. **State echo to cloud:** after a local `CMD`, publish the resulting state to
   the existing MQTT topics exactly as today (so `device_states` + other clients
   converge). If MQTT is currently disconnected, queue the last value per key and
   flush on reconnect (last-writer-wins is fine for these idempotent states).
4. **Memory/timing:** UDP handling in `loop()` alongside `client.loop()`; keep
   datagrams < 512 B (matches `client.setBufferSize(512)`).

Firmware library additions: `ESPmDNS`, `WiFiUdp` (built-in), reuse `ArduinoJson`
(already pulled in for AC).

## 6. Client: Phone (Capacitor app)

Browsers/Capacitor JS **cannot** open raw UDP sockets or do mDNS. We need a
**native Capacitor plugin** (`nexora-lan`) exposing:

```ts
interface NexoraLan {
  startDiscovery(opts: {userId: string}): Promise<void>;   // begins mDNS + UDP broadcast
  addListener('device', cb: (d: {deviceId, ip, port, fw, caps, lastSeen}) => void);
  addListener('state',  cb: (s: {deviceId, entries: Record<string,string>}) => void);
  sendCommand(opts: {deviceId, ip, port, key, payload}): Promise<{ok: boolean}>;
  ping(opts: {deviceId, ip, port}): Promise<{rttMs: number}>;
  stop(): Promise<void>;
}
```

Native implementations:

- **Android** (`DatagramSocket` / `MulticastSocket`, Kotlin):
  - UDP send/receive on 51999.
  - Discovery: **UDP broadcast** `DISCOVER` to `255.255.255.255:51999` is the
    primary mechanism on mobile (more reliable than multicast across Android
    versions). Optionally also Android **NSD** (`NsdManager`) for mDNS.
  - Acquire a `WifiManager.MulticastLock` if using multicast; release on stop to
    protect battery.
- **iOS** (`Network.framework`, Swift):
  - `NWConnection`/`NWListener` UDP on 51999, broadcast discovery.
  - mDNS via `NWBrowser` for `_nexora._udp` **requires the multicast networking
    entitlement** (`com.apple.developer.networking.multicast`), which needs Apple
    approval. Broadcast discovery avoids that dependency for v1.

App integration (TS):

- A `useLocalDevices()` hook maintains `deviceId → {ip, port, lastSeen}` from the
  plugin's `device` events, with a freshness window (e.g. 10 s).
- A transport router wraps the current publish path:

```ts
function sendDeviceCommand(deviceId, key, payload) {
  const local = localDevices.get(deviceId);
  if (local && fresh(local)) return lan.sendCommand({...local, deviceId, key, payload});
  return mqttPublish(`home/${uid}/devices/${deviceId}/${key}`, payload); // existing path
}
```

- Liveness: prefer local `PING`/`PONG` when a device is locally known; fall back
  to MQTT `ping`/`pong`. Online/offline UI logic stays the same.
- **One actuation per tap**: send local *or* cloud, never both. The device's echo
  to MQTT keeps the cloud converged; the local `STATE`/`ACK` updates optimistic
  state immediately.

## 7. Security (datagram authentication)

UDP on a LAN is trivially spoofable, so commands must be authenticated.

- **Shared key**: `user.mqtt_secret` exists today but is **per-user**, so every
  device of a user shares it. Recommended: derive a **per-device key**
  `device_key = HKDF(mqtt_secret, info = device_id)` computed identically on
  backend-provisioned firmware and in the app. The app already has `mqtt_secret`
  (it's returned by `/users/me`), so it can derive any device's key locally.
- **MAC**: `HMAC-SHA256(device_key, canonical_bytes)` over a canonical encoding of
  all fields except `mac`. Reject on mismatch.
- **Replay protection**: reject if `ts` is outside a ±30 s window, and keep a
  small LRU of recently seen `id`s per peer to drop duplicates. (Devices need
  rough time — pull via SNTP on boot, which ESP32 supports.)
- **Discovery**: `DISCOVER`/`ANNOUNCE` are unauthenticated but only reveal
  presence; trust is only granted to peers that subsequently pass HMAC on `CMD`.
- **Threat note**: this protects against LAN attackers issuing commands. It does
  not provide confidentiality (payloads like "led ON" are not secret). If we ever
  carry secrets locally, add an encrypted channel (e.g. DTLS/Noise) — out of
  scope for v1.

## 8. Consistency & state convergence

- **Cloud is the durable store.** `device_states` and retained MQTT messages
  remain authoritative for the dashboard, history, and any client not on the LAN.
- **Local is an accelerator.** After a local `CMD`, the device echoes the new
  state to MQTT (when WAN is up). The backend's existing `home/#` subscriber
  persists it; other clients receive it via their `home/{uid}/#` subscription.
- **Offline LAN**: if WAN is down, local control still works; the device buffers
  the latest state per key and republishes on MQTT reconnect (last-writer-wins).
- **Optimistic UI**: unchanged — the app updates optimistic state on send, then
  reconciles from `ACK`/`STATE` (local) or retained MQTT (cloud).
- **No double-apply**: because each tap picks exactly one transport, and state is
  idempotent (set power=ON), convergence is safe even if both an echo and an
  optimistic update arrive.

## 9. Desktop (over the LAN, mDNS)

⚠️ **Open dependency: there is no desktop app in this repo today** (the frontend
is Next.js web + Capacitor mobile). A desktop browser also cannot do raw UDP or
mDNS. Two viable approaches — decision required (see §12):

- **(A) Desktop wrapper (Tauri v2):** ship the existing web UI in a desktop
  shell. mDNS via Rust (`mdns`/`zeroconf`), UDP via the host
  OS. Cleanest "desktop with mDNS" story; adds a build target.
  **Decision: Tauri v2 was chosen and implemented in `app/`.**
- **(B) Local bridge daemon:** a small process on the LAN (desktop, or a always-on
  box / Raspberry Pi) that does mDNS discovery + UDP, and exposes a localhost
  WebSocket the web app connects to. Doubles as a future **local hub** (could even
  run a local MQTT-less cache). More moving parts but benefits every client and
  survives without the cloud.

Both reuse the §4 protocol; only the discovery/UDP host differs. **Recommendation:
start with (A) Tauri** for the desktop scenario (smallest surface, reuses the web
UI), and keep (B) as a future "always-on hub" option.

## 10. Phasing

- **Phase 0 — Spec & keys.** Freeze the §4 protocol + §7 key derivation. Add
  per-device key derivation to backend firmware provisioning and to the app.
- **Phase 1 — Device firmware.** mDNS responder + UDP listener + HMAC + reuse the
  existing command handlers + MQTT state echo. Validate with a CLI test client
  (a small script that does `DISCOVER`/`CMD`).
- **Phase 2 — Phone fast-path.** `nexora-lan` Capacitor plugin (Android first),
  `useLocalDevices()` + transport router + local liveness, MQTT fallback. Ship
  behind a feature flag; measure local-hit rate.
- **Phase 3 — iOS + desktop.** iOS plugin (broadcast discovery first; multicast
  entitlement later). Desktop via Tauri (or bridge).
- **Phase 4 — Hardening.** Replay/clock-skew handling, key rotation, metrics
  (local vs cloud, RTT), router-isolation diagnostics.

## 11. Interaction with the OTA plan

**Decided (see `plan-ota-updates.md`):** firmware moves to a monorepo `firmware/`
directory containing a reusable **`NexoraDevice` Arduino library** + a thin,
config-driven sketch, built by a **server-side build service**. The OTA plan is
being implemented first.

The local-first UDP/mDNS/auth stack lives **in that same `NexoraDevice` library**
(e.g. a `NexoraLan` module alongside `NexoraOTA`). Concretely:

- The per-device config (already needed for OTA: components, sensor types, pins)
  gains the LAN bits: local UDP port and the derived per-device key.
- Because OTA ships first, the local-first stack can later be delivered **as an OTA
  update** to the fleet instead of requiring manual reflashes.

This supersedes the earlier "unified firmware" recommendation — that decision is
now made.

## 12. Risks & open questions

- **No desktop app today** — must decide Tauri vs bridge vs "skip desktop for v1"
  (§9).
- **iOS multicast entitlement** (Apple approval) for mDNS; mitigated by broadcast
  discovery for v1.
- **Android battery / MulticastLock**; prefer broadcast over multicast on mobile.
- **Router AP/client isolation** (guest networks, some mesh setups) blocks
  client-to-client UDP entirely → must gracefully fall back to cloud.
- **Per-device vs per-user key** — recommend per-device derivation; confirm the
  app can derive without a new endpoint (it has `mqtt_secret`).
- **Device clock** for replay guard — requires SNTP on the ESP32.
- **Firmware is generated/copy-pasted** — the LAN stack must be added to the
  generator now, and ideally folded into a unified firmware (§11).
- **No raw UDP from JS** — a native Capacitor plugin is mandatory; this is the
  largest single piece of new code.

## 13. Acceptance criteria (v1)

- On the same Wi-Fi, a tap actuates the device with **no WAN round-trip**, and
  works with the internet/broker disconnected.
- Other clients and the dashboard still reflect the change (via MQTT echo) when
  WAN is available.
- A spoofed/unsigned datagram is rejected by the device.
- When the device is not locally reachable, control transparently falls back to
  the existing MQTT path with no UX change.
