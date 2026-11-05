# Secrets

Env values live in `secrets/production.env` and `secrets/development.env`,
committed to the repo but encrypted with [SOPS](https://github.com/getsops/sops)
and [age](https://github.com/FiloSottile/age). Key names stay readable; values
are only readable with a private age key listed in `.sops.yaml`:

| File | Who can decrypt |
|---|---|
| `secrets/production.env` | Tom, the VPS |
| `secrets/development.env` | Tom |

Inside the containers, the actual secrets (`MQTT_PASSWORD`,
`SESSION_SECRET_KEY`, `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY`,
`NEXORA_ENCRYPTION_KEY`) are Docker
Compose secrets: mounted as files at `/run/secrets/<name>` and passed as
`NAME_FILE`, never as environment variables, so they don't show in
`docker inspect` or `docker compose config`. The backend
(`backend/src/secrets.rs`) and integration runner read `NAME_FILE` when `NAME`
isn't set. Everything else (URLs, `GOOGLE_CLIENT_ID`, `NEXT_PUBLIC_*`) is plain
config and stays an environment variable.

`NEXORA_OTA_SIGNING_KEY` (one or more Ed25519 seeds, base64, comma separated,
from `scripts/gen_ota_keys.sh`) signs OTA manifests. Devices accept an update
signed by any public key built into their firmware; the backend signs with
every key it holds. CI builds the release images with production's public
keys, tracked in `firmware/keys/ota_public_key.production.h`; a local build
(dev stack, `scripts/build-firmware-release`) uses
`firmware/keys/ota_public_key.h`, gitignored, with the dev key. The images
carry the header they were built with (`firmware-release/keys/`). It refuses to build firmware that trusts a key
it can't sign with, since a device built then could refuse updates; `GET
/health` shows `"ota_signing": "ok"` when they agree.

### Rotating the OTA signing key (no USB flash)

1. `scripts/gen_ota_keys.sh --add`, where that environment's private keys
   are (`certs/`; for production, `OTA_KEY_HEADER=firmware/keys/ota_public_key.production.h`):
   a new key next to the old one. Commit the printed `NEXORA_OTA_SIGNING_KEY`
   (both seeds) in `secrets/<env>.env` together with the regenerated header,
   so the deploy carries both. If a deploy changes only the secret, restart
   the backend with `scripts/secrets compose <env> up -d --force-recreate
   backend` (Compose doesn't restart it for a changed secret alone).
2. Devices update as usual and get firmware that trusts both keys. Each reports
   the keys it trusts; `GET /admin/ota-keys` (app admins) shows, per key, how
   many devices it alone keeps updatable.
3. When the old key's count is 0, `scripts/gen_ota_keys.sh --retire <id>`,
   update `NEXORA_OTA_SIGNING_KEY` and the header the same way.

A device offline through the whole rotation still trusts only the old key:
keep it until such devices come back and update, or they'll need a USB flash.

`NEXORA_ENCRYPTION_KEY` (32 random bytes, base64) encrypts what the database
keeps secret: integration logins and each home's saved Wi-Fi. Never rotate it
by just replacing it: rows encrypted with the old key become unreadable (saved
Wi-Fi is then simply asked for again; integrations need re-entering).

## Everyday use

```sh
scripts/secrets edit production       # change a value (opens $EDITOR, re-encrypts on save)
scripts/start_dev                     # dev stack with secrets/development.env
```

Or with a plaintext file in between, for tools that read `.env.<env>` directly
(Next.js / app builds, APK scripts) or for editing in your own editor:

```sh
scripts/secrets decrypt development   # secrets/development.env -> .env.development
# ...edit .env.development...
scripts/secrets encrypt development   # .env.development -> secrets/development.env
```

`decrypt` won't overwrite a `.env.<env>` holding changes the encrypted file
doesn't have (`-f` does). `encrypt` also runs `scripts/check-secrets`.

`scripts/secrets compose <env> ARGS...` runs `docker compose ARGS` with the
decrypted values in a private temp file that's deleted afterwards. Deploys use
it on the VPS.

Commit the changed `secrets/*.env` like any other file. The diff shows which
keys changed, not their values.

**Don't quote values** (`EMAIL_FROM=Nexora <no-reply@example.com>`, not
`EMAIL_FROM="…"`): SOPS keeps quotes as part of the value.

**Every variable a compose file needs must be present**, even when empty
(`RESEND_API_KEY=` turns email off): Compose refuses to start without a
secret's variable. `scripts/check-secrets` compares each compose file with its
encrypted env file (key names are readable without a key) and lists what's
missing; CI runs it as `secrets:check`, and deploys wait for it. When a change
needs a new variable, add it to `secrets/<env>.env` in the same MR.

## Requirements

- `sops` ≥ 3.9 and `age` on your machine and the VPS (`sudo pacman -S sops age`,
  `brew install sops age`, `apk add sops age` on Alpine, or on Debian/Ubuntu `sudo apt install age` plus the
  sops release binary from https://github.com/getsops/sops/releases).
  `scripts/secrets` prints the right command when one is missing.
- Docker Compose ≥ 2.23.1 wherever the stack runs (`docker compose version`):
  it's needed for secrets read from environment variables.

## One-time setup

Each machine gets its own age key. `scripts/secrets gen-key` makes it where
sops looks (`~/.config/sops/age/keys.txt`, or
`~/Library/Application Support/sops/age/keys.txt` on macOS;
`SOPS_AGE_KEY_FILE` overrides) and prints its public key (`age1…`).

1. **Your key**, on your machine, in the repo:
   ```sh
   scripts/secrets gen-key
   scripts/secrets set-key tom age1…      # the printed public key
   ```
   **Save the key file in your password manager**: if it and the VPS key are
   lost, the encrypted files can't be recovered.
2. **Dev secrets:**
   ```sh
   scripts/secrets encrypt development    # from your existing .env.development
   ```
3. **The VPS's key**, as the deploy user, in the deploy directory:
   ```sh
   scripts/secrets gen-key
   ```
   Then on your machine: `scripts/secrets set-key vps age1…`. The VPS's
   private key never leaves it, and needs no backup: you can re-encrypt for a
   new one.
4. **Prod secrets.** Copy the VPS's `.env.production` to your machine with
   `scp` (not chat), then:
   ```sh
   scripts/secrets encrypt production
   ```
5. Commit `.sops.yaml` and `secrets/`, and push. Once a deploy has run from the
   encrypted file, delete the plaintext `.env.production` from the VPS and your
   machine. Until `secrets/production.env` exists, deploys use the plaintext file.

`encrypt` refuses while a key that should read the file is still a
placeholder in `.sops.yaml`, so prod waits for step 3.

## Adding or removing someone (or a server)

Add a name under `keys:` in `.sops.yaml` and to the rules for the files they
should read, then fill it in, which also re-encrypts those files:

```sh
scripts/secrets set-key <name> age1…
```

To remove someone, delete their key and its uses from `.sops.yaml`, then run
`sops updatekeys secrets/<env>.env` for each file. Also rotate the secrets it
could read: it can still decrypt older versions in git history.
