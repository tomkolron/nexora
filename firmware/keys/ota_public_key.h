#pragma once
// Embedded Ed25519 public key used to verify the OTA manifest signature
// (see docs/plan-ota-updates.md §7.3). The matching PRIVATE key lives ONLY in
// the build service and signs each firmware manifest.
//
// PLACEHOLDER — 32 zero bytes. Replace with the real public key before
// production. While zeroed, NexoraOTA logs a warning and skips signature
// verification (dev only); TLS still guards the download path.
//
// Generate a keypair (example, libsodium):
//     // pk[32], sk[64]
//     crypto_sign_keypair(pk, sk);
// then paste the 32 public-key bytes below and keep sk in the build service.

#include <stdint.h>

static const uint8_t NEXORA_OTA_PUBLIC_KEY[32] = {
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
};
