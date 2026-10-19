-- Server-side automations: timers ("turn off in 30 min", "every weekday at
-- 07:00") and presence rules ("when Tom arrives after 18:00 → porch on").
-- trigger_json / condition_json / actions_json are JSON documents (see
-- automations/models.rs); next_fire_at is the only part the scheduler queries,
-- so it is a real column.
CREATE TABLE automations (
    id             TEXT PRIMARY KEY NOT NULL,
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name           TEXT NOT NULL DEFAULT '',
    enabled        BOOLEAN NOT NULL DEFAULT 1,
    trigger_json   TEXT NOT NULL,
    condition_json TEXT NOT NULL DEFAULT '{}',
    actions_json   TEXT NOT NULL DEFAULT '[]',
    -- UTC instant of the next time-based run; NULL for presence rules and for
    -- disabled automations.
    next_fire_at   TIMESTAMP,
    last_fired_at  TIMESTAMP,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX automations_user ON automations(user_id);
CREATE INDEX automations_due ON automations(next_fire_at) WHERE next_fire_at IS NOT NULL;

-- Per-user automation settings. Kept out of `users` so the scheduler owns it.
CREATE TABLE automation_settings (
    user_id            TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- IANA zone the recurring times and time windows are evaluated in. NULL
    -- until the app sets one (it then sends the browser's); treated as UTC.
    timezone           TEXT,
    -- A phone missing from the LAN this long counts as gone (phones sleep Wi-Fi).
    away_after_minutes INTEGER NOT NULL DEFAULT 10,
    -- JSON array of managed device ids that run the LAN presence scan.
    scanner_device_ids TEXT NOT NULL DEFAULT '[]',
    -- Last time any scanner reported a completed sweep.
    last_scan_at       TIMESTAMP,
    updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- People whose phone's presence on the home Wi-Fi drives arrive/leave rules.
CREATE TABLE presence_people (
    id           TEXT PRIMARY KEY NOT NULL,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    -- Lower-case, colon-separated (aa:bb:cc:dd:ee:ff).
    mac          TEXT NOT NULL,
    is_home      BOOLEAN NOT NULL DEFAULT 0,
    last_seen_at TIMESTAMP,
    -- When is_home last flipped.
    changed_at   TIMESTAMP,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, mac)
);

-- Every MAC a scanner has seen on the LAN recently, so the app can offer
-- "pick your phone" instead of making the user type an address.
CREATE TABLE lan_neighbors (
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mac           TEXT NOT NULL,
    ip            TEXT NOT NULL DEFAULT '',
    reporter_id   TEXT NOT NULL DEFAULT '',
    first_seen_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, mac)
);
