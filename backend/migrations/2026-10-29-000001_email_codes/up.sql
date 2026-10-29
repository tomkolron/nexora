-- One-time codes emailed to prove someone owns an address: before an account
-- is created (purpose 'signup') and to reset a forgotten password
-- ('password_reset'). Only a keyed hash of the code is stored.
CREATE TABLE email_codes (
    id TEXT PRIMARY KEY NOT NULL,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL,
    expires_at TIMESTAMP NOT NULL,
    consumed_at TIMESTAMP
);

CREATE INDEX email_codes_by_email ON email_codes (email, purpose, created_at);
