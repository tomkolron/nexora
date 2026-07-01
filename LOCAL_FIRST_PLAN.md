# Local-First Architecture Plan

## Goal
Make Nexora work offline and with ultra-low latency by making local SQLite the source of truth,
with async background sync to the cloud backend. Device control (MQTT/LAN) is already local —
this plan covers config data: rooms, devices, commands, device state.

## Current state
- Tauri app has local SQLite with `dirty` flags on every entity — schema is ready
- `sync_now` does a full pull-and-replace from the backend (one-directional)
- Mutations go direct to the REST API, bypassing local SQLite entirely
- Web frontend has no local store at all
- Backend `device_states` stores a single blob per device (incompatible with Tauri's per-key model)

---

## Implementation Steps

### Step 1 — Backend: normalize device_states [ ]
Add a migration to split `device_states.state` (blob) into per-key rows matching the Tauri schema.
New schema: `(user_id, device_id, key, value, updated_at)` with PK `(user_id, device_id, key)`.
Update the MQTT handler that writes device state to upsert per-key rows.
Update `GET /devices/{id}` to re-aggregate per-key rows into the response shape the frontend expects.

Files: `backend/migrations/`, `backend/src/devices.rs` (or wherever state writes happen), `backend/src/web.rs`

### Step 2 — Backend: sync endpoints [ ]
Add three endpoints to `backend/src/web.rs`:

**`POST /sync/push`**
Body: `{ rooms, devices, commands, device_states }` — arrays of dirty local records.
Upserts each record, sets `updated_at = now()`. Returns server-assigned timestamps.
Auth: existing session/bearer token middleware.

**`GET /sync/changes?since=<unix_ms>`**
Returns all records across all entity tables modified after the given timestamp.
Enables incremental pull so `sync_now` stops doing full replace.

**`GET /sync/snapshot`**  
Replaces the current ad-hoc multi-fetch in `sync_now`. Single endpoint, full dump of user's data.

### Step 3 — Tauri: push-back sync [ ]
New Tauri command `push_dirty(api_base, token)` in `app/src-tauri/src/sync.rs`:
- SELECT all rows where `dirty = 1` across rooms, room_components, devices, commands
- POST to `/sync/push`
- On success: UPDATE dirty = 0, update sync_meta.last_synced_at

Update `sync_now` to use `/sync/changes?since=<last_synced_at>` for incremental pull instead of full replace.

New sync lifecycle (called from frontend via invoke):
1. `push_dirty` — flush local writes first
2. `sync_changes` — pull only what changed since last sync
3. Emit `sync://complete` Tauri event to webview

Trigger sync on: app launch, network reconnect event, after any local write.

### Step 4 — Tauri: mutation layer [ ]
Add write commands to `app/src-tauri/src/`:
- `upsert_room(room)` — INSERT OR REPLACE, dirty=1
- `delete_room(id)` — mark deleted (add `deleted_at` column) or hard delete + push immediately
- `upsert_room_component(component)`
- `delete_room_component(id)`
- `upsert_device(device)`
- `upsert_command(command)`
- `delete_command(id)`

Update the shared/ui frontend: when `isNative()`, route mutation calls through `invoke()` instead of axios.
The `isNative()` check in `shared/ui/src/lib/api.ts` is the right hook point.

### Step 5 — Web frontend: offline config caching [ ]
Use React Query (`@tanstack/react-query`) with `persistQueryClient` + IndexedDB adapter
(`@tanstack/query-idb-persister`) to persist config data across page reloads and network loss.

Replace the manual `useEffect + Promise.all` fetch pattern in dashboard/page.tsx with
`useQuery` hooks so cache + background revalidation works automatically.

Real-time device state (MQTT WebSocket) stays unchanged.

---

## Non-goals (for now)
- Multi-user / collaborative conflict resolution (last-write-wins is fine)
- Sync for integration devices (Hue etc.) — cloud-only stays fine
- Web frontend SQLite (no PowerSync/Electric yet)
- OTA and firmware data — server-only

## Schema changes summary
```sql
-- Step 1: backend migration
-- Old: device_states(user_id, device_id, state TEXT, updated_at)
-- New:
CREATE TABLE device_state_entries (
  user_id    TEXT NOT NULL,
  device_id  TEXT NOT NULL,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, device_id, key)
);
```

## Key files
| Layer | File |
|---|---|
| Backend migrations | `backend/migrations/` |
| Backend routes | `backend/src/web.rs` |
| Backend device state | `backend/src/devices.rs` (or similar) |
| Tauri sync | `app/src-tauri/src/sync.rs` |
| Tauri commands | `app/src-tauri/src/lib.rs` |
| Tauri DB migrations | `app/src-tauri/migrations/` |
| Shared API client | `shared/ui/src/lib/api.ts` |
| Frontend dashboard | `frontend/src/app/dashboard/` |
