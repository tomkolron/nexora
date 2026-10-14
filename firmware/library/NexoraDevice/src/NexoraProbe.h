#pragma once
// NexoraProbe — LAN address resolution on request. A dumb network proxy.
//
// The device resolves an IP to a hardware address, or enumerates a range of the
// subnet, and publishes whatever the ARP cache holds. It keeps no state between
// commands beyond a rate limiter, holds no thresholds, and has no idea what the
// server does with the answers. Every tunable that shapes behaviour lives on the
// server, so tuning never costs an OTA cycle.
//
// MQTT protocol:
//   Command  → home/<uid>/devices/<did>/probe/cmd
//   Reply    ← home/<uid>/devices/<did>/probe/reply
//
// Command:  { "op": "arp",   "req_id": u32, "ip": "192.168.1.42", "timeout_ms": u16 }
//           { "op": "sweep", "req_id": u32, "first": u8, "last": u8 }
// Reply:    { "req_id": u32, "node": "<did>", "entries": [ {"ip": "..", "mac": ".."} ] }
//
// An empty `entries` array is a normal answer meaning "nothing responded". It is
// not an error and the server does not treat it as one.
//
// A sweep answers with SEVERAL reply messages that all carry the same req_id —
// one per chunk. lwIP's ARP table only holds ARP_TABLE_SIZE entries (10 by
// default), so a /24 cannot be staged in the cache and read out in one go; the
// range is walked in chunks and each chunk is drained and published as it
// completes. The server accumulates replies per req_id until the request
// expires, so no end-of-stream marker is needed.
//
// Everything here is non-blocking. Probing waits on the network for hundreds of
// milliseconds at a time, and PubSubClient is single-threaded and driven from
// loop() — sleeping inline would stall the MQTT keepalive and drop the
// connection. Instead the work is a small state machine ticked by loop(), and
// every lwIP call is marshalled onto the TCP/IP thread via tcpip_callback()
// rather than reaching into the ARP table from the Arduino task.

#include <Arduino.h>

// Rate limits. Not distrust of the server — they stop a server-side retry loop
// from ARP-storming the LAN at 3am and sending you debugging the wrong layer.
#define NEXORA_PROBE_ARP_MIN_INTERVAL_MS    5000UL
#define NEXORA_PROBE_SWEEP_MIN_INTERVAL_MS  30000UL

// Addresses requested per sweep chunk. Kept at or below the lwIP ARP table size
// so a chunk's answers cannot evict each other before they are read out.
#define NEXORA_PROBE_SWEEP_CHUNK            8
#define NEXORA_PROBE_SWEEP_CHUNK_WAIT_MS    250UL

// Entries carried by a single reply. Bounds both RAM and the MQTT payload
// against the 1024-byte PubSubClient buffer (see NexoraDevice::begin).
#define NEXORA_PROBE_MAX_ENTRIES            10

namespace nexora {

class NexoraDevice;

/// One resolved address pair, drained from the ARP cache.
struct ProbeEntry {
  uint32_t ip;      // host byte order
  uint8_t  mac[6];
};

class NexoraProbe {
public:
  explicit NexoraProbe(NexoraDevice& dev);

  // Called from NexoraDevice::subscribeAll() after MQTT connects.
  void subscribe();

  // Called from NexoraDevice::loop() — advances the state machine and publishes
  // completed chunks. Cheap and returns immediately when idle.
  void loop();

  // Called from NexoraDevice::onMqttMessage() for probe/cmd messages.
  void onCommand(const String& payload);

private:
  // *Wait = giving the network time to answer. *Drain = the read-out has been
  // handed to the TCP/IP thread and we are waiting for it to land.
  enum class Phase : uint8_t { Idle, ArpWait, ArpDrain, SweepWait, SweepDrain };

  void startArp(uint32_t reqId, uint32_t ip, uint16_t timeoutMs);
  void startSweep(uint32_t reqId, uint8_t first, uint8_t last);
  void fireSweepChunk();
  // Hands the ARP-table read-out to the TCP/IP thread. Returns false if the
  // callback could not be posted, in which case the caller must not wait on it.
  bool postDrain();

  // Publishes the entries currently staged in _out, filtered to _filterIp when
  // non-zero. Always publishes, even with nothing to report.
  void publishReply(uint32_t ip);
  void replyEmpty(uint32_t reqId);

  NexoraDevice& _dev;

  Phase    _phase     = Phase::Idle;
  uint32_t _reqId     = 0;
  uint32_t _deadline  = 0;   // millis() at which the current wait ends
  uint32_t _targetIp  = 0;   // arp only — the address asked about

  // Sweep cursor over the final octet of the local /24. Wider than a uint8_t so
  // that a range ending at .255 terminates instead of wrapping to 0 forever.
  uint32_t _sweepBase = 0;   // local address with the final octet cleared
  uint16_t _sweepNext = 0;
  uint16_t _sweepLast = 0;

  // Rate-limiter marks. Zero means "never run", which must not read as "ran at
  // millis() 0" for the first command after boot, so both start unset.
  uint32_t _lastArpMs   = 0;
  uint32_t _lastSweepMs = 0;
  bool     _arpRan      = false;
  bool     _sweepRan    = false;
};

} // namespace nexora
