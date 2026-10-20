-- Email + password sign-in. NULL password_hash = the account has no password
-- (Google-only). Argon2id PHC strings, never plaintext.
ALTER TABLE users ADD COLUMN password_hash TEXT;
-- Embedded in every session token; bumping it revokes all of the user's
-- existing sessions (password change, "sign out everywhere").
ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0;
