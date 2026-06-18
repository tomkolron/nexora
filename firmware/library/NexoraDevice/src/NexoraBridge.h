#pragma once
// NexoraBridge — HTTP-over-MQTT proxy for local LAN device integrations.
//
// Enables the VPS integration runner to reach LAN-only devices (Shelly, etc.)
// through an ESP32 that is already on the home network.
//
// Usage in the sketch (before dev.begin()):
//   dev.enableBridge();
//
// MQTT protocol:
//   Request  → home/<uid>/devices/<did>/bridge/req
//   Response ← home/<uid>/devices/<did>/bridge/res
//
// Both payloads are JSON. Request: { id, method, url, headers, body, timeout }.
// Response: { id, status, body } or { id, error }.

#include <Arduino.h>

#define NEXORA_BRIDGE_MAX_BODY 6144  // max response body forwarded over MQTT

namespace nexora {

class NexoraDevice;

class NexoraBridge {
public:
  explicit NexoraBridge(NexoraDevice& dev);

  // Called from NexoraDevice::subscribeAll() after MQTT connects.
  void subscribe();

  // Called from NexoraDevice::loop() — executes any queued HTTP request.
  void loop();

  // Called from NexoraDevice::onMqttMessage() for bridge/req messages.
  void onRequest(const String& payload);

private:
  void executeRequest();

  NexoraDevice& _dev;

  bool   _pending      = false;
  String _pendingId;
  String _pendingMethod;
  String _pendingUrl;
  String _pendingBody;
  String _headerKeys[8];
  String _headerVals[8];
  int    _headerCount  = 0;
};

} // namespace nexora
