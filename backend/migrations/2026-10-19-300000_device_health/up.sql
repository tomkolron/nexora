-- Home health: what the backend has observed about each device's connection,
-- a short history of connection events, and the issues diagnosed from both.

-- Latest connectivity + vitals per ESP32 device, keyed by the MQTT topic path
-- (home/{user_id}/devices/{device_id}) so a device id published under another
-- user's tree can never touch this user's row.
--   status: 'unknown' (never observed) | 'online' | 'offline'
--   rssi: Wi-Fi signal in dBm, smoothed across reports
CREATE TABLE device_health (
    user_id           TEXT NOT NULL,
    device_id         TEXT NOT NULL,
    status            TEXT NOT NULL DEFAULT 'unknown',
    status_changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at      TIMESTAMP,
    rssi              INTEGER,
    uptime_s          BIGINT,
    free_heap         INTEGER,
    min_free_heap     INTEGER,
    reset_reason      TEXT,
    heartbeat_at      TIMESTAMP,
    PRIMARY KEY (user_id, device_id)
);

-- Connection history, pruned by age and per-device count (health::db::prune).
--   kind: 'connect' | 'disconnect' | 'reboot' (detail = reset reason)
CREATE TABLE device_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    user_id    TEXT NOT NULL,
    device_id  TEXT NOT NULL,
    kind       TEXT NOT NULL,
    detail     TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX device_events_lookup ON device_events (user_id, device_id, kind, created_at);

-- Diagnosed problems. One open row per (user, subject, code); resolving sets
-- resolved_at, and resolved rows are pruned after the retention window.
--   subject_kind: 'device' | 'integration' | 'integration_device'
--   severity: 'critical' | 'warning' | 'info'
CREATE TABLE health_issues (
    id            TEXT PRIMARY KEY NOT NULL,
    user_id       TEXT NOT NULL,
    subject_kind  TEXT NOT NULL,
    subject_id    TEXT NOT NULL,
    code          TEXT NOT NULL,
    severity      TEXT NOT NULL,
    title         TEXT NOT NULL,
    detail        TEXT NOT NULL,
    first_seen_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at   TIMESTAMP
);
CREATE UNIQUE INDEX health_issues_open
    ON health_issues (user_id, subject_id, code) WHERE resolved_at IS NULL;
