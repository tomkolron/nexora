-- Sensor history, compact: each (home, device, topic) is a numeric series, so
-- a reading is just (series, unix seconds, value) instead of repeating three
-- text IDs. Raw readings are kept for a day, then as 5-minute means for the
-- chart's longest range (devices::ingest::prune_readings).
CREATE TABLE sensor_series (
    id        INTEGER PRIMARY KEY NOT NULL,
    user_id   TEXT NOT NULL,
    device_id TEXT NOT NULL,
    topic     TEXT NOT NULL,
    UNIQUE (user_id, device_id, topic)
);

INSERT INTO sensor_series (user_id, device_id, topic)
SELECT DISTINCT user_id, device_id, topic FROM sensor_readings ORDER BY user_id, device_id, topic;

CREATE TABLE sensor_readings_new (
    id          INTEGER PRIMARY KEY NOT NULL,
    series_id   INTEGER NOT NULL REFERENCES sensor_series (id) ON DELETE CASCADE,
    -- Unix seconds, UTC.
    recorded_at INTEGER NOT NULL,
    value       REAL NOT NULL
);

INSERT INTO sensor_readings_new (id, series_id, recorded_at, value)
SELECT r.id, s.id, CAST(strftime('%s', r.recorded_at) AS INTEGER), r.value
FROM sensor_readings r
JOIN sensor_series s ON s.user_id = r.user_id AND s.device_id = r.device_id AND s.topic = r.topic
WHERE strftime('%s', r.recorded_at) IS NOT NULL
ORDER BY r.id;

DROP TABLE sensor_readings;
ALTER TABLE sensor_readings_new RENAME TO sensor_readings;
-- Serves the chart (one series, a time range) and the cleanup (each series,
-- everything before a time).
CREATE INDEX sensor_readings_series_time ON sensor_readings (series_id, recorded_at);

-- 5-minute means of readings older than the raw window.
CREATE TABLE sensor_rollups (
    series_id INTEGER NOT NULL REFERENCES sensor_series (id) ON DELETE CASCADE,
    -- Unix seconds at the start of the 5-minute bucket.
    bucket    INTEGER NOT NULL,
    value     REAL NOT NULL,
    samples   INTEGER NOT NULL,
    PRIMARY KEY (series_id, bucket)
) WITHOUT ROWID;
