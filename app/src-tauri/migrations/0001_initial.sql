CREATE TABLE IF NOT EXISTS rooms (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    name        TEXT NOT NULL,
    position    INTEGER NOT NULL DEFAULT 0,
    synced_at   INTEGER,
    dirty       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS room_components (
    id              TEXT PRIMARY KEY,
    room_id         TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    component_type  TEXT NOT NULL,
    label           TEXT NOT NULL,
    topic_suffix    TEXT NOT NULL,
    cmd_suffix      TEXT,
    config          TEXT NOT NULL DEFAULT '{}',
    grid_x          INTEGER NOT NULL DEFAULT 0,
    grid_y          INTEGER NOT NULL DEFAULT 0,
    grid_w          INTEGER NOT NULL DEFAULT 2,
    grid_h          INTEGER NOT NULL DEFAULT 2,
    dirty           INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS devices (
    id       TEXT PRIMARY KEY,
    user_id  TEXT NOT NULL,
    room_id  TEXT,
    name     TEXT NOT NULL,
    dirty    INTEGER NOT NULL DEFAULT 0
);

-- Normalised live state: one row per (device, topic key).
-- Written by MQTT and LAN message handlers. Never pushed to backend.
CREATE TABLE IF NOT EXISTS device_states (
    device_id   TEXT NOT NULL,
    key         TEXT NOT NULL,
    value       TEXT NOT NULL,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (device_id, key)
);

CREATE TABLE IF NOT EXISTS commands (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL,
    name          TEXT NOT NULL,
    icon          TEXT NOT NULL DEFAULT '',
    color         TEXT NOT NULL DEFAULT '',
    actions       TEXT NOT NULL DEFAULT '{}',
    show_on_home  INTEGER NOT NULL DEFAULT 0,
    dirty         INTEGER NOT NULL DEFAULT 0
);

-- Generic key-value store for sync metadata (last_synced_at, user_id, token, etc.)
CREATE TABLE IF NOT EXISTS sync_meta (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
);

PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
