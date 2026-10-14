-- Presence detection: the paired phone, and the automation it drives.
--
-- Both tables are keyed by (user_id, subject). The household has exactly one
-- resident and one phone, and no logic may assume otherwise — the subject key
-- exists so a second one could be added later without a migration, nothing more.

-- The paired phone. `mac` is the identity; `last_known_ip` is only a hint for
-- where to probe next and is expected to drift as DHCP reassigns it.
CREATE TABLE presence_subjects (
    user_id       TEXT NOT NULL REFERENCES users(id),
    subject       TEXT NOT NULL,
    mac           TEXT NOT NULL,
    last_known_ip TEXT NOT NULL,
    -- NULL until the first successful probe. Distinct from "seen long ago".
    last_seen     TIMESTAMP,
    -- Persisted so a backend restart resumes where it left off instead of
    -- assuming the resident is home and firing a spurious return action.
    state         TEXT NOT NULL DEFAULT 'home',
    updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, subject)
);

-- The automation. Ships disabled and controlling nothing; the master toggle
-- stays off until at least one device is selected in at least one list.
CREATE TABLE presence_automations (
    user_id            TEXT NOT NULL REFERENCES users(id),
    subject            TEXT NOT NULL,
    enabled            BOOLEAN NOT NULL DEFAULT 0,
    -- JSON arrays of component ids — the same stable key command actions use.
    -- Two separate lists, not one list with a toggle: leaving is broad (the
    -- whole house), returning is narrow (the entrance). They rarely match, and
    -- a device may appear in one, both, or neither.
    turn_off_on_away   TEXT NOT NULL DEFAULT '[]',
    turn_on_on_home    TEXT NOT NULL DEFAULT '[]',
    -- Surfaced in the UI as minutes. The miss threshold is derived from this
    -- and the poll interval rather than stored, so the two cannot drift.
    away_delay_secs    INTEGER NOT NULL DEFAULT 600,
    require_dark       BOOLEAN NOT NULL DEFAULT 1,
    require_room_empty BOOLEAN NOT NULL DEFAULT 1,
    -- Sun elevation is computed locally from these; `require_dark` cannot be
    -- enabled without them. No cloud API for something this computable.
    latitude           REAL,
    longitude          REAL,
    updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, subject)
);
