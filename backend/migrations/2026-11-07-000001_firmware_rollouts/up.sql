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

-- Each device a rollout has reached, and how that's going. A device has 72
-- hours from `since` (when the rollout first targeted it): it's sent the
-- release whenever it's online in that time, and retried after a failure.
--   state: waiting (for it to be online, or for its next try) | sent (on its
--          way now) | updated | failed | expired (not online in its 72 hours)
--          | skipped (its board isn't in the release, or it was deleted)
--   attempts: times sent; errors: times it reported a failure or rolled back
CREATE TABLE rollout_devices (
    rollout_id   TEXT NOT NULL REFERENCES firmware_rollouts (id) ON DELETE CASCADE,
    device_id    TEXT NOT NULL,
    home_id      TEXT NOT NULL,
    state        TEXT NOT NULL,
    detail       TEXT,
    since        TIMESTAMP NOT NULL,
    attempts     INTEGER NOT NULL DEFAULT 0,
    errors       INTEGER NOT NULL DEFAULT 0,
    last_sent_at TIMESTAMP,
    updated_at   TIMESTAMP NOT NULL,
    PRIMARY KEY (rollout_id, device_id)
);
CREATE INDEX rollout_devices_state ON rollout_devices (rollout_id, state);
