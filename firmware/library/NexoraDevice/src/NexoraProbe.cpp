#include "NexoraProbe.h"
#include "NexoraDevice.h"
#include <ArduinoJson.h>
#include <WiFi.h>

extern "C" {
#include "lwip/opt.h"
#include "lwip/etharp.h"
#include "lwip/netif.h"
#include "lwip/tcpip.h"
#include "lwip/ip4_addr.h"
}

#ifndef ARP_TABLE_SIZE
#define ARP_TABLE_SIZE 10
#endif

// Ceiling on how long we wait for the TCP/IP thread to run a posted read-out.
// It always runs in well under a millisecond; this only exists so a wedged
// stack degrades into an empty reply instead of parking the state machine.
#define NEXORA_PROBE_DRAIN_TIMEOUT_MS 1000UL

namespace nexora {

// ── lwIP marshalling ──────────────────────────────────────────────────────────
//
// lwIP's ARP table is owned by the TCP/IP thread, and the Arduino build does not
// enable core locking, so LOCK_TCPIP_CORE() would compile to nothing and buy no
// protection. Both the request and the read-out are therefore posted onto that
// thread with tcpip_callback(), and communicate through this single static
// block. Only one probe is ever in flight, so one block is enough.

namespace {

struct LwipOp {
  uint32_t      localIp = 0;   // host byte order — identifies our netif
  uint32_t      base    = 0;   // host byte order — first address to request
  uint8_t       count   = 0;   // consecutive addresses from `base`
  volatile bool drained = false;
  volatile uint8_t n    = 0;
  ProbeEntry    entries[NEXORA_PROBE_MAX_ENTRIES];
};

LwipOp s_op;

/// Our station interface, matched by address rather than by assuming the
/// default netif is the one carrying the LAN.
struct netif* findNetif(uint32_t localIp) {
  for (struct netif* n = netif_list; n != nullptr; n = n->next) {
    if (!netif_is_up(n)) continue;
    if (ip4_addr_get_u32(netif_ip4_addr(n)) == lwip_htonl(localIp)) return n;
  }
  return netif_default;
}

/// Flush, then ask. Runs on the TCP/IP thread.
///
/// The flush is the single most important line in this file. lwIP caches ARP
/// entries for about five minutes, so without it the read-out below returns the
/// device's own earlier answer and every probe reports a hit long after the
/// address has gone. That failure mode looks perfect in testing and never
/// resolves in the field — the answers keep arriving, they are just stale.
void lwipRequest(void*) {
  struct netif* nif = findNetif(s_op.localIp);
  if (!nif) return;

  etharp_cleanup_netif(nif);

  for (uint8_t i = 0; i < s_op.count; i++) {
    ip4_addr_t target;
    ip4_addr_set_u32(&target, lwip_htonl(s_op.base + i));
    etharp_request(nif, &target);
  }
}

/// Read out whatever answered. Runs on the TCP/IP thread.
void lwipDrain(void*) {
  struct netif* nif = findNetif(s_op.localIp);
  uint8_t n = 0;

  if (nif) {
    for (size_t i = 0; i < ARP_TABLE_SIZE && n < NEXORA_PROBE_MAX_ENTRIES; i++) {
      ip4_addr_t*     ip  = nullptr;
      struct netif*   en  = nullptr;
      struct eth_addr* eth = nullptr;
      if (!etharp_get_entry(i, &ip, &en, &eth)) continue;
      if (en != nif || !ip || !eth) continue;

      // An all-zero address means the entry never completed. Reporting it would
      // read as a resolved host that simply is not there.
      bool nullMac = true;
      for (int b = 0; b < 6; b++) {
        if (eth->addr[b] != 0) { nullMac = false; break; }
      }
      if (nullMac) continue;

      s_op.entries[n].ip = lwip_ntohl(ip4_addr_get_u32(ip));
      memcpy(s_op.entries[n].mac, eth->addr, 6);
      n++;
    }
  }

  s_op.n       = n;
  s_op.drained = true;
}

String formatMac(const uint8_t mac[6]) {
  char buf[18];
  snprintf(buf, sizeof(buf), "%02x:%02x:%02x:%02x:%02x:%02x",
           mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  return String(buf);
}

String formatIp(uint32_t ip) {
  char buf[16];
  snprintf(buf, sizeof(buf), "%u.%u.%u.%u",
           (unsigned)((ip >> 24) & 0xFF), (unsigned)((ip >> 16) & 0xFF),
           (unsigned)((ip >> 8) & 0xFF),  (unsigned)(ip & 0xFF));
  return String(buf);
}

/// Parses dotted-quad into a host-order address. Returns 0 when malformed —
/// 0.0.0.0 is never a probe target, so it doubles as the failure value.
uint32_t parseIp(const char* s) {
  if (!s) return 0;
  unsigned a, b, c, d;
  if (sscanf(s, "%u.%u.%u.%u", &a, &b, &c, &d) != 4) return 0;
  if (a > 255 || b > 255 || c > 255 || d > 255) return 0;
  return ((uint32_t)a << 24) | ((uint32_t)b << 16) | ((uint32_t)c << 8) | (uint32_t)d;
}

} // namespace

// ── Lifecycle ─────────────────────────────────────────────────────────────────

NexoraProbe::NexoraProbe(NexoraDevice& dev) : _dev(dev) {}

void NexoraProbe::subscribe() {
  _dev.mqtt().subscribe(_dev.topic("probe/cmd").c_str());
}

// ── Command entry ─────────────────────────────────────────────────────────────

void NexoraProbe::onCommand(const String& payload) {
  JsonDocument doc;
  if (deserializeJson(doc, payload) != DeserializationError::Ok) {
    Serial.println("[probe] JSON parse error");
    return;
  }

  const char* op = doc["op"] | "";
  // Without a request id a reply cannot be correlated, and an uncorrelated
  // reply is worse than none — it would be matched to some other request.
  if (!doc["req_id"].is<uint32_t>()) {
    Serial.println("[probe] missing req_id — ignored");
    return;
  }
  uint32_t reqId = doc["req_id"].as<uint32_t>();

  if (_phase != Phase::Idle) {
    Serial.printf("[probe] busy — req %u answered empty\n", (unsigned)reqId);
    replyEmpty(reqId);
    return;
  }

  uint32_t now = millis();

  if (strcmp(op, "arp") == 0) {
    if (_arpRan && (now - _lastArpMs) < NEXORA_PROBE_ARP_MIN_INTERVAL_MS) {
      Serial.printf("[probe] arp rate limited — req %u\n", (unsigned)reqId);
      replyEmpty(reqId);
      return;
    }
    uint32_t ip = parseIp(doc["ip"] | "");
    if (ip == 0) {
      Serial.printf("[probe] bad ip — req %u\n", (unsigned)reqId);
      replyEmpty(reqId);
      return;
    }
    uint16_t timeoutMs = doc["timeout_ms"] | 1500;
    _lastArpMs = now;
    _arpRan    = true;
    startArp(reqId, ip, timeoutMs);
    return;
  }

  if (strcmp(op, "sweep") == 0) {
    if (_sweepRan && (now - _lastSweepMs) < NEXORA_PROBE_SWEEP_MIN_INTERVAL_MS) {
      Serial.printf("[probe] sweep rate limited — req %u\n", (unsigned)reqId);
      replyEmpty(reqId);
      return;
    }
    uint8_t first = doc["first"] | 1;
    uint8_t last  = doc["last"]  | 254;
    if (last < first) {
      Serial.printf("[probe] bad range — req %u\n", (unsigned)reqId);
      replyEmpty(reqId);
      return;
    }
    _lastSweepMs = now;
    _sweepRan    = true;
    startSweep(reqId, first, last);
    return;
  }

  Serial.printf("[probe] unknown op '%s'\n", op);
}

// ── Arp ───────────────────────────────────────────────────────────────────────

void NexoraProbe::startArp(uint32_t reqId, uint32_t ip, uint16_t timeoutMs) {
  _reqId    = reqId;
  _targetIp = ip;

  // IPAddress casts to a little-endian u32 on ESP32, which reverses the octets
  // relative to the dotted form, so build the host-order value explicitly.
  IPAddress local = WiFi.localIP();
  s_op.localIp = ((uint32_t)local[0] << 24) | ((uint32_t)local[1] << 16) |
                 ((uint32_t)local[2] << 8)  | (uint32_t)local[3];
  s_op.base  = ip;
  s_op.count = 1;

  if (tcpip_callback(lwipRequest, nullptr) != ERR_OK) {
    Serial.println("[probe] could not post request");
    replyEmpty(reqId);
    return;
  }

  _phase    = Phase::ArpWait;
  _deadline = millis() + timeoutMs;
}

// ── Sweep ─────────────────────────────────────────────────────────────────────

void NexoraProbe::startSweep(uint32_t reqId, uint8_t first, uint8_t last) {
  IPAddress local = WiFi.localIP();
  uint32_t localIp = ((uint32_t)local[0] << 24) | ((uint32_t)local[1] << 16) |
                     ((uint32_t)local[2] << 8)  | (uint32_t)local[3];
  if (localIp == 0) {
    replyEmpty(reqId);
    return;
  }

  _reqId     = reqId;
  _targetIp  = 0;                    // sweep reports everything it finds
  _sweepBase = localIp & 0xFFFFFF00;
  _sweepNext = first;
  _sweepLast = last;

  s_op.localIp = localIp;
  fireSweepChunk();
}

void NexoraProbe::fireSweepChunk() {
  uint16_t end = _sweepNext + NEXORA_PROBE_SWEEP_CHUNK - 1;
  if (end > _sweepLast) end = _sweepLast;

  s_op.base  = _sweepBase + _sweepNext;
  s_op.count = (uint8_t)(end - _sweepNext + 1);

  if (tcpip_callback(lwipRequest, nullptr) != ERR_OK) {
    Serial.println("[probe] could not post sweep chunk");
    _phase = Phase::Idle;
    return;
  }

  _phase    = Phase::SweepWait;
  _deadline = millis() + NEXORA_PROBE_SWEEP_CHUNK_WAIT_MS;
}

// ── Tick ──────────────────────────────────────────────────────────────────────

bool NexoraProbe::postDrain() {
  s_op.drained = false;
  s_op.n       = 0;
  if (tcpip_callback(lwipDrain, nullptr) != ERR_OK) {
    Serial.println("[probe] could not post read-out");
    return false;
  }
  _deadline = millis() + NEXORA_PROBE_DRAIN_TIMEOUT_MS;
  return true;
}

void NexoraProbe::loop() {
  if (_phase == Phase::Idle) return;

  uint32_t now = millis();
  // Signed comparison so the millis() rollover at ~49 days does not strand a
  // probe for the rest of the device's uptime.
  bool elapsed = (int32_t)(now - _deadline) >= 0;

  switch (_phase) {
    case Phase::ArpWait:
      if (!elapsed) return;
      _phase = postDrain() ? Phase::ArpDrain : Phase::Idle;
      if (_phase == Phase::Idle) replyEmpty(_reqId);
      return;

    case Phase::SweepWait:
      if (!elapsed) return;
      _phase = postDrain() ? Phase::SweepDrain : Phase::Idle;
      return;

    case Phase::ArpDrain:
      if (!s_op.drained) {
        if (elapsed) { replyEmpty(_reqId); _phase = Phase::Idle; }
        return;
      }
      publishReply(_targetIp);
      _phase = Phase::Idle;
      return;

    case Phase::SweepDrain: {
      if (!s_op.drained) {
        if (elapsed) _phase = Phase::Idle;
        return;
      }
      publishReply(0);
      // Advance past the chunk just reported and continue, or finish.
      _sweepNext += NEXORA_PROBE_SWEEP_CHUNK;
      if (_sweepNext > _sweepLast) {
        _phase = Phase::Idle;
      } else {
        fireSweepChunk();
      }
      return;
    }

    case Phase::Idle:
      return;
  }
}

// ── Replies ───────────────────────────────────────────────────────────────────

void NexoraProbe::publishReply(uint32_t filterIp) {
  JsonDocument doc;
  doc["req_id"] = _reqId;
  doc["node"]   = _dev.deviceId();
  JsonArray arr = doc["entries"].to<JsonArray>();

  uint8_t n = s_op.n;
  for (uint8_t i = 0; i < n && i < NEXORA_PROBE_MAX_ENTRIES; i++) {
    if (filterIp != 0 && s_op.entries[i].ip != filterIp) continue;
    JsonObject e = arr.add<JsonObject>();
    e["ip"]  = formatIp(s_op.entries[i].ip);
    e["mac"] = formatMac(s_op.entries[i].mac);
  }

  String out;
  serializeJson(doc, out);
  _dev.mqtt().publish(_dev.topic("probe/reply").c_str(), out.c_str(), false);
}

void NexoraProbe::replyEmpty(uint32_t reqId) {
  JsonDocument doc;
  doc["req_id"] = reqId;
  doc["node"]   = _dev.deviceId();
  doc["entries"].to<JsonArray>();

  String out;
  serializeJson(doc, out);
  _dev.mqtt().publish(_dev.topic("probe/reply").c_str(), out.c_str(), false);
}

} // namespace nexora
