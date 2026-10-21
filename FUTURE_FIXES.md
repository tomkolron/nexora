# Future Fixes

Known bugs, security issues, and improvements remaining in the codebase.

---

## Medium Priority

### 1. Firmware HMAC comparison is not constant-time
**File:** `firmware/library/NexoraDevice/src/NexoraLan.cpp` (`verifyMac`)  
**Issue:** The ESP32 does `computed == String(receivedMac)`, which is a naive
string comparison. Network jitter makes practical exploitation unlikely, but it is
inconsistent with the Rust side (`mac.verify_slice`).  
**Fix:** Implement a constant-time byte comparison using `mbedtls_md_hmac` instead
of comparing base64 strings.

### 2. MQTT `ws_to_tcp` port pass-through is fragile
**File:** `app/src-tauri/src/plugins/mqtt.rs`  
**Issue:** WebSocket ports are passed through directly as TCP ports. If the broker
uses a proxy (e.g. `wss://mqtt.example.com:443` → TCP `8883`), the connection fails.  
**Fix:** Accept an optional `tcp_port` from the frontend, or document that the
broker must expose MQTT and WS on the same port.

### 3. `app/` should be a thin wrapper around `shared/ui`
**Directories:** `frontend/` and `app/`  
**Context:** `frontend/` is required for the web app. `app/` (Tauri) should be a
thin shell that re-exports pages and components from `shared/ui` so both targets
share a single source of truth.  
**Fix:** Gradually move all page logic from `app/src/app/**` into `shared/ui` so
`app/` only handles Tauri-specific wiring (events, invoke, deep links, session store).

### 4. `opener:allow-default-urls` grants broad URL opening to the webview
**File:** `app/src-tauri/capabilities/default.json`  
**Issue:** `opener:allow-default-urls` was added to support `openUrl()` for OAuth.
This grants the webview the ability to open arbitrary URLs via the JS API.  
**Fix:** Audit all JS usage of `openUrl()` and restrict to a known allowlist if
possible (e.g. via an `allow-open-url` with a specific URL list in capabilities).

---

## Low Priority / Cleanup

### 5. Capability schema path is generated-only
**File:** `app/src-tauri/capabilities/default.json`  
**Issue:** `"$schema": "../gen/schemas/desktop-schema.json"` references a generated
file that does not exist in fresh CI checkouts.  
**Fix:** Remove or switch to the stable web schema URL.

### 6. Frontend Capacitor app dependency list drift
**File:** `app/package.json`  
**Issue:** `@tauri-apps/plugin-os` is still listed as a dependency even though the
code uses `navigator.userAgent` and the plugin was dropped.  
**Fix:** Remove unused `@tauri-apps/plugin-os` from `dependencies`.

### 7. `max_scale=1` viewport setting
**File:** `app/src/app/layout.tsx`  
**Issue:** `maximum-scale=1` in the viewport meta tag prevents zoom accessibility
on mobile.  
**Fix:** Remove `maximum-scale=1` or set to `maximum-scale=5`.

### 8. Additional Tauri Rust unit tests
**Files:** `app/src-tauri/src/sync.rs`, `app/src-tauri/src/db.rs`  
**Issue:** `sync_now` and DB read/write helpers have no automated coverage.  
**Fix:** Add tests using an in-memory SQLite pool (`:memory:`) and a mock HTTP server
(e.g. `tower` or `wiremock`) for the sync pull logic.

---

## Carried over from docs/prod-requirements.md

That file and docs/IMPROVEMENTS.md were removed on 21 Oct 2026: most of
their items were already done (WAL mode, CI, revocable tokens, the duplicate
SwitchBot module). These were still open:

### 9. Bridge calls open a new MQTT connection each time
**File:** `backend/integration_runner/bridge_client.py` (`aiomqtt.Client` per request)  
**Issue:** Every bridge-routed HTTP call does a fresh TLS handshake to the
broker; with 30 s polling × N devices that adds up.  
**Fix:** Keep one connection per runner (or a small pool) and reuse it.

### 10. Plugins can read the runner's secrets
**Directory:** `backend/integration_runner/`  
**Issue:** Plugins run in the runner's process and can read every env var,
including `MQTT_PASSWORD`.  
**Fix:** Run plugins in subprocesses with only the env they need.

### 11. Unbounded integration device lists
**Functions:** `list_all_integration_devices_for_user`, `list_integration_devices_for_room`  
**Fix:** Add limit/offset or cursor pagination before device counts grow.

### 12. Off-machine database backup
**Issue:** Daily snapshots are kept on the same server as the database
(`backend/src/backup.rs`), so a lost disk loses both.  
**Fix:** Litestream or a nightly upload to R2, plus one restore test.

### 13. Observability
**Issue:** No log aggregation, request tracing or metrics, so "why did this
user's integration stop at 3 pm?" can't be answered after the fact.
