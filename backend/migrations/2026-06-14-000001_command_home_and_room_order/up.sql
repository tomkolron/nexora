-- Commands can be pinned to the home screen as one-tap buttons.
ALTER TABLE commands ADD COLUMN show_on_home BOOLEAN NOT NULL DEFAULT 0;

-- Rooms (templates) gain an explicit display order.
ALTER TABLE templates ADD COLUMN position INTEGER NOT NULL DEFAULT 0;

-- Backfill position so the existing view is preserved: rooms were shown
-- newest-first (created_at DESC), so the newest room gets position 0.
UPDATE templates
SET position = (
    SELECT COUNT(*) FROM templates t2
    WHERE t2.user_id = templates.user_id
      AND t2.created_at > templates.created_at
);
