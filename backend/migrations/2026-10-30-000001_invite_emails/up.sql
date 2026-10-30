-- One row per invite email sent, so the per-home hourly cap counts resends
-- too (a resend reuses its invite's row in home_invites).
CREATE TABLE invite_emails (
    id      INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    home_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    sent_at TIMESTAMP NOT NULL
);
CREATE INDEX invite_emails_by_home ON invite_emails (home_id, sent_at);
