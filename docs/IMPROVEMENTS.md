# Nexora: Concerns & Improvements

> **Last updated:** 2026-06-20
>
> This document catalogs security vulnerabilities, architectural concerns, code quality issues, and recommended improvements. Items are ordered by severity within each category.

---

## Table of Contents

1. [Security Vulnerabilities](#security-vulnerabilities)
2. [Architectural Concerns](#architectural-concerns)
3. [Code Quality Issues](#code-quality-issues)
4. [Performance Concerns](#performance-concerns)
5. [Testing Gaps](#testing-gaps)
6. [DevOps & Operational Improvements](#devops--operational-improvements)
7. [Frontend Improvements](#frontend-improvements)
8. [Recommended Roadmap](#recommended-roadmap)

---

## Security Vulnerabilities

### HIGH: Component IDOR (Insecure Direct Object Reference)

**Location:** `backend/src/templates/web.rs` -- `update_component_api` and `delete_component_api`

**Problem:** These endpoints authenticate the user but do not verify that the targeted component belongs to a template owned by that user. Any authenticated user can modify or delete any component in the system by guessing/knowing its UUID.

**Fix:** Add an ownership check -- join `template_components` to `templates` and verify `templates.user_id` matches the authenticated user before allowing the operation.

```rust
// Before update/delete, verify ownership:
// SELECT tc.id FROM template_components tc
// JOIN templates t ON tc.template_id = t.id
// WHERE tc.id = ? AND t.user_id = ?
```

**Priority:** Fix immediately.

---

### HIGH: Development Credentials in Repository

**Location:** `.env.development`

**Problem:** The `.env.development` file contains real Google OAuth client secrets and MQTT passwords. Even though `.gitignore` lists it, the file appears to be tracked in git history.

**Fix:**
1. Remove `.env.development` from git tracking: `git rm --cached .env.development`
2. Rotate the exposed Google OAuth client secret immediately
3. Rotate the MQTT password
4. Use `.env.example` with placeholder values only
5. Consider using a secrets manager for sensitive configuration

**Priority:** Fix immediately. Rotate credentials.

---

### MEDIUM: Unauthenticated Firmware Download

**Location:** `backend/src/ota/web.rs` -- `download_firmware_api`

**Problem:** `GET /firmware/{build_id}/binary` has no authentication. Anyone with a valid build UUID can download firmware binaries. While UUIDs are hard to guess, this is security through obscurity.

**Risk:** Firmware binaries may contain embedded WiFi credentials, MQTT secrets, or reveal proprietary logic.

**Fix:** Add authentication to this endpoint. Since ESP32 devices call this URL, consider:
- Adding a short-lived download token to the OTA manifest
- Or authenticating via an MQTT-derived token the device already has
- At minimum, verify the build belongs to a user who owns the device

---

### MEDIUM: Shared MQTT Credentials in Frontend Bundle

**Location:** Frontend build-time env vars `NEXT_PUBLIC_MQTT_USER` / `NEXT_PUBLIC_MQTT_PASSWORD`

**Problem:** Shared MQTT credentials are baked into the JavaScript bundle. Any user can extract them from browser DevTools.

**Risk:** Combined with the ACL system, risk is partially mitigated (users can only access their own topics). However, this shared user could be abused for:
- Subscribing to `home/#` to discover user IDs (if the shared user isn't ACL-restricted)
- Denial-of-service by flooding the broker

**Fix:**
- Issue per-session MQTT credentials from the backend (e.g., via `/users/me` response)
- Or use a short-lived token exchange mechanism for WebSocket MQTT connections
- Ensure the shared MQTT user has strict ACL rules (read-only, limited topics)

---

### MEDIUM: No Session Revocation

**Problem:** HMAC-SHA256 tokens are stateless with a 7-day TTL. There is no way to invalidate a compromised token before expiration.

**Fix (options, pick based on complexity budget):**
1. **Simple:** Reduce token TTL to 1 hour with a refresh token mechanism
2. **Moderate:** Add a token blocklist (in-memory or DB) checked on each request
3. **Full:** Switch to server-side sessions stored in DB/Redis with explicit logout/revocation

---

### LOW: No CSRF Protection

**Problem:** No explicit CSRF token mechanism. Partially mitigated by `SameSite=None` cookie + CORS restrictions.

**Note:** `SameSite=None` (required for cross-origin Capacitor use) actually weakens CSRF protection. The CORS policy is the primary defense.

**Fix:** Consider adding a CSRF token for state-mutating requests, or switch to `SameSite=Lax` for web and Bearer tokens only for mobile.

---

## Architectural Concerns

### SQLite Scalability Ceiling

**Problem:** SQLite with Diesel's r2d2 pool allows concurrent reads but serializes all writes. The backend has multiple concurrent writers:
- HTTP request handlers (user actions)
- MQTT event loop (device state upserts, sensor readings)
- Integration polling loop (device state updates every 30 seconds)

**Impact:** Under moderate load, write contention will cause timeouts and failed requests. The sensor reading auto-pruning (DELETE + INSERT on every reading) amplifies this.

**Recommendations:**
1. **Immediate:** Enable WAL mode (`PRAGMA journal_mode=WAL`) -- this is already noted in `docs/prod-requirements.md` but not implemented
2. **Short-term:** Batch sensor reading inserts and deferred pruning (e.g., prune every 100 inserts instead of every insert)
3. **Medium-term:** If the user base grows beyond a handful of users, migrate to PostgreSQL. The Diesel migration would be straightforward since the schema is already standard SQL.

---

### Monolithic Backend with Tightly Coupled MQTT

**Problem:** `web.rs` is the god module -- it initializes the DB, MQTT client, HTTP server, background tasks, and registers all routes. The MQTT event loop processes messages inline with database calls, creating tight coupling between message handling and persistence.

**Impact:** Hard to test, hard to scale MQTT processing independently of HTTP handling.

**Recommendations:**
1. Extract MQTT event handling into a dedicated module
2. Consider using a channel/queue between MQTT receiver and DB writer to decouple and batch writes
3. Long-term: separate MQTT processor into its own service

---

### Integration Polling vs. Event-Driven

**Problem:** The 30-second polling loop for all integrations is simple but wasteful. It polls all integrations for all users every 30 seconds regardless of whether anyone is looking.

**Impact:** Unnecessary API calls to third-party services, potential rate limiting, wasted compute.

**Recommendations:**
1. Only poll integrations for users with active dashboard sessions (track via MQTT presence or WebSocket connections)
2. Use webhooks where supported (Govee, SwitchBot, Tuya all support them)
3. Adjust polling frequency based on device type (lights need faster updates than sensors)

---

### Lack of Error Propagation Strategy

**Problem:** Error handling is inconsistent. Some endpoints return generic 500s, others return specific error messages. The MQTT event loop silently swallows many errors with `eprintln!()` or `.ok()`.

**Recommendations:**
1. Define a consistent error response format (e.g., `{ "error": "code", "message": "..." }`)
2. Use a custom error type with `From` implementations for Diesel, reqwest, crypto errors
3. Add structured logging (e.g., `tracing` crate) instead of `println!`/`eprintln!`

---

## Code Quality Issues

### Legacy Code Artifacts

**Location:**
- `frontend/src/types/index.ts` -- Financial transaction types (Transaction, Category, BankApiIntegration, Plaid, CSV profiles)
- `frontend/src/lib/constants.ts` -- Country list
- `frontend/src/utils/budget.ts` -- Budget utilities
- `frontend/src/utils/api.ts` -- Legacy API utilities
- `frontend/src/utils/types.ts` -- Legacy types

**Problem:** These files are remnants from a budgeting application and are completely unrelated to the IoT platform. They add confusion and dead code.

**Fix:** Audit and remove all unused legacy files. Run `tsc` and search for imports to verify nothing references them.

---

### Oversized Page Components

**Problem:** Several page components are excessively large, making them hard to maintain and test:

| File | Lines | Concern |
|---|---|---|
| `frontend/src/app/rooms/view/page.tsx` | 1903 | Room view with component editor, firmware, debug |
| `frontend/src/components/DeviceWidget.tsx` | 648 | All device type rendering in one component |
| `frontend/src/app/devices/page.tsx` | 604 | Device management + BLE provisioning |

**Fix:** Decompose into smaller, focused components:
- Extract firmware build UI from room view
- Extract debug panel from room view
- Extract component editor from room view
- Split `DeviceWidget` by device type (ToggleWidget, GaugeWidget, SensorWidget, ACWidget, TVWidget)
- Extract BLE provisioning flow from devices page

---

### No-op useEffect Hooks

**Location:** `frontend/src/app/rooms/page.tsx`, `frontend/src/app/devices/page.tsx`

**Problem:** Both files contain `useEffect(() => {}, [])` -- empty effect hooks that do nothing. Likely leftover from debugging.

**Fix:** Remove them.

---

### HTTP Client Recreation

**Location:** `backend/src/users/web.rs` -- `exchange_code_for_tokens()`, `get_google_user_info()`

**Problem:** A new `reqwest::Client` is created on every Google OAuth call. Client creation involves TLS setup and is relatively expensive.

**Fix:** Create a shared `reqwest::Client` in app state (via `web::Data<>`) and reuse it across requests. The integration sidecar already does this correctly with `OnceLock`.

---

## Performance Concerns

### Sensor Reading Pruning on Every Insert

**Location:** `backend/src/devices/db.rs`

**Problem:** Every sensor reading insert triggers a count + conditional delete to maintain the 5000-row-per-topic limit. Under high sensor throughput, this means extra queries on every reading.

**Fix:**
- Prune periodically (e.g., every 100th insert, or via a background task)
- Use a modulo counter or timestamp-based check instead of counting rows each time
- Consider a time-based retention policy instead of row-count (e.g., keep last 7 days)

---

### Unbounded List Endpoints

**Problem:** Several list endpoints return all records without pagination:
- `GET /templates` -- all rooms
- `GET /devices` -- all devices
- `GET /commands` -- all commands
- `GET /integrations` -- all integrations
- `GET /integrations/all-devices` -- all integration devices

**Impact:** For power users with many devices, these responses will grow unbounded.

**Fix:** Add pagination (cursor-based or offset/limit) to all list endpoints. Start with `integration_devices` and `sensor_readings` as these are likely to grow fastest.

---

### No Response Caching

**Problem:** No HTTP caching headers on any endpoint. Every page load triggers full API refetches.

**Fix:** Add `Cache-Control` headers for stable data (room list, integration plugins) and use ETags for frequently-changing data (device states).

---

## Testing Gaps

### No Frontend Tests

**Problem:** The frontend has zero test files. The only CI check is TypeScript type-checking.

**Impact:** UI regressions, broken flows, and state management bugs go undetected until manual testing.

**Recommendations:**
1. Add component tests with React Testing Library for critical widgets (DeviceWidget, BLE provisioning flow)
2. Add integration tests for key flows (login, room CRUD, device control)
3. Add E2E tests with Playwright or Cypress for the dashboard and provisioning flows
4. At minimum, add snapshot tests for major page components

---

### Minimal Backend Tests

**Problem:** Backend tests exist only for `crypto.rs` and `auth_codes.rs`. No tests for:
- Route handlers
- Database queries
- MQTT message processing
- OTA sketch generation
- Token creation/verification

**Recommendations:**
1. Add integration tests for auth flow (token creation, validation, expiry)
2. Add tests for MQTT message handling logic (state upsert, OTA triggers)
3. Add tests for sketch generation (critical -- generates code that runs on hardware)
4. Add DB query tests using an in-memory SQLite instance

---

### Integration Runner Has Partial Coverage

**Problem:** Only 4 of 10 plugins have tests (demo, lifx, shelly, switchbot). The bridge client has tests but core plugins (govee, hue, kasa, tuya, meross) do not.

**Fix:** Add tests for all plugins, particularly those using cloud APIs (mock the HTTP calls).

---

## DevOps & Operational Improvements

### No Structured Logging

**Problem:** The backend uses `println!` and `eprintln!` for all logging. No log levels, no structured fields, no correlation IDs.

**Fix:** Adopt the `tracing` crate with `tracing-subscriber` for structured, leveled logging. Add request IDs for correlation.

---

### No Health Check Depth

**Problem:** `GET /health` returns a static 200 OK. It doesn't verify database connectivity, MQTT connection, or sidecar availability.

**Fix:** Add dependency checks to the health endpoint:
```json
{
  "status": "ok",
  "db": "connected",
  "mqtt": "connected",
  "sidecar": "reachable"
}
```

---

### No Database Backups

**Problem:** SQLite data lives in a Docker volume with no backup strategy.

**Fix:**
1. Add a cron job for periodic SQLite `.backup` commands
2. Copy backups to off-host storage (S3, remote server, etc.)
3. Consider SQLite's Litestream for continuous replication

---

### No Monitoring or Alerting

**Problem:** No metrics collection, no alerting on errors, no dashboards.

**Recommendations:**
1. Add Prometheus metrics endpoint (device count, MQTT messages/sec, OTA success rate)
2. Add alerting on critical failures (MQTT disconnect, OTA failures, sidecar down)
3. Consider a simple solution like Uptime Kuma for external monitoring

---

### CI Pipeline Is Minimal

**Problem:** CI only runs TypeScript type-checking. No backend tests, no linting, no security scanning.

**Fix:**
1. Add `cargo test` to CI
2. Add `cargo clippy` for Rust linting
3. Add `pytest` for integration runner tests
4. Add ESLint for frontend
5. Add `cargo audit` for dependency vulnerability scanning
6. Add Docker image scanning

---

## Frontend Improvements

### All Pages Are Client-Rendered

**Problem:** Every page uses `'use client'` with no server-side rendering. This means:
- No SEO (not critical for a dashboard app)
- Slower initial page loads (full JS download before anything renders)
- No server-side data fetching

**Consideration:** For a dashboard/IoT app, full CSR is reasonable. However, the login page and any public-facing pages would benefit from SSR. Not a high priority.

---

### No Loading States for Many Operations

**Problem:** Several async operations (firmware build, device decommission, integration sync) lack proper loading indicators, making it unclear whether an action is in progress.

**Fix:** Add loading spinners/skeletons for all async operations, particularly long-running ones like firmware builds.

---

### No Offline Support

**Problem:** The mobile app (Capacitor) has no offline capabilities. If the network is unavailable, the app is non-functional.

**Consideration:** For an IoT control app, basic offline support would be valuable:
- Cache last-known device states
- Queue commands for retry when back online
- Show stale data with "offline" indicators

---

## Recommended Roadmap

### Phase 1: Critical Security Fixes (Do Now)

- [ ] Fix component IDOR vulnerability (ownership check)
- [ ] Remove `.env.development` from git, rotate credentials
- [ ] Add auth to firmware download endpoint
- [ ] Enable SQLite WAL mode

### Phase 2: Stability & Quality (Next Sprint)

- [ ] Add structured logging (`tracing` crate)
- [ ] Add backend integration tests (auth, MQTT handling, sketch generation)
- [ ] Remove legacy budgeting code from frontend
- [ ] Fix shared MQTT credentials (per-session tokens)
- [ ] Add health check depth (DB, MQTT, sidecar)
- [ ] Expand CI pipeline (cargo test, clippy, pytest, eslint)

### Phase 3: Architecture Improvements (Next Month)

- [ ] Extract MQTT event handling from `web.rs`
- [ ] Add pagination to list endpoints
- [ ] Decompose large frontend components
- [ ] Batch sensor reading writes + deferred pruning
- [ ] Add session revocation mechanism
- [ ] Reuse reqwest::Client across requests
- [ ] Add frontend component tests

### Phase 4: Operational Maturity (Ongoing)

- [ ] Database backup strategy (Litestream or cron)
- [ ] Monitoring and alerting (Prometheus + Uptime Kuma)
- [ ] Move integration polling to event-driven where possible
- [ ] Add offline support for mobile app
- [ ] Evaluate PostgreSQL migration if user base grows
- [ ] Add E2E tests (Playwright)
