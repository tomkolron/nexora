-- Back to one row per reading with its IDs repeated; 5-minute means come back
-- as one reading each, at the middle of their bucket.
CREATE TABLE sensor_readings_old (
    id          INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    user_id     TEXT NOT NULL,
    device_id   TEXT NOT NULL,
    topic       TEXT NOT NULL,
    value       REAL NOT NULL,
    recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO sensor_readings_old (user_id, device_id, topic, value, recorded_at)
SELECT s.user_id, s.device_id, s.topic, x.value, datetime(x.t, 'unixepoch')
FROM (
    SELECT series_id, bucket + 150 AS t, value, 0 AS id FROM sensor_rollups
    UNION ALL
    SELECT series_id, recorded_at, value, id FROM sensor_readings
) x
JOIN sensor_series s ON s.id = x.series_id
ORDER BY x.t, x.id;

DROP TABLE sensor_rollups;
DROP TABLE sensor_readings;
DROP TABLE sensor_series;
ALTER TABLE sensor_readings_old RENAME TO sensor_readings;
CREATE INDEX sensor_readings_lookup ON sensor_readings (user_id, device_id, topic, recorded_at);
