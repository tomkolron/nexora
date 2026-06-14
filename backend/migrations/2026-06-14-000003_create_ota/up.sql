-- OTA: firmware builds, per-device firmware state, and an event log for reporting.

CREATE TABLE firmware_builds (
    id            TEXT PRIMARY KEY NOT NULL,
    user_id       TEXT NOT NULL REFERENCES users(id),
    device_id     TEXT NOT NULL REFERENCES managed_devices(id),
    version       TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'queued',  -- queued|building|success|failed
    sha256        TEXT,
    size          INTEGER,
    artifact_path TEXT,
    log           TEXT,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE device_firmware (
    device_id        TEXT PRIMARY KEY NOT NULL REFERENCES managed_devices(id),
    current_version  TEXT,
    target_version   TEXT,
    ota_status       TEXT NOT NULL DEFAULT 'idle',  -- idle|pending|downloading|applied|failed
    ota_progress     INTEGER NOT NULL DEFAULT 0,
    last_error       TEXT,
    last_ota_at      TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE ota_events (
    id          TEXT PRIMARY KEY NOT NULL,
    device_id   TEXT NOT NULL,
    user_id     TEXT NOT NULL,
    version     TEXT NOT NULL,
    phase       TEXT NOT NULL,   -- triggered|downloading|applied|rebooted|failed
    detail      TEXT,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
