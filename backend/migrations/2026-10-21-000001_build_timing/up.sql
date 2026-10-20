-- When the compile actually started (builds queue behind each other) and when
-- it finished, so clients can show progress against a typical build time.
ALTER TABLE firmware_builds ADD COLUMN started_at TIMESTAMP;
ALTER TABLE firmware_builds ADD COLUMN finished_at TIMESTAMP;
