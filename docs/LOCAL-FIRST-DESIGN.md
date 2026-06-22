# Local-First Architecture Design

> **Status:** Design approved, pre-implementation
> **Last updated:** 2026-06-20
> **Supersedes:** `plan-local-first-communication.md` (incorporated and expanded here)
> **Reference:** `Nexora-archeticture.excalidraw`

---

## Table of Contents

1. [Motivation](#motivation)
2. [Design Goals](#design-goals)
3. [Architecture Overview](#architecture-overview)
4. [Transport Decision: UDP over HTTP](#transport-decision-udp-over-http)
5. [Discovery: mDNS + Broadcast Fallback](#discovery-mdns--broadcast-fallback)
6. [Local Protocol Specification (nexora-lan/1)](#local-protocol-specification-nexora-lan1)
7. [Security Model](#security-model)
8. [Firmware Changes (ESP32)](#firmware-changes-esp32)
9. [Mobile App Changes (Capacitor)](#mobile-app-changes-capacitor)
10. [Frontend Transport Router](#frontend-transport-router)
11. [State Convergence](#state-convergence)
12. [Free vs Paid User Model](#free-vs-paid-user-model)
13. [Desktop Support](#desktop-support)
14. [Implementation Phases](#implementation-phases)
15. [Risks & Mitigations](#risks--mitigations)

---

## Motivation

Today, every command and state update round-trips through the cloud MQTT broker, even when the phone and ESP32 are on the same WiFi:

```
phone -> internet -> broker -> internet -> ESP32 -> internet -> broker -> internet -> phone
```

This creates three problems:

1. **Latency** -- a button tap takes 100-300ms instead of <10ms on LAN
2. **Fragility** -- the home stops working when internet or broker is down
3. **Cost** -- cloud infrastructure required for every user, including those who only need local control

Local-first communication solves all three. When a client and device share a LAN, they talk directly. The cloud path remains for remote access, state persistence, and cross-network control -- but is no longer required for basic operation.

This is also the foundation for the **free tier**: users who don't need remote access get full local control at zero infrastructure cost.

---

## Design Goals

| Goal | Metric |
|---|---|
| Local command latency | < 10ms (LAN round-trip) |
| Offline operation | Full control with internet down |
| Transparent fallback | Cloud MQTT when device is not on LAN |
| No UX change | Same dashboard, same widgets, same taps |
| Low device overhead | < 5KB additional RAM on ESP32-C3 |
| Secure | LAN attackers cannot control devices without credentials |
| Convergence | Cloud state catches up when internet returns |

---

## Architecture Overview

```
┌──────────────────────────────────────────────────────────────────────┐
│                        LOCAL NETWORK (LAN)                          │
│                                                                      │
│  ┌──────────────────┐     UDP :51999      ┌───────────────────────┐  │
│  │  Phone / Desktop │ ◄────────────────► │  ESP32 Device          │  │
│  │  (Capacitor app) │     CMD / ACK /     │  • mDNS responder     │  │
│  │                  │     STATE / PING     │  • UDP listener       │  │
│  │  mDNS discovery  │ ─── DISCOVER ──────►│  • HMAC auth          │  │
│  │  + UDP broadcast │ ◄── ANNOUNCE ────── │  • State echo to MQTT │  │
│  └────────┬─────────┘                     └───────────┬───────────┘  │
│           │                                           │              │
└───────────┼───────────────────────────────────────────┼──────────────┘
            │ (fallback when                            │ (state echo when
            │  device not on LAN)                       │  WAN available)
            │                                           │
   ┌────────▼───────────────────────────────────────────▼────────┐
   │                    CLOUD (existing)                          │
   │  Cloudflare → Nginx → Mosquitto MQTT Broker ← Backend      │
   │                           ↕                      ↕          │
   │                     ESP32 (MQTTS)        Integration Runner │
   └─────────────────────────────────────────────────────────────┘
```

**Communication paths:**
- **LAN path (new):** Phone <-> ESP32 via UDP on port 51999 (commands, state, liveness)
- **Cloud path (existing):** Phone <-> MQTT Broker <-> ESP32 (remote access, state persistence)
- **State echo:** ESP32 publishes state to MQTT after local commands (convergence)
- **Discovery:** mDNS `_nexora._udp.local` + UDP broadcast fallback

---

## Transport Decision: UDP over HTTP

**Decision: UDP with application-level ACKs and retries.**

The Excalidraw diagram sketched HTTP for the local path, but after evaluating the constraints, UDP is the correct choice:

| Factor | UDP | HTTP (TCP) |
|---|---|---|
| Latency | ~1-5ms | ~20-50ms (TCP handshake + request/response) |
| RAM on ESP32-C3 | ~2KB (WiFiUDP) | ~30-50KB (WebServer + per-connection buffers) |
| Binary size | Negligible (WiFiUDP is built-in) | +30-50KB (WebServer library) |
| Connection model | Stateless, fire-and-forget | Stateful TCP sockets (limited on ESP32-C3) |
| Broadcast discovery | Native (UDP broadcast) | Not possible (HTTP is point-to-point) |
| Reliability | App-level ACK + retry (3 retries, 100ms timeout) | Built-in TCP reliability |
| Browser access | Not possible (needs native plugin) | Possible but CORS + mDNS still need native |
| Debuggability | `nc -u` / custom CLI tool | `curl` |

**Why UDP wins:**
1. **ESP32-C3 has 400KB SRAM** -- this is the binding constraint. After WiFi, TLS, MQTT (8KB buffer), BLE, and ArduinoJson, free heap is ~100-150KB. UDP adds ~2KB. HTTP server adds ~30-50KB plus per-socket buffers.
2. **Home control is idempotent** -- "set power=ON" can be safely retried. TCP's reliability buys nothing here.
3. **A native Capacitor plugin is required regardless** -- JS cannot do mDNS, so we're already writing native code. UDP adds zero extra native complexity.
4. **Broadcast discovery needs UDP** -- the `DISCOVER` → `ANNOUNCE` flow uses UDP broadcast (255.255.255.255:51999), which is impossible over HTTP.
5. **Latency matters for physical controls** -- the user taps a light switch and expects instant response. 1-5ms (UDP) vs 20-50ms (HTTP) is perceptible.

**Reliability via ACK + retry:**
Every `CMD` message gets an `ACK` response. The sender retries up to 3 times with 100ms intervals if no ACK arrives. For home control (toggle, set temperature, etc.), this provides equivalent reliability to TCP with far less overhead.

---

## Discovery: mDNS + Broadcast Fallback

Two mechanisms, used in combination:

### mDNS (primary for desktop, secondary for mobile)

Each ESP32 advertises:
```
Service: _nexora._udp.local
Port: 51999
Hostname: nexora-<deviceId-prefix>.local
TXT records:
  did=<full device UUID>
  uid=<user UUID>
  fw=<firmware version>
  proto=1
  caps=toggle,ac,sensor  (comma-separated component types)
```

**Desktop/Tauri** uses mDNS as the primary discovery method (multicast works reliably on desktop OSes).

**Mobile** uses mDNS as a secondary mechanism because multicast is unreliable on Android (varies by vendor/version) and requires Apple's multicast entitlement on iOS.

### UDP Broadcast (primary for mobile)

The mobile app periodically sends a `DISCOVER` datagram to `255.255.255.255:51999`:

```json
{"v":1, "t":"DISCOVER", "uid":"<user_id>", "ts":1739551234}
```

Every ESP32 on the network that matches the `uid` replies with a unicast `ANNOUNCE`:

```json
{
  "v": 1, "t": "ANNOUNCE", "did": "<device_id>",
  "body": {"ip":"192.168.1.42", "port":51999, "fw":"0.3.1", "proto":1, "caps":"toggle,ac", "name":"Living Room"}
}
```

**Why both:** Broadcast is reliable on all platforms but is less efficient (every device on the network sees it). mDNS is efficient but platform-restricted. Using both gives reliable discovery everywhere.

---

## Local Protocol Specification (nexora-lan/1)

JSON-over-UDP, single port **51999**. Every datagram:

```json
{
  "v": 1,
  "t": "CMD",
  "did": "<device_id>",
  "uid": "<user_id>",
  "id": "<message_id>",
  "ts": 1739551234,
  "body": { ... },
  "mac": "<base64 HMAC-SHA256>"
}
```

### Message Types

| Type | Direction | Body | Response | Auth |
|---|---|---|---|---|
| `DISCOVER` | client -> broadcast | `{}` | `ANNOUNCE` unicast | No |
| `ANNOUNCE` | device -> client | `{ip, port, fw, proto, caps, name}` | -- | No |
| `CMD` | client -> device | `{key, payload}` | `ACK` then `STATE` | **Yes** |
| `ACK` | device -> client | `{id, ok, err?}` | -- | Yes |
| `STATE` | device -> client | `{entries: {key: value, ...}}` | -- | Yes |
| `PING` | client -> device | `{}` | `PONG` | Yes |
| `PONG` | device -> client | `{fw, uptime}` | -- | Yes |

### Key Reuse from MQTT

The protocol reuses existing MQTT topic suffixes and payloads exactly:

- `CMD.body.key` = the MQTT topic suffix (`led_cmd`, `ac_cmd`, `power_cmd`, etc.)
- `CMD.body.payload` = the identical string the app publishes to MQTT today
- `STATE.entries` keys = the MQTT state suffixes the app reads from `messages[topic]`

This means **zero changes** to the widget/component layer. The transport router (see below) is the only abstraction that changes.

### Datagram Size

All datagrams must stay under **508 bytes** (safe UDP payload without fragmentation). This is sufficient for all current command types. AC consolidated commands (the largest) are ~200 bytes.

### Retry Logic (client-side)

```
send CMD
wait 100ms for ACK
  if ACK received -> done
  if no ACK -> retry (up to 3 times)
  if 3 failures -> mark device as "local unreachable", fall back to MQTT
```

---

## Security Model

### Per-Device Key Derivation

Every device gets a unique symmetric key derived from the user's `mqtt_secret`:

```
device_key = HKDF-SHA256(
  ikm = mqtt_secret,
  salt = "",
  info = device_id,
  length = 32
)
```

Both sides can compute this independently:
- **ESP32**: receives `mqtt_secret` and `device_id` during BLE provisioning, derives on boot
- **App**: receives `mqtt_secret` from `GET /users/me`, derives per device locally

### HMAC Authentication

Every authenticated message includes a `mac` field:

```
mac = Base64(HMAC-SHA256(device_key, payload_string))
```

Where `payload_string` is a pipe-delimited concatenation of fixed fields:

```
"v|t|did|uid|id|ts|body_json"
```

Example: `"1|PING|263d7cda-...|a9d7b5fc-...|abc123|1781960410|{}"`

This avoids JSON key-ordering issues entirely. Both sides construct the exact same
string from the parsed message fields, so the MAC always matches regardless of
JSON serialization differences between platforms.

Device rejects any datagram where:
1. `mac` does not verify against the derived key
2. `ts` is outside a +-30 second window (requires SNTP, already done on boot)
3. `id` was already seen (small LRU cache per peer, prevents replay)

### What Is and Isn't Protected

| Threat | Protected? | Notes |
|---|---|---|
| Unauthorized commands | Yes | HMAC rejects unsigned datagrams |
| Replay attacks | Yes | Timestamp window + message ID dedup |
| Eavesdropping payloads | No | "led ON" isn't secret; add DTLS if needed later |
| Discovery of device presence | No | DISCOVER/ANNOUNCE are unauthenticated by design |
| Cross-user attacks | Yes | Key is derived from per-user mqtt_secret |

---

## Firmware Changes (ESP32)

### New Module: `NexoraLan`

A new `.h/.cpp` pair in `firmware/library/NexoraDevice/src/`:

```
NexoraLan.h / NexoraLan.cpp
```

**Responsibilities:**
1. **mDNS responder** -- `ESPmDNS.h`, advertises `_nexora._udp` service
2. **UDP listener** -- `WiFiUDP` on port 51999
3. **Message parsing** -- JSON parse with ArduinoJson (already a dependency)
4. **HMAC verification** -- using mbedtls (already available in ESP-IDF)
5. **Key derivation** -- HKDF-SHA256 from mqtt_secret + device_id
6. **Command dispatch** -- calls the same internal handlers as MQTT `callback()`
7. **State broadcast** -- sends `STATE` to all recently-seen local clients after actuation

### Integration into NexoraDevice

```cpp
// NexoraDevice.h -- new member
NexoraLan* _lan = nullptr;

// NexoraDevice.cpp -- enable pattern (like bridge/ota)
void NexoraDevice::enableLan() {
    _lan = new NexoraLan(this);
}

// In onWifiConnected():
if (_lan) _lan->begin(_deviceId, _userId, _mqttSecret, _components, _componentCount);

// In loop():
if (_lan) _lan->loop();
```

### Sketch Generation Changes

`backend/src/ota/sketch.rs` needs to add `device.enableLan()` to the generated sketch when local-first is enabled for the device.

### Resource Budget

| Resource | Current Usage | + NexoraLan | Total |
|---|---|---|---|
| RAM | ~250-300KB | ~3-5KB (WiFiUDP + mDNS + small buffers) | ~255-305KB |
| Flash | ~1.2-1.5MB | ~15-25KB (code + mDNS lib) | ~1.25-1.55MB |
| Available | 400KB SRAM / 1.9MB flash | | Comfortable margin |

### Libraries Required

- `ESPmDNS.h` -- built-in, no new dependency
- `WiFiUdp.h` -- built-in, no new dependency
- `mbedtls/md.h` -- built-in (ESP-IDF), for HMAC-SHA256
- `mbedtls/hkdf.h` -- built-in (ESP-IDF), for HKDF key derivation

No changes to `platformio.ini` lib_deps needed.

---

## Mobile App Changes (Capacitor)

### New Native Plugin: `nexora-lan`

JS cannot open UDP sockets or do mDNS. A Capacitor plugin is required:

```typescript
interface NexoraLanPlugin {
  // Discovery
  startDiscovery(opts: { userId: string }): Promise<void>;
  stopDiscovery(): Promise<void>;

  // Device events
  addListener(event: 'deviceFound', cb: (d: LocalDevice) => void): Promise<PluginListenerHandle>;
  addListener(event: 'deviceLost', cb: (d: { deviceId: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'stateUpdate', cb: (s: { deviceId: string; entries: Record<string, string> }) => void): Promise<PluginListenerHandle>;

  // Commands
  sendCommand(opts: { deviceId: string; ip: string; port: number; key: string; payload: string }): Promise<{ ok: boolean }>;
  ping(opts: { deviceId: string; ip: string; port: number }): Promise<{ rttMs: number }>;
}

type LocalDevice = {
  deviceId: string;
  ip: string;
  port: number;
  fw: string;
  caps: string;
  name: string;
  lastSeen: number;
};
```

### Native Implementations

**Android (Kotlin):**
- `DatagramSocket` for UDP send/receive on 51999
- UDP broadcast `DISCOVER` to `255.255.255.255:51999` (primary)
- Optional: `NsdManager` for mDNS (secondary)
- `WifiManager.MulticastLock` when using multicast (release on stop)
- HMAC-SHA256 via `javax.crypto.Mac`
- HKDF via `javax.crypto.spec.SecretKeySpec` or a lightweight HKDF implementation

**iOS (Swift):**
- `Network.framework` `NWConnection`/`NWListener` for UDP
- Broadcast discovery (avoids multicast entitlement for v1)
- `CommonCrypto` for HMAC-SHA256
- HKDF from `CryptoKit`

### New Hook: `useLocalDevices`

```typescript
function useLocalDevices(userId: string | undefined, mqttSecret: string | undefined) {
  // Maintains a Map<deviceId, LocalDevice> from plugin events
  // Marks devices as "stale" after 10s without ANNOUNCE/PONG
  // Provides: localDevices, isLocalAvailable(deviceId)
  return { localDevices, isLocalAvailable };
}
```

---

## Frontend Transport Router

The core abstraction: a single function that decides local vs cloud per command.

### New Module: `lib/transport.ts`

```typescript
export function sendDeviceCommand(
  deviceId: string,
  key: string,
  payload: string,
  context: { localDevices: Map<string, LocalDevice>; mqttPublish: (topic: string, msg: string) => void; userId: string }
) {
  const local = context.localDevices.get(deviceId);

  if (local && isFresh(local)) {
    // LAN path -- fast, works offline
    return NexoraLan.sendCommand({
      deviceId, ip: local.ip, port: local.port, key, payload
    });
  }

  // Cloud path -- fallback
  const topic = `home/${context.userId}/devices/${deviceId}/${key}`;
  context.mqttPublish(topic, payload);
}
```

### Integration Points

Every place that currently calls `publish(topic, payload)` for device commands gets routed through the transport router instead. Key files:

- `components/DeviceWidget.tsx` -- toggle, gauge, AC, TV controls
- `lib/ac.ts` -- AC consolidated commands
- `lib/commands.ts` -- scene command execution
- `components/IntegrationDeviceTile.tsx` -- (no change, these go through the backend API)

The widget layer itself doesn't change. Only the call site where `publish()` is invoked gets replaced with `sendDeviceCommand()`.

### Liveness

- **Local device known:** Use local `PING`/`PONG` (faster, works offline)
- **Local device unknown:** Fall back to MQTT `ping`/`pong` (existing behavior)
- **Online indicator:** Unchanged -- device is "online" if it responded to ping via either transport within `PONG_TIMEOUT_MS`

---

## State Convergence

### Principle: Cloud is the Durable Store, Local is the Accelerator

```
Local CMD → device actuates → device replies ACK + STATE to client (instant UI)
                             → device publishes state to MQTT (when WAN up)
                             → backend persists to device_states
                             → other clients receive via MQTT subscription
```

### Offline LAN (Internet Down)

1. Local control works normally via UDP
2. Device queues state updates per topic key (last-writer-wins)
3. On MQTT reconnect, device flushes queued states to cloud
4. Backend and other clients converge

### No Double-Apply

Each tap picks exactly one transport (local OR cloud, never both). Since commands are idempotent ("set power=ON"), convergence is safe even if both an echo and an optimistic update arrive.

### Conflict Resolution

Last-writer-wins at the topic key level. The device is the source of truth for its own state. If local and cloud commands arrive simultaneously, the device processes them in order and echoes the final state.

---

## Free vs Paid User Model

### Free Tier: Local-Only

| Capability | Free | Paid |
|---|---|---|
| Device control on LAN | Yes | Yes |
| mDNS discovery | Yes | Yes |
| BLE provisioning | Yes | Yes |
| Firmware OTA (local) | TBD | Yes |
| Cloud MQTT remote control | No | Yes |
| Dashboard from outside home | No | Yes |
| Integration Runner (third-party devices) | No | Yes |
| Sensor history (cloud-stored) | No | Yes |
| Scene commands (cloud-stored) | Limited (local only) | Yes |

### Implementation

The free tier does not require any backend infrastructure at all for basic operation:

1. **Provisioning:** BLE provisioning writes WiFi credentials and device config to NVS. For free users, MQTT broker fields are left empty or pointed to a null endpoint.
2. **Discovery:** mDNS + broadcast work purely on LAN, no cloud needed.
3. **Control:** UDP commands work device-to-phone, no broker.
4. **State:** Device state is reported via UDP `STATE` messages. No cloud persistence.
5. **Configuration:** Room/component configuration could be stored locally on the phone (Capacitor Preferences or SQLite) instead of the backend API.

### What Free Users Lose

- No remote access (must be on same WiFi)
- No state history / sensor charts (no backend DB)
- No integration with third-party devices (needs cloud sidecar)
- No multi-user access (state is per-phone)
- No OTA from cloud build service (would need local build or manual flash)

### Migration Path

Free users can upgrade to paid at any time. The app adds MQTT credentials to the device via BLE re-provisioning (or a local UDP config command), and the device starts connecting to the cloud broker. All existing local functionality continues to work.

---

## Desktop Support

### Recommended: Tauri Wrapper (Phase 3)

Desktop browsers cannot do UDP or mDNS. The cleanest path is a **Tauri app** wrapping the existing Next.js frontend:

- **mDNS discovery:** Rust `mdns-sd` crate (or `zeroconf`)
- **UDP transport:** Rust `std::net::UdpSocket`
- **UI:** Existing web dashboard loaded in a webview
- **Bridge to JS:** Tauri commands expose discovery + UDP to the frontend

This reuses 100% of the existing web UI and adds only the native transport layer.

### Alternative: Local Hub / Bridge Daemon

A small always-on process (Raspberry Pi, NAS, or dedicated device) that:
- Does mDNS discovery + UDP on the LAN
- Exposes a localhost WebSocket API for the browser
- Could eventually run a local MQTT broker for full offline capability

This is more complex but benefits all clients and survives without any internet. Consider this for a future "Nexora Hub" product.

---

## Implementation Phases

### Phase 0: Protocol & Key Infrastructure -- DONE

- [x] Freeze the `nexora-lan/1` protocol spec (this document)
- [x] HKDF key derivation (manual HKDF-SHA256 using mbedtls HMAC -- `mbedtls_hkdf` not available in ESP-IDF 5.x Arduino)
- [x] MAC scheme: `HMAC-SHA256(device_key, "v|t|did|uid|id|ts|body_json")` -- pipe-delimited field concatenation, no JSON re-serialization
- [x] Python test tool with matching HKDF + HMAC (`tools/lan_test.py`)
- [x] Verified: Python and ESP32 produce identical keys and MACs

### Phase 1: ESP32 Firmware -- `NexoraLan` Module -- DONE

- [x] Created `NexoraLan.h` / `NexoraLan.cpp` in firmware library
- [x] mDNS responder (`ESPmDNS`) -- advertises `_nexora._udp` with TXT records
- [x] UDP listener (`WiFiUDP` on port 51999)
- [x] HMAC-SHA256 verification (mbedtls)
- [x] HKDF key derivation (manual implementation using mbedtls HMAC)
- [x] `DISCOVER` -> `ANNOUNCE` handler (unauthenticated, uid-filtered)
- [x] `CMD` -> `ACK` + `STATE` handler (HMAC-authenticated, reuses `handleCommand()`)
- [x] `PING` -> `PONG` handler (HMAC-authenticated, returns fw + uptime)
- [x] State echo to local clients via `broadcastState()` from `publishState()`
- [x] Replay protection: timestamp window + message ID dedup
- [x] `enableLan()` added to `NexoraDevice` (same pattern as `enableBridge()`)
- [x] `sketch.rs` generates `dev.enableLan()` in all sketches
- [x] CLI test tool validated: discover + ping working end-to-end over LAN
- [x] Resource usage: RAM 20%, Flash 85% on ESP32-C3 -- comfortable margin
- [ ] Offline state queue (flush on MQTT reconnect) -- deferred to Phase 2
- [ ] Fix: MQTT reconnect blocking degrades LAN response time (~300ms RTT instead of <10ms)

**Known issue:** The MQTT `reconnect()` call does a blocking TCP connect attempt (~2s timeout) which stalls the main `loop()`. During this window, LAN datagrams queue up and responses are delayed. Fix: make MQTT reconnect non-blocking or move it to a separate FreeRTOS task.

### Phase 2: Mobile APK -- Capacitor Plugin + Transport Router

This phase adds local-first control to the Android/iOS app.

#### 2a. Capacitor Native Plugin: `nexora-lan` (Android first)

The plugin lives in a new directory: `frontend/plugins/nexora-lan/`

**Directory structure:**
```
frontend/plugins/nexora-lan/
├── package.json                    # Capacitor plugin manifest
├── tsrc/
│   └── index.ts                    # TypeScript definitions + web stub
├── android/
│   └── src/main/java/com/nexora/lan/
│       ├── NexoraLanPlugin.java    # Capacitor plugin bridge
│       ├── UdpTransport.java       # DatagramSocket send/receive
│       ├── Discovery.java          # Broadcast DISCOVER + mDNS (NsdManager)
│       └── HmacAuth.java           # HKDF + HMAC-SHA256 (javax.crypto)
└── ios/                            # Phase 3
    └── Plugin/
        ├── NexoraLanPlugin.swift
        ├── UdpTransport.swift      # Network.framework NWConnection
        ├── Discovery.swift         # Broadcast + NWBrowser
        └── HmacAuth.swift          # CryptoKit
```

**TypeScript interface:**
```typescript
interface NexoraLanPlugin {
  // Start/stop discovery (broadcast + optional mDNS)
  startDiscovery(opts: { userId: string; mqttSecret: string }): Promise<void>;
  stopDiscovery(): Promise<void>;

  // Events
  addListener(event: 'deviceFound', cb: (d: LanDevice) => void): PluginListenerHandle;
  addListener(event: 'deviceLost',  cb: (d: { deviceId: string }) => void): PluginListenerHandle;
  addListener(event: 'stateUpdate', cb: (s: { deviceId: string; entries: Record<string,string> }) => void): PluginListenerHandle;

  // Authenticated commands (plugin derives per-device key internally)
  sendCommand(opts: { deviceId: string; ip: string; port: number;
                      key: string; payload: string }): Promise<{ ok: boolean; rttMs: number }>;
  ping(opts: { deviceId: string; ip: string; port: number }): Promise<{ rttMs: number; fw: string; uptime: number }>;
}

type LanDevice = {
  deviceId: string;
  ip: string;
  port: number;
  fw: string;
  caps: string;
  name: string;
};
```

**Android implementation details:**

- `DatagramSocket` bound to port 0 (ephemeral) for sending
- Background thread listens for responses + unsolicited STATE
- `DISCOVER` broadcast to `255.255.255.255:51999` every 5 seconds while discovery is active
- Device found/lost events emitted to JS via `notifyListeners()`
- HKDF: `SecretKeySpec` + `Mac.getInstance("HmacSHA256")` (stdlib, no third-party crypto)
- Per-device keys cached in a `HashMap<String, byte[]>` (derived on first command to each device)
- Retry logic (3 attempts, 150ms) handled natively for lower latency than JS timers

**Tasks:**
- [ ] Scaffold Capacitor plugin (`npx @capacitor/create-plugin`)
- [ ] Android: `UdpTransport` -- DatagramSocket on background thread, send/receive
- [ ] Android: `Discovery` -- broadcast DISCOVER on a 5s interval, parse ANNOUNCE, emit events
- [ ] Android: `HmacAuth` -- HKDF-SHA256 key derivation + MAC computation (pipe-delimited format)
- [ ] Android: `NexoraLanPlugin` -- bridge between Capacitor JS and native classes
- [ ] Android: Retry logic (3x 150ms) in native for CMD and PING
- [ ] TypeScript: Plugin definition + `registerPlugin()` + web fallback (no-op on web)
- [ ] Wire plugin into `capacitor.config.ts`
- [ ] Test: discover devices from APK, verify matches CLI tool results

#### 2b. Frontend: `useLocalDevices` Hook

```typescript
// frontend/src/hooks/useLocalDevices.ts
export function useLocalDevices(userId?: string, mqttSecret?: string) {
  const [devices, setDevices] = useState<Map<string, LanDevice>>(new Map());

  useEffect(() => {
    if (!userId || !mqttSecret || !isNative()) return;
    NexoraLan.startDiscovery({ userId, mqttSecret });

    const foundHandle = NexoraLan.addListener('deviceFound', (d) => {
      setDevices(prev => new Map(prev).set(d.deviceId, d));
    });
    const lostHandle = NexoraLan.addListener('deviceLost', ({ deviceId }) => {
      setDevices(prev => { const m = new Map(prev); m.delete(deviceId); return m; });
    });
    const stateHandle = NexoraLan.addListener('stateUpdate', (s) => {
      // Merge into MQTT message state so widgets see it
    });

    return () => {
      NexoraLan.stopDiscovery();
      foundHandle.remove(); lostHandle.remove(); stateHandle.remove();
    };
  }, [userId, mqttSecret]);

  const isLocal = (deviceId: string) => devices.has(deviceId);
  return { localDevices: devices, isLocal };
}
```

**Tasks:**
- [ ] Create `useLocalDevices` hook
- [ ] Merge LAN `stateUpdate` events into the MQTT message state (so widgets update from both sources)
- [ ] Add "local"/"cloud" indicator per device in the UI (small badge or icon)

#### 2c. Frontend: Transport Router

```typescript
// frontend/src/lib/transport.ts
export async function sendDeviceCommand(
  deviceId: string, key: string, payload: string,
  ctx: { localDevices: Map<string, LanDevice>; publish: MqttPublish; userId: string }
): Promise<void> {
  const local = ctx.localDevices.get(deviceId);
  if (local) {
    try {
      const result = await NexoraLan.sendCommand({
        deviceId, ip: local.ip, port: local.port, key, payload
      });
      if (result.ok) return; // LAN success — done
    } catch (e) {
      console.warn('[transport] LAN failed, falling back to MQTT:', e);
    }
  }
  // Fallback: cloud MQTT
  ctx.publish(`home/${ctx.userId}/devices/${deviceId}/${key}`, payload);
}
```

**Integration points** (files to modify):
- `components/DeviceWidget.tsx` -- toggle, gauge, AC, TV controls
- `lib/ac.ts` -- `sendAcState()` function
- `lib/commands.ts` -- `applyCommand()` for scene execution
- `app/dashboard/page.tsx` -- pass `localDevices` context down
- `app/rooms/view/page.tsx` -- pass `localDevices` context down

**Tasks:**
- [ ] Create `lib/transport.ts` with `sendDeviceCommand()`
- [ ] Refactor `DeviceWidget.tsx` to use transport router instead of direct `publish()`
- [ ] Refactor `ac.ts` to use transport router
- [ ] Refactor `commands.ts` to use transport router
- [ ] Wire `useLocalDevices` into dashboard and room view pages
- [ ] Test: tap toggle on LAN -> device actuates via UDP (verify with serial monitor)
- [ ] Test: disconnect WiFi on Mac (simulate cloud down) -> app still controls device
- [ ] Test: reconnect WiFi -> state converges via MQTT echo

### Phase 3: Desktop App -- Electron/Capacitor (not Tauri)

Since the frontend is already a Capacitor app, the most pragmatic desktop path is
**Capacitor + Electron** (via `@niccolocase/capacitor-electron` or the community
`@niccolocase/capacitor-electron-api`), not Tauri. This avoids maintaining two
native plugin systems.

**Why Capacitor+Electron over Tauri:**
- Reuses the same `nexora-lan` Capacitor plugin interface (TypeScript definitions, hooks, transport router)
- Electron supports Node.js `dgram` module for UDP -- no new native code needed
- The `nexora-lan` plugin just needs a third platform implementation (Electron) alongside Android and iOS
- Build pipeline: `npx cap add @niccolocase/capacitor-electron` + existing Next.js output

**Electron plugin implementation:**
```typescript
// frontend/plugins/nexora-lan/electron/
// Uses Node.js dgram for UDP, mdns-js or bonjour for mDNS
import dgram from 'dgram';
import { createHmac } from 'crypto';

class NexoraLanElectron {
  private socket: dgram.Socket;
  startDiscovery(opts) { /* dgram broadcast DISCOVER */ }
  sendCommand(opts)    { /* dgram send CMD, wait for ACK */ }
  ping(opts)           { /* dgram send PING, wait for PONG */ }
}
```

**Tasks:**
- [ ] Add `@niccolocase/capacitor-electron` (or equivalent) to the frontend
- [ ] Implement `nexora-lan` Electron backend using Node.js `dgram` + `crypto`
- [ ] mDNS via `bonjour` npm package (or `mdns-js`)
- [ ] Electron build scripts for macOS, Windows, Linux
- [ ] Test: desktop app discovers + controls devices over LAN

### Phase 4: Free Tier (1 week, after Phase 2)

- [ ] Local-only provisioning flow (BLE without MQTT credentials)
- [ ] Local device config storage (Capacitor Preferences)
- [ ] Gated cloud features (remote access, history, integrations)
- [ ] Upgrade flow: BLE re-provisioning with MQTT credentials

### Phase 5: Firmware Hardening

- [ ] Non-blocking MQTT reconnect (FreeRTOS task or async connect) to eliminate LAN latency spikes
- [ ] Offline state queue: buffer state updates when MQTT is down, flush on reconnect
- [ ] Heap monitoring: log `ESP.getFreeHeap()` periodically
- [ ] LAN latency metrics: report average RTT via MQTT telemetry topic

---

## Risks & Mitigations

| Risk | Severity | Status | Mitigation |
|---|---|---|---|
| **MQTT reconnect blocks LAN** -- blocking TCP connect (~2s) stalls `loop()`, causing 300ms+ LAN RTT | High | Observed | Move MQTT reconnect to a FreeRTOS task or use non-blocking connect (Phase 5) |
| **Router AP/client isolation** blocks UDP between phone and ESP32 | High | Open | Detect and surface to user; fall back to cloud. Discovery timeout = UX hint |
| **ESP32-C3 heap exhaustion** with WiFi + MQTT + BLE + mDNS + UDP | Medium | Verified OK | Measured: RAM 20%, Flash 85%. Comfortable margin. Monitor with `ESP.getFreeHeap()` |
| **JSON canonicalization mismatch** between platforms | Medium | Resolved | Switched to pipe-delimited field concatenation -- no JSON re-serialization |
| **`mbedtls_hkdf` not available** in ESP-IDF Arduino build | Medium | Resolved | Implemented HKDF manually using `mbedtls_md_hmac` (extract + expand) |
| **Android multicast unreliability** across vendors | Medium | Open | UDP broadcast is the primary mobile discovery mechanism |
| **iOS multicast entitlement** requires Apple approval | Low | Open | Broadcast discovery works without it |
| **Clock skew** on ESP32 breaks replay protection | Low | Mitigated | SNTP sync on boot. 30-second window is generous |
| **Native Capacitor plugin** is the largest single piece of new code | High | Open | Start with Android only, validate, then port to iOS |
| **Datagram > 508 bytes** causes fragmentation | Low | Verified OK | Largest real payload (AC) is ~200 bytes. Ping datagram is 239 bytes |
| **Per-device key derivation mismatch** between platforms | Medium | Verified OK | Python + ESP32 produce identical keys. Add TypeScript + Kotlin vectors next |
