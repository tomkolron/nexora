-- Set when an owner deletes their account but hands the home to a member.
-- The row stays as the home's anchor (rooms, devices, MQTT topics and older
-- firmware are keyed by its id) with the person's details scrubbed; nobody
-- can sign in as it.
ALTER TABLE users ADD COLUMN deleted_at TIMESTAMP;
