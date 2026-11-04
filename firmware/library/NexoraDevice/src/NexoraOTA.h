#pragma once
// NexoraOTA — secure over-the-air updates.
//
// Flow (see docs/plan-ota-updates.md §7-8):
//   1. backend publishes a signed manifest to  home/<uid>/devices/<did>/ota/cmd
//   2. verify the manifest's Ed25519 signatures against the embedded public
//      keys (proves the instruction came from us) and check expiry. Several
//      keys can be trusted at once, so the server's key can be rotated with
//      no USB flash (backend/src/ota/signing.rs).
//   3. download the image over CA-pinned HTTPS (proves the server)
//   4. apply to the inactive OTA partition, reboot, and roll back on bad boot
//   5. report progress to  home/<uid>/devices/<did>/ota/status

#include <Arduino.h>

namespace nexora {

class NexoraDevice;

class NexoraOTA {
public:
  explicit NexoraOTA(NexoraDevice& dev);

  // Handle a raw ota/cmd JSON payload.
  void handleCommand(const String& json);

  // Call once early in setup()/after first connect to confirm a freshly-flashed
  // image is healthy and cancel the pending rollback. Safe to call repeatedly.
  void markHealthy();

  // The keys it trusts, as short ids ("1a2b3c4d,5e6f7a8b"): published on
  // ota/keys so the server knows when an old key can be retired.
  String trustedKeyIds() const;

private:
  void report(const char* phase, const String& detail = "");
  void reportProgress(int percent);
  // True when one of `signatures` (base64) verifies `canonical` with one of
  // the trusted keys.
  bool verifyManifest(const String& canonical, const String* signatures, size_t count);

  NexoraDevice& _dev;
};

} // namespace nexora
