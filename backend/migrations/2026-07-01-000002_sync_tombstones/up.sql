CREATE TABLE sync_tombstones (
    id         TEXT PRIMARY KEY NOT NULL,
    user_id    TEXT NOT NULL REFERENCES users(id),
    kind       TEXT NOT NULL,
    entity_id  TEXT NOT NULL,
    deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX sync_tombstones_user_deleted_at_idx ON sync_tombstones(user_id, deleted_at);
