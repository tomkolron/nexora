#include "NexoraPresence.h"
#include "NexoraDevice.h"
#include <WiFi.h>
#include <algorithm>

#include "lwip/etharp.h"
#include "lwip/netif.h"
#include "lwip/tcpip.h"
#include "lwip/priv/tcpip_priv.h"

namespace nexora {

// lwIP's ARP table is small (CONFIG_LWIP_ARP_TABLE_SIZE, 10 on the Arduino
// core) and a pending request occupies a slot, so probe a few addresses at a
// time and read the answers back before moving on.
static constexpr uint32_t BATCH = 6;
// How long to wait for replies. A phone in Wi-Fi power save only hears the
// broadcast at its next DTIM wake-up, typically 100–300 ms, sometimes more.
static constexpr uint32_t REPLY_WAIT_MS = 700;
// Hosts per MQTT message: ~37 bytes each keeps a chunk well inside the default
// 1 KB PubSubClient buffer, topic included.
static constexpr size_t HOSTS_PER_MESSAGE = 16;
static constexpr uint32_t MIN_INTERVAL_S = 15;

// ── lwIP calls (must run on the tcpip thread) ─────────────────────────────────

struct ArpCall {
  struct tcpip_api_call_data call; // must be first
  uint32_t self;                   // our IPv4, network byte order
  uint32_t from, to;               // host byte order, inclusive
  bool     query;                  // false = send requests, true = read replies
  // Results (query only).
  uint8_t  found;
  uint8_t  macs[BATCH][6];
  uint32_t ips[BATCH];
};

static struct netif* staNetif(uint32_t self) {
  struct netif* n;
  NETIF_FOREACH(n) {
    if (netif_is_up(n) && ip4_addr_get_u32(netif_ip4_addr(n)) == self) return n;
  }
  return nullptr;
}

static err_t arpOnTcpip(struct tcpip_api_call_data* data) {
  ArpCall* c = reinterpret_cast<ArpCall*>(data);
  struct netif* n = staNetif(c->self);
  if (!n) return ERR_IF;
  c->found = 0;
  for (uint32_t h = c->from; h <= c->to; h++) {
    ip4_addr_t ip;
    ip4_addr_set_u32(&ip, lwip_htonl(h));
    if (!c->query) {
      etharp_request(n, &ip);
      continue;
    }
    struct eth_addr* eth = nullptr;
    const ip4_addr_t* got = nullptr;
    if (etharp_find_addr(n, &ip, &eth, &got) >= 0 && eth && c->found < BATCH) {
      memcpy(c->macs[c->found], eth->addr, 6);
      c->ips[c->found] = h;
      c->found++;
    }
  }
  return ERR_OK;
}

// ── Sweep ─────────────────────────────────────────────────────────────────────

void NexoraPresence::configure(const String& payload) {
  long s = payload.toInt();
  uint32_t next = s > 0 ? (uint32_t)std::max<long>(s, MIN_INTERVAL_S) * 1000UL : 0;
  if (next == _intervalMs) return;
  _intervalMs = next;
  _sweeping = false;
  // Sweep soon after being switched on rather than a whole interval later.
  _lastSweepMs = millis() - _intervalMs + 3000;
  if (next) Serial.printf("[presence] scanning every %u s\n", (unsigned)(next / 1000));
  else      Serial.println("[presence] off");
}

void NexoraPresence::startSweep() {
  IPAddress ip = WiFi.localIP();
  IPAddress mask = WiFi.subnetMask();
  uint32_t self = ((uint32_t)ip[0] << 24) | ((uint32_t)ip[1] << 16) | ((uint32_t)ip[2] << 8) | ip[3];
  uint32_t m = ((uint32_t)mask[0] << 24) | ((uint32_t)mask[1] << 16) | ((uint32_t)mask[2] << 8) | mask[3];
  // Wider than a /24 (a /16 is 65k addresses) would take hours: sweep the
  // /24 we're in, which is where a home router hands out leases anyway.
  if (m < 0xFFFFFF00UL) m = 0xFFFFFF00UL;
  uint32_t net = self & m;
  uint32_t bcast = net | ~m;
  if (bcast - net < 2) return; // /31, /32: nothing to scan
  _self = self;
  _next = net + 1;
  _last = bcast - 1;
  _hostCount = 0;
  _batchSent = false;
  _sweeping = true;
}

void NexoraPresence::loop() {
  if (!_intervalMs) return;
  uint32_t now = millis();

  if (!_sweeping) {
    if (now - _lastSweepMs < _intervalMs) return;
    _lastSweepMs = now;
    startSweep();
    if (!_sweeping) return;
  }

  ArpCall call{};
  call.self = (uint32_t)WiFi.localIP(); // network byte order, as lwIP stores it

  if (!_batchSent) {
    _batchFrom = _next;
    _batchTo = std::min(_next + BATCH - 1, _last);
    call.from = _batchFrom;
    call.to = _batchTo;
    call.query = false;
    if (tcpip_api_call(arpOnTcpip, &call.call) != ERR_OK) { _sweeping = false; return; }
    _batchSent = true;
    _batchSentMs = now;
    return;
  }

  if (now - _batchSentMs < REPLY_WAIT_MS) return;

  call.from = _batchFrom;
  call.to = _batchTo;
  call.query = true;
  if (tcpip_api_call(arpOnTcpip, &call.call) != ERR_OK) { _sweeping = false; return; }
  for (uint8_t i = 0; i < call.found && _hostCount < NEXORA_PRESENCE_MAX_HOSTS; i++) {
    if (call.ips[i] == _self) continue;
    memcpy(_hosts[_hostCount].mac, call.macs[i], 6);
    _hosts[_hostCount].ip = call.ips[i];
    _hostCount++;
  }

  _batchSent = false;
  if (_batchTo >= _last) {
    _sweeping = false;
    publish();
  } else {
    _next = _batchTo + 1;
  }
}

void NexoraPresence::publish() {
  String t = _dev.topic("presence/scan");
  size_t i = 0;
  do {
    String msg = "{\"hosts\":[";
    for (size_t n = 0; n < HOSTS_PER_MESSAGE && i < _hostCount; n++, i++) {
      const Host& h = _hosts[i];
      char entry[48];
      snprintf(entry, sizeof(entry), "%s[\"%02x:%02x:%02x:%02x:%02x:%02x\",\"%u.%u.%u.%u\"]",
               n ? "," : "", h.mac[0], h.mac[1], h.mac[2], h.mac[3], h.mac[4], h.mac[5],
               (unsigned)(h.ip >> 24), (unsigned)((h.ip >> 16) & 0xFF),
               (unsigned)((h.ip >> 8) & 0xFF), (unsigned)(h.ip & 0xFF));
      msg += entry;
    }
    msg += "]}";
    _dev.mqtt().publish(t.c_str(), msg.c_str(), false);
  } while (i < _hostCount);
  Serial.printf("[presence] sweep done: %u hosts\n", (unsigned)_hostCount);
}

} // namespace nexora
