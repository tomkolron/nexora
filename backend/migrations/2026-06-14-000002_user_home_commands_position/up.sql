-- Where the "Custom commands" block sits in the home layout (index among rooms;
-- 0 = top, which is the pre-existing position).
ALTER TABLE users ADD COLUMN home_commands_position INTEGER NOT NULL DEFAULT 0;
