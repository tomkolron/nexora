# Production Requirements

Tracked issues identified during pre-ship security & readiness review.
Status: `[ ]` open · `[x]` done · `[-]` deferred

---

## P0 — Ship-blockers

- [x] **Credential encryption at rest** — Integration configs (Hue tokens, SwitchBot keys, Govee API keys, etc.) stored as plaintext JSON in the SQLite `config` column. If the DB file is ever copied, all user secrets are immediately readable. Encrypt with AES-256 keyed by a `NEXORA_ENCRYPTION_KEY` env var.

- [x] **Mobile OAuth token in URL scheme** — `google_auth_callback` redirects to `com.nexora.app://callback?token=<full_jwt>`. Any Android app can register the same scheme and intercept the token. Replace with a short-lived one-time code that the app exchanges server-side.

- [x] **Bridge multi-tenancy gap** — `bridge_client.py` falls back to a global `NEXORA_USER_ID` env var for MQTT topic construction. On a multi-tenant server this is one user's ID, so every other user's bridge integration routes to the wrong MQTT namespace. The `bridge_user_id` must be injected into integration config by the Rust backend at creation time from the authenticated `user.id`.

- [x] **No rate limiting** — Auth endpoints, integration creation, and device command APIs are unthrottled. MQTT secrets are used as passwords; enumeration/brute-force is trivial. Add `actix-governor` middleware to auth and command routes at minimum.

---

## P1 — Important before growth

- [ ] **Dual SwitchBot implementation** — `backend/src/integrations/switchbot.rs` (Rust-native) and `plugins/switchbot.py` exist in parallel with different field names. They will diverge. Delete the Rust module and route through the Python plugin.

- [ ] **Bridge MQTT connection-per-request** — Every bridge-routed HTTP call opens a new TLS handshake to the broker. With 30s polling × N devices this hammers the broker. Implement a persistent or pooled `aiomqtt` connection in `bridge_client.py`.

- [ ] **Session revocation** — 7-day JWTs have no server-side revocation. An intercepted token stays valid until expiry. Add a `sessions` table and validate against it, or shorten token lifetime with refresh tokens.

- [ ] **SQLite WAL mode** — The polling loop writes for every integration every 30s while HTTP handlers also write. Without WAL mode these serialize and HTTP responses stall. Enable `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;` at startup.

- [ ] **No CI pipeline** — Rust `cargo test` and Python `pytest` exist but are never run automatically. Set up GitHub Actions (or equivalent) to run on every push.

---

## P2 — Polish before growth

- [ ] **Integration error surfacing** — `status` and `error` fields are written by the polling loop but it's unclear whether the UI clearly flags broken integrations to users vs. silently showing stale data.

- [ ] **Pagination** — `list_all_integration_devices_for_user` and `list_integration_devices_for_room` are unbounded. Add limit/offset or cursor pagination before large device counts become a latency problem.

- [ ] **Plugin runner sandboxing** — Plugins run in the same process as the runner and can read all env vars (including `MQTT_PASS`). At minimum isolate env vars; ideally run plugins in subprocesses.

- [ ] **Structured logging / observability** — No log aggregation, request tracing, or metrics. Need to be able to answer "why did this user's integration stop working at 3pm?" before real users.

- [ ] **SQLite backup strategy** — Single-file DB with no automated snapshots. Add nightly `VACUUM INTO` to S3/R2 (one-liner cron).

---

## Completed

<!-- Move items here as they ship -->
