#pragma once
// NexoraOTA — secure over-the-air updates.
//
// Flow (see docs/plan-ota-updates.md §7-8):
//   1. backend publishes a signed manifest to  home/<uid>/devices/<did>/ota/cmd
//   2. verify the manifest's Ed25519 signature with the embedded public key
//      (proves the instruction came from us) and check expiry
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

private:
  void report(const char* phase, const String& detail = "");
  void reportProgress(int percent);
  bool verifyManifest(const String& canonical, const String& signatureB64);

  NexoraDevice& _dev;
};

} // namespace nexora
