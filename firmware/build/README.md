# Firmware build service (Phase 1 — not yet implemented)

This directory will hold the **server-side build service** that turns a device's
stored config (or custom source) into a signed `.bin` for OTA. See
[`../../docs/plan-ota-updates.md`](../../docs/plan-ota-updates.md) §5.

Planned contents:

- `Dockerfile` — image with `arduino-cli`/PlatformIO + the ESP32 core and all
  library versions **pre-installed and pinned** (matching `../platformio.ini`),
  plus a warm build cache so compiles stay in the ~10–60 s range.
- `build.sh` — render `../sketch/nexora_device.ino.tmpl` from a config JSON →
  compile against `../library` with `../boards/partitions_ota.csv` → emit the
  `.bin`, compute `sha256`, **sign the manifest** with the Ed25519 private key,
  and write the artifact to the shared firmware volume.
- Worker loop — claim `firmware_builds` rows (`queued → building → success/failed`)
  from the backend DB, run `build.sh`, record `version`/`sha256`/`signature`/
  `artifact_path`/log.

Until this exists, build the baseline locally from `firmware/`:

```sh
cd firmware && pio run
```

## Signing keys

The Ed25519 **private** key lives only here (build service secret); the matching
**public** key is embedded in firmware at `../certs/ota_public_key.h`. Rotating
either requires shipping the new key via OTA before the old one is retired.
