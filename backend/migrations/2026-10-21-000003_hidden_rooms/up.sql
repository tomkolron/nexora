-- Rooms the user hid from the home page (JSON array of template ids), e.g.
-- while still setting one up.
ALTER TABLE users ADD COLUMN hidden_room_ids TEXT NOT NULL DEFAULT '[]';
