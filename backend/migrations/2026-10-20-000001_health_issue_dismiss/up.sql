-- A user can dismiss an open issue. It stays hidden while the problem lasts;
-- if it clears and comes back, that is a new row and shows again.
ALTER TABLE health_issues ADD COLUMN dismissed_at TIMESTAMP;
