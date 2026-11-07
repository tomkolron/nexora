-- Indexes for the home-health monitor (backend/src/health): its per-minute
-- pass now reads only what changed, and every query it runs should find its
-- rows by index instead of scanning the table.

-- Quiet devices to ping, and online devices that stopped answering.
CREATE INDEX device_health_seen ON device_health (last_seen_at);
-- One home's connections and reboots in the last 24 h (device_events_lookup
-- has device_id before kind, so it only narrows by user).
CREATE INDEX device_events_window ON device_events (user_id, kind, created_at);
-- One home's devices, rooms, components, integrations and builds.
CREATE INDEX managed_devices_user ON managed_devices (user_id);
CREATE INDEX templates_user ON templates (user_id);
CREATE INDEX template_components_template ON template_components (template_id);
CREATE INDEX integrations_user ON integrations (user_id);
CREATE INDEX firmware_builds_latest ON firmware_builds (device_id, status, created_at);
