-- Fleet rollouts of the server's firmware release (backend/src/ota/rollouts.rs):
-- which homes get it (the listed ones, plus `percent` of the rest, picked by a
-- stable hash of the home), how fast, and when to stop on failures.
--   status: active | paused | done | cancelled
CREATE TABLE firmware_rollouts (
    id            TEXT PRIMARY KEY NOT NULL,
    version       TEXT NOT NULL,
    status        TEXT NOT NULL,
    percent       INTEGER NOT NULL,
    home_ids      TEXT NOT NULL DEFAULT '[]',
    per_minute    INTEGER NOT NULL,
    max_failures  INTEGER NOT NULL,
    status_reason TEXT,
    created_by    TEXT NOT NULL,
    created_at    TIMESTAMP NOT NULL,
    updated_at    TIMESTAMP NOT NULL
);
CREATE INDEX firmware_rollouts_status ON firmware_rollouts (status);

-- Each device a rollout has sent the release to, and how that went.
--   state: sent (on its way now) | queued (installs when it next comes online)
--          | updated | failed | skipped (its board isn't in the release)
CREATE TABLE rollout_devices (
    rollout_id TEXT NOT NULL REFERENCES firmware_rollouts (id) ON DELETE CASCADE,
    device_id  TEXT NOT NULL,
    home_id    TEXT NOT NULL,
    state      TEXT NOT NULL,
    detail     TEXT,
    sent_at    TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL,
    PRIMARY KEY (rollout_id, device_id)
);
CREATE INDEX rollout_devices_state ON rollout_devices (rollout_id, state);
