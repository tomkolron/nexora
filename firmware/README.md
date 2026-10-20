# Nexora Firmware

Config-driven ESP32 firmware for Nexora devices. Replaces the old "paste a
generated `.ino` into the Arduino IDE" flow (`frontend/.../rooms/view → generateCode`)
with a reusable **`NexoraDevice` library** + a **thin, generated sketch** that is
compiled **server-side** and shipped **OTA**.

See the design docs:

- [`../docs/plan-ota-updates.md`](../docs/plan-ota-updates.md)
- [`../docs/plan-local-first-communication.md`](../docs/plan-local-first-communication.md)

## Layout

```
firmware/
  library/NexoraDevice/     reusable Arduino library (WiFi + MQTT + components + OTA)
  sketch/                   thin base sketch template the build service renders from config
  boards/                   OTA partition table + build config (board/core/lib version pins)
  certs/                    pinned server CA + embedded OTA signing public key
  build/                    server-side build service (Phase 1 — see build/README.md)
  platformio.ini           local/CI build entry point
```

## What lives where

| Concern | Location |
|---|---|
| WiFi connect/reconnect, SNTP time | `library/NexoraDevice/src/NexoraDevice.cpp` |
| MQTT connect + Nexora topic scheme + ping/pong | same |
| Component handlers (toggle / sensor / gauge / AC / TV) | same |
| Secure OTA (download, verify, apply, rollback, report) | `library/NexoraDevice/src/NexoraOTA.*` |
| Config structs + enums (component & sensor types) | `library/NexoraDevice/src/NexoraConfig.h` |
| Dual-app OTA partition table | `boards/partitions_ota.csv` |
| Pinned server CA (TLS) | `certs/server_ca.pem` |
| Embedded OTA signing pubkey (Ed25519) | `certs/ota_public_key.h` |

## Topic scheme (unchanged from the app)

Base: `home/{userId}/devices/{deviceId}`

| Component | Command topic (`base/…`) | State topic(s) (`base/…`) |
|---|---|---|
| toggle | `<key>_cmd` (`ON`/`OFF`) | `<key>` |
| ac | `<key>/ac_cmd` (whole-state JSON) | `<key>/power`, `<key>/temp`, `<key>/mode`, `<key>/fan`, `<key>/swing` |
| tv | `<key>/power_cmd`, `<key>/volume_cmd`, `<key>/app_cmd` | `<key>/power`, `<key>/volume`, `<key>/app` |
| sensor / gauge | — | `<key>` |
| (lifecycle) | `ping` → replies `pong` | `fw` (retained), `ota/cmd` → `ota/status` |
| (health) | `restart` (reboots) | `status` (retained `online`; last will `offline`), `health` every 60 s: `{"rssi","uptime","heap","min_heap","reset"}` |

The AC whole-state JSON matches `frontend/src/lib/ac.ts` exactly (one IR frame =
one beep).

Cloud-controlled AUX ACs (`acProtocol: aux_cloud`) also publish a retained
`<key>/cloud` topic: `ok`, or `<reason>: <detail>` (e.g.
`bad_credentials: login rejected (status -1006)`). The worker renews the AUX
login every 6 h, re-logs in and retries once when the cloud rejects the session,
and backs off on repeated failures — see `NexoraAuxCloud.h`.

## Building locally (Phase 0)

With [PlatformIO](https://platformio.org/). Two environments are defined:

| Env | Board |
|---|---|
| `c3_supermini` | ESP32-C3 Supermini (RISC-V, native USB) |
| `esp32dev` | classic Xtensa ESP32 dev board |

### ESP32-C3 Supermini (bare-board smoke test)

```sh
cd firmware
pio run -e c3_supermini                 # compile
pio run -e c3_supermini -t upload       # flash over USB
pio device monitor -e c3_supermini      # serial logs (USB-CDC)
```

If upload doesn't start, put the board in download mode: **hold BOOT, tap RST,
release BOOT**, then re-run upload.

**What you should see on a bare board (nothing wired):**

- Serial banner: `NexoraDevice fw=0.1.0 device=…`, then `WiFi begin: …`.
- Onboard **LED (GPIO8)** as a live status indicator:
  - **fast blink** — connecting Wi-Fi (expected with placeholder credentials),
  - **slow blink** — Wi-Fi up but broker not connected,
  - **solid** — connected to the broker.

With the default placeholder Wi-Fi/Nexora credentials the board will sit at
*fast blink* and log `WiFi connecting…` every 5 s — that confirms it flashed,
booted, and is running the non-blocking loop. Fill in real `WIFI_SSID`/`WIFI_PASS`
+ Nexora `userId`/`mqttSecret`/`deviceId` in `sketch/nexora_device.ino` to go
further.

Devices flashed before this firmware existed use a single-app partition layout and
**must be reflashed once over USB** onto `boards/partitions_ota.csv` before they
can receive OTA updates.

## Status

Phase 0 scaffold. Integration points still marked `TODO` in code:

- **IR encoding** for AC/TV is device/protocol-specific → supplied by the sketch via
  the `addAC`/`addTV` callbacks (mirrors the old generated `// TODO: send IR frame`).
- **CA cert** in `certs/server_ca.pem` and **OTA pubkey** in `certs/ota_public_key.h`
  are placeholders — fill with real values before production.
- **Ed25519** image/manifest verification uses the `Crypto`/`Ed25519` library when
  present; otherwise it logs and skips (dev only).
