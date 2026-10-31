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
`SESSION_SECRET_KEY`, `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY`) are Docker
Compose secrets: mounted as files at `/run/secrets/<name>` and passed as
`NAME_FILE`, never as environment variables, so they don't show in
`docker inspect` or `docker compose config`. The backend
(`backend/src/secrets.rs`) and integration runner read `NAME_FILE` when `NAME`
isn't set. Everything else (URLs, `GOOGLE_CLIENT_ID`, `NEXT_PUBLIC_*`) is plain
config and stays an environment variable.

## Everyday use

```sh
scripts/secrets edit production       # change a value (opens $EDITOR, re-encrypts on save)
scripts/start_dev                     # dev stack with secrets/development.env
scripts/secrets decrypt development   # write a plaintext .env.development for
                                      # tools that read the file directly
                                      # (Next.js / app builds, APK scripts)
```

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

- `sops` ≥ 3.9 and `age` on your machine and the VPS (`pacman -S sops age`,
  `brew install sops age`, `apt install age` + the sops release binary).
- Docker Compose ≥ 2.23.1 wherever the stack runs (`docker compose version`):
  it's needed for secrets read from environment variables.

## One-time setup

1. **Your key.** `age-keygen -o ~/.config/sops/age/keys.txt` (macOS:
   `~/Library/Application Support/sops/age/keys.txt`, or set
   `SOPS_AGE_KEY_FILE`). It prints your public key (`age1…`). **Back up the
   private key in your password manager**: if it and the VPS key are lost,
   the encrypted files can't be recovered.
2. **The VPS's key.** As the deploy user on the VPS:
   `age-keygen -o ~/.config/sops/age/keys.txt && chmod 600 ~/.config/sops/age/keys.txt`.
   This private key never leaves the server.
3. **Put both public keys in `.sops.yaml`**, replacing `AGE_PUBLIC_KEY_TOM` and
   `AGE_PUBLIC_KEY_VPS`.
4. **Encrypt the existing files.** Bring the VPS's `.env.production` to your
   machine over `scp` (not chat), then:
   ```sh
   scripts/secrets import production
   scripts/secrets import development
   ```
   Check them with `scripts/secrets edit …` (remove quotes around values, make
   sure every secret above is present), commit `.sops.yaml` and `secrets/`.
5. **After a deploy has run from the encrypted file**, delete the plaintext
   `.env.production` from the VPS and from your machine. Until
   `secrets/production.env` exists, deploys fall back to the plaintext file.

## Adding or removing someone (or a server)

Add or remove their public key in `.sops.yaml`, then re-encrypt:

```sh
sops updatekeys secrets/production.env
```

When removing a key, also rotate the secrets it could read: it can still
decrypt older versions in git history.
