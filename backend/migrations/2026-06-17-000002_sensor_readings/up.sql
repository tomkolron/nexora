CREATE TABLE sensor_readings (
    id          INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    user_id     TEXT NOT NULL,
    device_id   TEXT NOT NULL,
    topic       TEXT NOT NULL,
    value       REAL NOT NULL,
    recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX sensor_readings_lookup ON sensor_readings (user_id, device_id, topic, recorded_at);
