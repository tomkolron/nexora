#pragma once
// Production: the Ed25519 public keys OTA updates are checked against. A
// device accepts an update signed by any of them; the production backend
// signs with their pairs (NEXORA_OTA_SIGNING_KEY in secrets/production.env).
// CI builds the release images with this file (firmware:release). Public,
// so it's tracked: a key rotation changes it in a commit (docs/secrets.md).
#include <stdint.h>
#include <stddef.h>

static const uint8_t NEXORA_OTA_PUBLIC_KEYS[][32] = {
  { 0x26, 0x1a, 0x01, 0xa2, 0xaf, 0x30, 0x73, 0x2d, 0x59, 0x27, 0xef, 0x11, 0x05, 0xa7, 0xb5, 0x23, 0xa0, 0x7e, 0x23, 0x2f, 0x27, 0x88, 0xa5, 0x39, 0x8b, 0x3c, 0x95, 0xa8, 0xe3, 0x58, 0x1c, 0xf4 },  // 261a01a2
};
#define NEXORA_OTA_PUBLIC_KEY_COUNT (sizeof(NEXORA_OTA_PUBLIC_KEYS) / 32)
// The first key, for code that takes one (DeviceOptions::otaPubKey).
#define NEXORA_OTA_PUBLIC_KEY (NEXORA_OTA_PUBLIC_KEYS[0])
