# Local macOS Production Release

GitLab-hosted macOS runners require a paid plan or a self-hosted Mac runner, so the production macOS app can be built locally on a Mac and uploaded to the same Cloudflare R2 release path that GitLab CI uses for production artifacts.

## One-time setup

- Install Xcode command line tools: `xcode-select --install`
- Install Rust and the Tauri prerequisites used by the app.
- Install Node dependencies through the normal app workflow, or let the script run `npm ci` when `app/node_modules` is missing.
- Install AWS CLI: `brew install awscli`
- Export the same R2 variables used by GitLab CI: `CF_R2_ACCOUNT_ID`, `CF_R2_ACCESS_KEY_ID`, `CF_R2_SECRET_ACCESS_KEY`, `CF_R2_BUCKET_NAME`, and `CF_R2_PUBLIC_URL`.

## Release flow

1. Create or choose the production tag, for example `v0.1.0`.
2. Let the existing GitLab CI pipeline build and publish the Linux/Android artifacts for that tag. Wait for `release:publish` to finish.
3. On a Mac checked out to the same commit, run `scripts/build_prod_macos_release v0.1.0`.
4. Verify R2 contains the GitLab CI artifacts and the macOS artifact under `releases/v0.1.0/`.
5. Verify `releases/latest.json` includes a non-null `downloads.macos-universal` URL.

The script runs `npm run tauri build -- --target universal-apple-darwin` from `app/`, uploads generated `.dmg` and updater archive artifacts from `target/universal-apple-darwin/release/bundle`, and updates both R2 manifests:

- `releases/v0.1.0/latest.json`
- `releases/latest.json`

If GitLab CI has already written the versioned manifest, the script preserves the existing Linux/Android download URLs and only fills `downloads.macos-universal`.

By default, the script fails if `releases/v0.1.0/latest.json` does not already exist. This prevents the local Mac upload from publishing a Mac-only `releases/latest.json` before GitLab has published the rest of the release. To intentionally create a Mac-only manifest, run with `MAC_RELEASE_CREATE_MANIFEST=1`.

## In-app updates

The script stamps the release version into the build. To make the macOS app
update itself, also export the updater key before running it (same values as
the GitLab variables in `.gitlab/RELEASE_SETUP.md`):

```sh
export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/nexora.key)"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=...
export TAURI_UPDATER_PUBKEY="$(cat ~/.tauri/nexora.key.pub)"
```

The signed `.app.tar.gz` is then added to the manifest's `platforms` as
`darwin-aarch64` and `darwin-x86_64`. Without the key the release is still
offered to macOS users, as a `.dmg` download.

## Signing and notarization

If macOS signing or notarization is enabled later, configure the required Apple/Tauri environment variables in the local shell before running the script. Keeping this step local avoids storing Apple signing credentials in GitLab while the project is not using paid or self-hosted macOS runners.
