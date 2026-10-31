-- Shared homes. A home is still identified by its owner's user id (every
-- room, device, MQTT topic and flashed firmware is keyed by it); other
-- accounts join it as members. An account belongs to at most one home it
-- doesn't own.
CREATE TABLE home_members (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    home_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    -- 'admin' | 'member' | 'guest'
    role TEXT NOT NULL,
    invited_by TEXT,
    created_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL
);

CREATE INDEX home_members_by_home ON home_members (home_id);

-- Per-member limits below the role. No row means full control. A device's
-- own row wins over its room's.
CREATE TABLE member_access (
    user_id TEXT NOT NULL REFERENCES home_members (user_id) ON DELETE CASCADE,
    -- 'room' | 'device' | 'integration_device'
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    -- 'control' | 'view' | 'none'
    level TEXT NOT NULL,
    PRIMARY KEY (user_id, subject_kind, subject_id)
);

-- Single-use invite links. Only a hash of the token is stored.
CREATE TABLE home_invites (
    id TEXT PRIMARY KEY NOT NULL,
    home_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    -- When set, only an account with this email can accept.
    email TEXT,
    role TEXT NOT NULL,
    -- The member_access rows to create on accept, as JSON.
    access_json TEXT NOT NULL DEFAULT '[]',
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL,
    expires_at TIMESTAMP NOT NULL,
    accepted_at TIMESTAMP,
    accepted_by TEXT,
    revoked_at TIMESTAMP
);

CREATE INDEX home_invites_by_home ON home_invites (home_id);

-- A presence person can be a member of the home ("when Dana gets home").
ALTER TABLE presence_people ADD COLUMN member_user_id TEXT;
