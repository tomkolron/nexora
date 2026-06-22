# Nexora Electron Desktop — Fixes Applied This Session

## Status to Verify
- [ ] Login works in Electron
- [ ] Device shows **online** in Electron dashboard
- [ ] BLE "Sync Device" scans and connects
- [ ] Copy/paste works (Cmd+C)
- [ ] Local LAN devices discovered automatically

---

## 1. Login — CORS 400 / strict-origin error
**Root cause:** `electron-serve` loads the window at `capacitor-electron://-` (dash host, not `localhost`). Every renderer fetch sent `Origin: capacitor-electron://-` but the backend only allowed `capacitor-electron://localhost`.

**Fix:** `backend/src/web.rs` — add one `allowed_origin`:
```rust
.allowed_origin("capacitor-electron://-")   // ← added
.allowed_origin("capacitor-electron://localhost")
```

---

## 2. Device offline in Electron (MQTT)
**Root cause:** The renderer's browser-bundled mqtt.js cannot complete the MQTT CONNECT/CONNACK handshake from the `capacitor-electron://` custom scheme. TCP socket opens (lsof shows ESTABLISHED) but Mosquitto never logs a client — auth never fires.

**Fix:** Move MQTT to the **main process** where Node.js has full TCP access.

### `frontend/electron/package.json`
Add `"mqtt": "^5.15.1"` to dependencies, then `npm install`.

### `frontend/electron/src/index.ts`
- Added `editMenu` to the app menu template (fixes copy/paste too)
- Added IPC handlers: `mqtt-connect`, `mqtt-publish`, `mqtt-end`
- Main process `require('mqtt')`, connects via `mqtt://localhost:1883` (converted from `ws://localhost:9001`), subscribes to `home/{userId}/#`, relays messages to renderer via `event.sender.send('mqtt-message', ...)` and `('mqtt-connected', ...)`

URL conversion: `ws://host:9001` → `mqtt://host:1883`, `wss://host` → `mqtts://host:8883`

### `frontend/electron/src/preload.ts`
Expose `window.electronBridge.mqtt.{connect, publish, end, onConnected, onMessage}` via contextBridge. `onConnected` and `onMessage` return cleanup functions.

### `frontend/src/hooks/useMqtt.ts`
Detect `window.electronBridge?.mqtt`. If present (Electron), use IPC bridge. Otherwise fall through to existing WebSocket path (browser/mobile unchanged).

---

## 3. BLE "Sync Device" — asks permission but never scans
**Root cause:** `ble.ts` called `connectNative()` (Capacitor `@capacitor-community/bluetooth-le`) for all `isNativePlatform()` contexts including Electron. That package has no Electron implementation so `requestDevice()` hung.

**Fix:** `frontend/src/lib/ble.ts` — detect Electron via `window.electronBridge` and route to `connectWeb()` (Chromium's built-in Web Bluetooth) instead.

```typescript
const isElectron = () => typeof window !== 'undefined' && !!(window as any).electronBridge;
export async function bleConnect() {
  if (isNative() && !isElectron()) return connectNative();
  return connectWeb();
}
```

**Also:** `frontend/electron/src/setup.ts` — add `select-bluetooth-device` handler so Chromium's BLE scan resolves (auto-selects first matching device, 30s timeout).

---

## 4. CSP breaking WebSocket (attempted, superseded by fix #2)
`frontend/electron/src/setup.ts` — skip CSP injection for `statusCode === 101` (WebSocket upgrade responses). This was an attempt before fix #2; fix #2 makes it moot for MQTT but leaving the 101 skip in place is still correct hygiene.

---

## 5. Dev broker IP changed (192.168.1.225 → 192.168.1.38)
`docker-compose.dev.yml` — updated all three hardcoded IP occurrences:
- `NEXORA_DEVICE_BROKER`
- `NEXORA_FIRMWARE_BASE_URL`
- `NEXT_PUBLIC_DEVICE_MQTT_BROKER`

Re-provision any device that had the old IP baked in via BLE.

---

## 6. Desktop dev build script (`frontend/package.json`)
```json
"build:desktop:dev": "BUILD_MODE=desktop NEXT_PUBLIC_API_URL=http://localhost:8080 NEXT_PUBLIC_MQTT_URL=ws://localhost:9001 NEXT_PUBLIC_DEVICE_MQTT_PORT=1883 next build && npx cap sync @capacitor-community/electron && node scripts/patch-electron-plugins.js"
```
- Added `NEXT_PUBLIC_MQTT_URL=ws://localhost:9001`
- Removed `NEXT_PUBLIC_DEVICE_MQTT_BROKER=localhost` (falsy default lets backend value win)

---

## Build sequence after any code change
```bash
# From frontend/electron/:
npm run build          # compile TS main process

# From frontend/:
npm run build:desktop:dev   # Next.js export + cap sync

# Then restart the Electron app (live-runner auto-restarts on src/ changes)
```

---

## LAN (local-first) discovery
No code changes needed — already works automatically in Electron via the `NexoraLan` Capacitor plugin (UDP dgram in the main process). When the dashboard loads, `useLocalDevices` calls `NexoraLan.startDiscovery()` over IPC; devices broadcast on UDP port 51999 and are routed to the renderer as `deviceFound` events. Commands prefer LAN and fall back to MQTT transparently.
