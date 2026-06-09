CREATE TABLE templates (
    id         TEXT PRIMARY KEY NOT NULL,
    user_id    TEXT NOT NULL REFERENCES users(id),
    name       TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE template_components (
    id             TEXT PRIMARY KEY NOT NULL,
    template_id    TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
    component_type TEXT NOT NULL DEFAULT 'toggle',
    label          TEXT NOT NULL,
    topic_suffix   TEXT NOT NULL,
    cmd_suffix     TEXT,
    config         TEXT NOT NULL DEFAULT '{}',
    grid_x         INTEGER NOT NULL DEFAULT 0,
    grid_y         INTEGER NOT NULL DEFAULT 0,
    grid_w         INTEGER NOT NULL DEFAULT 2,
    grid_h         INTEGER NOT NULL DEFAULT 2,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
