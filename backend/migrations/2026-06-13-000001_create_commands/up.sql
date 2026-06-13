CREATE TABLE commands (
    id         TEXT PRIMARY KEY NOT NULL,
    user_id    TEXT NOT NULL REFERENCES users(id),
    name       TEXT NOT NULL,
    icon       TEXT NOT NULL DEFAULT 'moon',
    color      TEXT NOT NULL DEFAULT '#a78bfa',
    actions    TEXT NOT NULL DEFAULT '{}',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
