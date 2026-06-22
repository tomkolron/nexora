# Future Fixes

Known bugs, security issues, and improvements to address in upcoming work.

---

## Critical / Security

### 1. CSP is disabled in Tauri app
**File:** `app/src-tauri/tauri.conf.json` (line 25-26)
**Issue:** `"csp": null` disables Content Security Policy entirely. Any XSS in the
webview gives full access to all 18 IPC commands (MQTT, BLE, LAN, DB writes, etc.).
**Fix:** Set a restrictive policy:
```json
"csp": "default-src 'self'; connect-src 'self' https://your-api.com wss://your-mqtt.com; script-src 'self'"
```

### 2. Incoming LAN packets are not HMAC-verified
**File:** `app/src-tauri/src/plugins/lan.rs` (lines 242-256)
**Issue:** Outgoing CMD/PING packets are MAC'd, but incoming ANNOUNCE/STATE/ACK/PONG
packets are trusted without verification. Any device on the LAN can spoof device
state into the app.
**Fix:** Verify HMAC on all inbound packets before trusting their content. Reject
packets with missing or invalid MACs.

### 3. OAuth `base_url` is untrusted input
**File:** `app/src-tauri/src/oauth.rs` (line 9)
**Issue:** The frontend-supplied `base_url` is passed directly to `open_in_browser`.
An attacker controlling the webview could redirect to a phishing page.
**Fix:** Validate `base_url` against an allowlist of expected OAuth provider domains
before opening it in the system browser.

---

## High Priority

### 4. MQTT event loop task leaks on disconnect
**File:** `app/src-tauri/src/plugins/mqtt.rs` (lines 83-106)
**Issue:** The spawned polling loop runs forever. On `mqtt_disconnect`, the client
is dropped but the task keeps spinning in an error-sleep loop (5s intervals).
**Fix:** Store an `AbortHandle` in `MqttState` and abort the task on disconnect.

### 5. No sync deletion logic
**File:** `app/src-tauri/src/sync.rs` (lines 131-237)
**Issue:** Sync only upserts. Records deleted server-side persist locally forever.
The `dirty` flag implies push-sync was planned but never implemented.
**Fix:** After pulling all remote IDs, diff against local IDs within a transaction
and delete stale records. Implement push-sync for dirty records.

### 6. OAuth exchange endpoint mismatch
**File:** `app/src/app/layout.tsx` (line 33) vs `frontend/src/app/layout.tsx`
**Issue:** The Tauri app uses `/exchange?code=...` but the frontend uses
`/auth/exchange?code=...`. One of these is wrong. If the backend route is
`/auth/exchange`, the Tauri app's OAuth flow silently fails.
**Fix:** Verify the correct backend route and align both apps.

### 7. SQLite URL breaks on paths with spaces
**File:** `app/src-tauri/src/db.rs` (line 10)
**Issue:** `path.display()` does not percent-encode special characters. Paths like
`C:\Users\My Name\...` produce invalid SQLite URLs.
**Fix:** Use `url::Url::from_file_path()` or manually percent-encode the path.

### 8. Startup panics instead of graceful error handling
**File:** `app/src-tauri/src/lib.rs` (lines 18, 23, 71)
**Issue:** `.expect()` calls panic the app on DB init failure or startup errors.
Users see a silent crash with no diagnostic info.
**Fix:** Replace panics with proper error handling. Show a user-facing error dialog
via `tauri::api::dialog` before exiting.

---

## Medium Priority

### 9. BLE creates a new adapter on every call
**File:** `app/src-tauri/src/plugins/ble.rs` (lines 49-76, 81-98)
**Issue:** `ble_scan` and `ble_connect` each create a new `Manager` + adapter.
Scan results from one adapter are not visible to the connect call's adapter.
**Fix:** Cache the adapter and its peripheral list in `BleState`.

### 10. TOCTOU race in LAN device tracking
**File:** `app/src-tauri/src/plugins/lan.rs` (lines 270-271)
**Issue:** `is_new` checks `known_devices` then inserts, but the lock is dropped
between the two calls. Another task can insert the same device between check and
insert, causing duplicate `lan://device-found` events.
**Fix:** Hold the lock across both the check and insert operations.

### 11. Untrusted IP in LAN address parsing can panic
**File:** `app/src-tauri/src/plugins/lan.rs` (lines 314-315, 347-348)
**Issue:** `format!("{ip}:{port}").parse().unwrap()` uses untrusted `ip` from LAN
device announcements. Invalid characters cause a panic.
**Fix:** Use `.parse().map_err(...)` instead of `.unwrap()`.

### 12. MQTT `ws_to_tcp` has hardcoded port mapping
**File:** `app/src-tauri/src/plugins/mqtt.rs` (lines 19-44)
**Issue:** Hardcoded port mappings (9001 -> 1883, 443 -> 8883) are fragile. Non-standard
WebSocket ports will produce wrong TCP ports.
**Fix:** Accept TCP host/port directly from the frontend instead of guessing.

### 13. `mqtt_publish` silently drops messages when disconnected
**File:** `app/src-tauri/src/plugins/mqtt.rs` (lines 117-124)
**Issue:** If no client is connected, `mqtt_publish` returns Ok without sending.
The frontend has no way to know the message was lost.
**Fix:** Return an error when the MQTT client is not connected.

### 14. All-zero HKDF salt weakens key derivation
**File:** `app/src-tauri/src/plugins/lan.rs` (line 55)
**Issue:** `let salt = [0u8; 32]` weakens HKDF per RFC 5869. Should use a random
or at least non-trivial salt.
**Fix:** If the firmware uses the same salt (it must match), document why. Otherwise
generate a proper salt.

---

## Low Priority / Cleanup

### 15. Unused `hkdf` crate in Cargo.toml
**File:** `app/src-tauri/Cargo.toml` (line 25)
**Issue:** The `hkdf` crate is listed but never used. HKDF is done manually in
`lan.rs` using `hmac` + `sha2`.
**Fix:** Either use the `hkdf` crate (correct and audited) or remove the dependency.

### 16. Tokio `features = ["full"]` pulls unnecessary features
**File:** `app/src-tauri/Cargo.toml` (line 22)
**Issue:** `full` includes every Tokio feature. Only `rt-multi-thread`, `macros`,
`net`, `time`, `io-util`, `sync` are needed.
**Fix:** Specify only required features to reduce compile time and binary size.

### 17. No `[profile.release]` optimization in Cargo.toml
**File:** `app/src-tauri/Cargo.toml`
**Issue:** Missing `lto = true`, `strip = true`, `opt-level = "s"` for smaller
release binaries.
**Fix:** Add a `[profile.release]` section.

### 18. Logging calls are no-ops (no backend initialized)
**File:** `app/src-tauri/src/sync.rs` (line 112), and various other files
**Issue:** `log::warn!` and similar calls exist but no logging backend is initialized
(`env_logger::init()` or `tauri-plugin-log`). All logs are silently dropped.
**Fix:** Add `tauri-plugin-log` or `env_logger::init()` in the setup.

### 19. `db.rs` manual row mapping is fragile
**File:** `app/src-tauri/src/db.rs` (lines 19-36)
**Issue:** All queries use `Row::get()` by index. Column renames/reorders break
at runtime, not compile time.
**Fix:** Use `#[derive(sqlx::FromRow)]` on the types.

### 20. `mobileSession.ts` uses `localStorage` instead of Tauri secure store
**File:** `app/src/lib/mobileSession.ts`
**Issue:** Session tokens are stored in `localStorage`, which is an unencrypted
file in the webview's data directory. The `@tauri-apps/plugin-store` dep was
already present (now removed) but never used.
**Fix:** Consider using the OS keychain via `tauri-plugin-stronghold` or
`keytar` for sensitive tokens.
