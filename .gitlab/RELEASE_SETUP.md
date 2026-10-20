# Release CI Setup

All secrets live in **GitLab → Settings → CI/CD → Variables**.
Mark each one as **Masked** (and **Protected** if you only want them on protected tags/branches).

---

## 1 — Tauri updater keypair (desktop in-app updates)

The desktop app installs updates itself (see `docs/app-updates.md`): every
release bundle is signed with this key, and the app refuses an update whose
signature doesn't match the public key it was built with.

Run once, on your own machine, and choose a password:
```sh
cd app && npm run tauri -- signer generate -w ~/.tauri/nexora.key
```

This writes `~/.tauri/nexora.key` (private, **never commit it**) and
`~/.tauri/nexora.key.pub` (public). Back both up, with the password, in a
password manager. **If the private key or its password is lost, installed apps
can't verify any later update** — users would have to reinstall by hand from
the download page once, onto a build with the new key.

| Variable | Value | Flags |
|---|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | contents of `~/.tauri/nexora.key` | Masked, Protected |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | the password you chose | Masked, Protected |
| `TAURI_UPDATER_PUBKEY` | contents of `~/.tauri/nexora.key.pub` (one base64 line) | — (not secret) |

CI passes the public key to the build (`scripts/tauri_release_config`), so
`plugins.updater.pubkey` in `tauri.conf.json` stays empty in the repo. You can
commit the public key there instead; it isn't secret.

Without these variables releases still build and publish, but they're
**download-only**: apps see the new version and offer the file to download,
not an in-app install. Mark them Protected only if your `v*` tags are
protected (Settings → Repository → Protected tags), or tag pipelines won't see them.

---

## 2 — Android keystore

Generate once. **Never lose this file** — losing it means you can never update the
app on existing users' devices (Google Play treats a new key as a new app).

```sh
keytool -genkey -v \
  -keystore nexora-release.jks \
  -alias nexora \
  -keyalg RSA -keysize 4096 \
  -validity 10000
```

Back up `nexora-release.jks` in 1Password or similar before continuing.

```sh
base64 -i nexora-release.jks | pbcopy   # macOS — paste into the variable below
```

| Variable | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | base64 output from above |
| `ANDROID_KEY_ALIAS` | `nexora` (or whatever alias you used) |
| `ANDROID_KEY_PASSWORD` | key password |
| `ANDROID_STORE_PASSWORD` | keystore password |

---

## 3 — Cloudflare R2 (required for publish job)

### Create the bucket

1. Cloudflare Dashboard → **R2 Object Storage** → **Create bucket**
   - Name: `nexora-releases`
   - Location: Automatic (or closest to your users)

### Create an API token

1. R2 → **Manage R2 API Tokens** → **Create API Token**
   - Token name: `nexora-releases-ci`
   - Permissions: **Object Read & Write** on bucket `nexora-releases`
   - Click **Create API Token**
2. Copy **Access Key ID** and **Secret Access Key** — shown once only.

### Connect a custom domain (public download URL)

1. Open the bucket → **Settings** tab → **Custom Domains** → **Connect Domain**
2. Enter `releases.nexora.app` (the domain must be on Cloudflare)
3. This becomes your `CF_R2_PUBLIC_URL`.

Without a custom domain the bucket is private — files won't be publicly downloadable.
You can use the temporary `r2.dev` subdomain for testing but it's rate-limited.

### Find your Account ID

Top-right of the Cloudflare dashboard, or **R2** overview page → right sidebar.

### Verify R2 access locally before adding to CI

```sh
AWS_ACCESS_KEY_ID=<your-key> \
AWS_SECRET_ACCESS_KEY=<your-secret> \
aws s3 ls s3://nexora-releases \
  --endpoint-url https://<account-id>.r2.cloudflarestorage.com \
  --region auto
```

An empty listing (no error) means the credentials work.

| Variable | Value |
|---|---|
| `CF_R2_ACCOUNT_ID` | Cloudflare account ID |
| `CF_R2_ACCESS_KEY_ID` | API token access key |
| `CF_R2_SECRET_ACCESS_KEY` | API token secret |
| `CF_R2_BUCKET_NAME` | `nexora-releases` |
| `CF_R2_PUBLIC_URL` | `https://releases.nexora.app` (no trailing slash) |

---

## 4 — macOS signing & notarization (optional, needed for Gatekeeper)

**Requires:** Apple Developer Program membership ($99/year) → developer.apple.com/programs

1. Xcode / Keychain Access → create a **Developer ID Application** certificate
   (not "Apple Distribution" — that's App Store only)
2. Export from Keychain as `.p12` with a password
3. `base64 -i cert.p12 | pbcopy` → paste into `APPLE_CERTIFICATE`
4. Generate an app-specific password at appleid.apple.com (for notarization, not your real password)

| Variable | Value |
|---|---|
| `APPLE_CERTIFICATE` | base64 of your Developer ID .p12 |
| `APPLE_CERTIFICATE_PASSWORD` | .p12 export password |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: Your Name (TEAMID)` |
| `APPLE_ID` | your Apple ID email |
| `APPLE_PASSWORD` | app-specific password from appleid.apple.com |
| `APPLE_TEAM_ID` | 10-character team ID from developer.apple.com/account |

Without these the macOS build still works but the `.dmg` won't pass Gatekeeper on
clean macOS installs ("unidentified developer" warning on first open).

---

## 5 — Windows code signing (optional)

**Options (pick one):**

**A) OV certificate (~$150–$300/yr)** — DigiCert, Sectigo, SSL.com
- Download the `.pfx` they issue
- `base64 -i cert.pfx | pbcopy` → `WINDOWS_CERTIFICATE`
- SmartScreen shows "Unknown publisher" until the binary builds reputation

**B) EV certificate (~$300–$500/yr)** — immediate SmartScreen trust
- Requires cloud signing (DigiCert KeyLocker, SSL.com eSigner) since physical
  hardware tokens don't work in CI
- Modify the signing step in `.gitlab-ci.yml` to call their CLI

**C) Microsoft Trusted Signing (~$10/mo)** — recommended for new apps
- portal.azure.com → Trusted Signing
- EV-level SmartScreen trust with no hardware token
- Replace the `signtool.exe` block with the MS Trusted Signing CLI

| Variable (options A/B) | Value |
|---|---|
| `WINDOWS_CERTIFICATE` | base64 of your .pfx |
| `WINDOWS_CERTIFICATE_PASSWORD` | .pfx password |

Without these the Windows installer still works, just unsigned (SmartScreen warns first run).

---

## 6 — GitLab runner requirements

| Job | Runner tag | Notes |
|---|---|---|
| `release:build:linux` | `saas-linux-small-amd64` | Free on all GitLab.com plans |
| `release:build:android` | `saas-linux-small-amd64` | Same runner, ~25–35 min |
| `release:build:macos` | `saas-macos-medium-m1` | Requires paid plan or self-hosted |
| `release:build:windows` | `saas-windows-amd64-2` | Beta as of 2025 — use self-hosted if unstable |
| `release:publish` | `saas-linux-small-amd64` | Light job, just AWS CLI uploads |

For **self-hosted runners**: register with the matching tag and the pipeline will pick them up.
A self-hosted macOS machine registered with tag `saas-macos-medium-m1` works as a drop-in.

---

## Release flow

```sh
# No version bump in the repo: CI stamps the tag's version into every build
# (desktop bundles, and the APK's versionName / versionCode).
# An annotated tag's message becomes the release notes shown in the app.
git tag -a v1.0.0 -m "Faster sync, new scene editor"
git push origin v1.0.0
```

Versions must be `MAJOR.MINOR.PATCH` and must only go up: the apps compare
them, and Android refuses an APK with a lower versionCode than the installed one.

GitLab triggers the pipeline automatically. All four platforms build in parallel (~20–30 min),
then the publish job uploads everything to R2 and writes:
- `releases.nexora.app/releases/v1.0.0/latest.json`  — permanent versioned copy
- `releases.nexora.app/releases/latest.json`          — always the newest release

Your website download page fetches the second URL, and so do the apps' update
checks (via the site's `/releases/latest` and `/releases/updater`). The
manifest's `platforms` section lists the signed desktop bundles for the in-app
updater.

### Manual re-run

CI/CD → Pipelines → **Run pipeline** → add variable `VERSION = v1.0.0` → Run.
Optionally add `RELEASE_NOTES` for the notes the app shows.
