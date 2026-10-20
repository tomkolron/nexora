#pragma once
// NexoraPresence — LAN presence scanner.
//
// The backend runs in the cloud and cannot see the home network, so "is Tom's
// phone on the Wi-Fi?" has to be answered by something that lives on it. A
// Nexora device already does. When the backend picks this device as a scanner
// it publishes a retained `presence/cfg` = "<seconds>"; from then on the device
// ARP-sweeps its /24 every <seconds> and reports who answered on
// `presence/scan`:
//
//   {"hosts":[["aa:bb:cc:dd:ee:ff","192.168.1.23"], …]}
//
// ARP rather than ping: phones drop ICMP freely, but a host that wants to stay
// on an IPv4 LAN has to answer ARP, and the access point buffers the request
// for a dozing phone until its next beacon wake-up. Only ARP packets actually
// received during the sweep count (captured off the netif input), never the
// ARP cache, which keeps entries for minutes after a host has gone. Large sweeps are split
// over several messages so each fits the MQTT buffer; every message counts as
// a completed sweep on the backend. An empty `presence/cfg` stops scanning.
//
// Between sweeps it keeps listening: a phone joining the Wi-Fi announces
// itself with ARP, and a host the last sweep didn't see is reported at once
// (same topic), so "arrive" rules fire within seconds instead of up to a
// sweep interval later. `presence/now` asks for a sweep right away.
//
// Not needed in the sketch: NexoraDevice wires it up and it stays idle until
// configured. Cost while idle: one subscription and ~1 KB of RAM.

#include <Arduino.h>

#ifndef NEXORA_PRESENCE_MAX_HOSTS
#define NEXORA_PRESENCE_MAX_HOSTS 96   // distinct hosts kept per sweep
#endif

namespace nexora {

class NexoraDevice;

class NexoraPresence {
public:
  explicit NexoraPresence(NexoraDevice& dev) : _dev(dev) {}

  // Payload of `presence/cfg`: sweep interval in seconds, or empty / "0" to stop.
  void configure(const String& payload);

  // `presence/now`: sweep as soon as possible (rate-limited), e.g. while the
  // app is looking for the phone it runs on.
  void sweepNow();

  // Drive the sweep. Call from NexoraDevice::loop() while MQTT is connected.
  void loop();

  bool enabled() const { return _intervalMs != 0; }

  struct Host { uint8_t mac[6]; uint32_t ip; }; // ip in host byte order

private:
  void startSweep();
  void publish();
  void publishFresh(uint32_t now);

  NexoraDevice& _dev;
  uint32_t _intervalMs = 0;
  uint32_t _lastSweepMs = 0;
  bool     _sweeping = false;
  bool     _listening = false;  // all requests sent, collecting late replies
  uint32_t _batchSentMs = 0;
  uint32_t _lastFreshMs = 0;
  // Sweep range, host byte order. [_next, _last] still to probe.
  uint32_t _next = 0;
  uint32_t _last = 0;
  Host     _hosts[NEXORA_PRESENCE_MAX_HOSTS];
  size_t   _hostCount = 0;
};

} // namespace nexora
