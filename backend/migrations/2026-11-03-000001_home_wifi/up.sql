-- A home's Wi-Fi, so setting up its next device needs no typing. `secret` is
-- the network name and password together, AES-256-GCM encrypted with
-- NEXORA_ENCRYPTION_KEY (crypto::encrypt_secret): nothing about the network is
-- stored in plaintext. Only the home's owner and admins can read it.
CREATE TABLE home_wifi (
    home_id    TEXT PRIMARY KEY NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    secret     TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL
);
