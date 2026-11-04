// Compiled only into images built with NEXORA_WITH_PRESENCE (see NexoraFeatures.h).
#include "NexoraFeatures.h"
#if NEXORA_WITH_PRESENCE

#include "NexoraPresence.h"
#include "NexoraDevice.h"
#include <WiFi.h>
#include <algorithm>

#include "lwip/etharp.h"
#include "lwip/netif.h"
#include "lwip/tcpip.h"
#include "lwip/priv/tcpip_priv.h"

namespace nexora {

// Requests sent per loop() pass, and the pause between passes. etharp_request
// only transmits (it creates no ARP-table entry), so this just paces the burst.
static constexpr uint32_t BATCH = 16;
static constexpr uint32_t BATCH_GAP_MS = 200;
// How long to keep listening after the last request. A phone in Wi-Fi power
// save only hears the broadcast at its next DTIM wake-up, typically 100–300 ms
// but up to a second or more.
static constexpr uint32_t REPLY_WAIT_MS = 1500;
// Hosts per MQTT message: ~37 bytes each keeps a chunk well inside the default
// 1 KB PubSubClient buffer, topic included.
static constexpr size_t HOSTS_PER_MESSAGE = 16;
static constexpr uint32_t MIN_INTERVAL_S = 15;
// A "sweep now" request (presence/now) is honoured at most this often.
static constexpr uint32_t MIN_NOW_GAP_MS = 5000;
// Between sweeps, a host we haven't seen yet (a phone that just joined the
// Wi-Fi announces itself with ARP) is reported straight away, at most this
// often, so arrive rules don't wait for the next sweep.
static constexpr uint32_t FRESH_GAP_MS = 1000;
static constexpr size_t MAX_FRESH = 8;

// ── Reply capture ─────────────────────────────────────────────────────────────
// Presence must come from packets seen *during this sweep*. lwIP's ARP cache
// can't tell us that: a STABLE entry lives up to ARP_MAXAGE (5 min) after the
// host's last reply, so reading the cache back would keep a departed phone
// "present" for minutes. Instead we wrap the station netif's input function
// and note the sender of every ARP packet (reply, or the phone's own request)
// while a sweep is running, then hand the frame on untouched.

struct Capture {
  volatile bool active = false;   // a sweep is collecting into hosts[]
  volatile bool passive = false;  // between sweeps: watch for new hosts
  uint32_t net = 0, mask = 0, self = 0;   // host byte order
  NexoraPresence::Host hosts[NEXORA_PRESENCE_MAX_HOSTS];
  size_t count = 0;
  // Between sweeps: who the last sweep (or a fresh report) already covered,
  // and newcomers waiting to be reported.
  uint8_t known[NEXORA_PRESENCE_MAX_HOSTS][6];
  size_t knownCount = 0;
  NexoraPresence::Host fresh[MAX_FRESH];
  size_t freshCount = 0;
};
static Capture s_cap;
static portMUX_TYPE s_capMux = portMUX_INITIALIZER_UNLOCKED;
static netif_input_fn s_origInput = nullptr;

static void captureSender(const uint8_t* mac, uint32_t ip) {
  if (ip == 0 || ip == s_cap.self || (ip & s_cap.mask) != s_cap.net) return;
  portENTER_CRITICAL(&s_capMux);
  if (!s_cap.active) {
    bool seen = false;
    for (size_t k = 0; k < s_cap.knownCount && !seen; k++) seen = memcmp(s_cap.known[k], mac, 6) == 0;
    for (size_t k = 0; k < s_cap.freshCount && !seen; k++) seen = memcmp(s_cap.fresh[k].mac, mac, 6) == 0;
    if (!seen && s_cap.freshCount < MAX_FRESH) {
      memcpy(s_cap.fresh[s_cap.freshCount].mac, mac, 6);
      s_cap.fresh[s_cap.freshCount].ip = ip;
      s_cap.freshCount++;
    }
    portEXIT_CRITICAL(&s_capMux);
    return;
  }
  size_t i = 0;
  while (i < s_cap.count && memcmp(s_cap.hosts[i].mac, mac, 6) != 0) i++;
  if (i < s_cap.count) {
    s_cap.hosts[i].ip = ip;
  } else if (s_cap.count < NEXORA_PRESENCE_MAX_HOSTS) {
    memcpy(s_cap.hosts[i].mac, mac, 6);
    s_cap.hosts[i].ip = ip;
    s_cap.count++;
  }
  portEXIT_CRITICAL(&s_capMux);
}

// Runs in the Wi-Fi driver's receive path for every inbound frame.
static err_t captureInput(struct pbuf* p, struct netif* inp) {
  if ((s_cap.active || s_cap.passive) && p && p->len >= 42) {
    const uint8_t* f = static_cast<const uint8_t*>(p->payload);
    // Ethertype 0x0806 (ARP), opcode 1 (request) or 2 (reply).
    if (f[12] == 0x08 && f[13] == 0x06 && f[20] == 0x00 && (f[21] == 1 || f[21] == 2)) {
      uint32_t spa = ((uint32_t)f[28] << 24) | ((uint32_t)f[29] << 16) | ((uint32_t)f[30] << 8) | f[31];
      captureSender(f + 22, spa);
    }
  }
  return s_origInput ? s_origInput(p, inp) : ERR_IF;
}

// ── lwIP calls (must run on the tcpip thread) ─────────────────────────────────

struct ArpCall {
  struct tcpip_api_call_data call; // must be first
  uint32_t self;                   // our IPv4, network byte order
  uint32_t from, to;               // host byte order, inclusive
};

static struct netif* staNetif(uint32_t self) {
  struct netif* n;
  NETIF_FOREACH(n) {
    if (netif_is_up(n) && ip4_addr_get_u32(netif_ip4_addr(n)) == self) return n;
  }
  return nullptr;
}

// Ensure the capture hook is on the station netif (re-done each sweep in case
// a reconnect replaced the netif), then send ARP requests for [from, to].
static err_t arpOnTcpip(struct tcpip_api_call_data* data) {
  ArpCall* c = reinterpret_cast<ArpCall*>(data);
  struct netif* n = staNetif(c->self);
  if (!n) return ERR_IF;
  if (n->input != captureInput) {
    s_origInput = n->input;
    n->input = captureInput;
  }
  for (uint32_t h = c->from; h <= c->to; h++) {
    ip4_addr_t ip;
    ip4_addr_set_u32(&ip, lwip_htonl(h));
    etharp_request(n, &ip);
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
  _listening = false;
  s_cap.active = false;
  s_cap.passive = false;
  // Sweep soon after being switched on rather than a whole interval later.
  _lastSweepMs = millis() - _intervalMs + 3000;
  if (next) Serial.printf("[presence] scanning every %u s\n", (unsigned)(next / 1000));
  else      Serial.println("[presence] off");
}

void NexoraPresence::sweepNow() {
  if (!_intervalMs || _sweeping) return;
  uint32_t now = millis();
  if (now - _lastSweepMs < MIN_NOW_GAP_MS) return;
  _lastSweepMs = now - _intervalMs; // due on the next loop()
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
  _next = net + 1;
  _last = bcast - 1;
  _hostCount = 0;
  _sweeping = true;
  _listening = false;
  portENTER_CRITICAL(&s_capMux);
  s_cap.net = net;
  s_cap.mask = m;
  s_cap.self = self;
  s_cap.count = 0;
  portEXIT_CRITICAL(&s_capMux);
  s_cap.active = true;
}

void NexoraPresence::loop() {
  if (!_intervalMs) return;
  uint32_t now = millis();

  if (!_sweeping) {
    publishFresh(now);
    if (now - _lastSweepMs < _intervalMs) return;
    _lastSweepMs = now;
    startSweep();
    if (!_sweeping) return;
    _batchSentMs = now - BATCH_GAP_MS;
  }

  if (!_listening) {
    if (now - _batchSentMs < BATCH_GAP_MS) return;
    ArpCall call{};
    call.self = (uint32_t)WiFi.localIP(); // network byte order, as lwIP stores it
    call.from = _next;
    call.to = std::min(_next + BATCH - 1, _last);
    if (tcpip_api_call(arpOnTcpip, &call.call) != ERR_OK) {
      s_cap.active = false;
      _sweeping = false;
      return;
    }
    _batchSentMs = now;
    if (call.to >= _last) _listening = true; // all sent; wait for stragglers
    else _next = call.to + 1;
    return;
  }

  if (now - _batchSentMs < REPLY_WAIT_MS) return;

  portENTER_CRITICAL(&s_capMux);
  s_cap.active = false;
  _hostCount = s_cap.count;
  memcpy(_hosts, s_cap.hosts, sizeof(Host) * _hostCount);
  // From now until the next sweep, anyone not in this one is news.
  for (size_t k = 0; k < _hostCount; k++) memcpy(s_cap.known[k], _hosts[k].mac, 6);
  s_cap.knownCount = _hostCount;
  s_cap.freshCount = 0;
  s_cap.passive = true;
  portEXIT_CRITICAL(&s_capMux);
  _sweeping = false;
  _listening = false;
  publish();
}

// Report hosts that showed up since the last sweep. Same topic and format as a
// sweep: the backend only ever adds sightings from a report, so a partial one
// can't make anybody "leave".
void NexoraPresence::publishFresh(uint32_t now) {
  if (!s_cap.passive || s_cap.freshCount == 0 || now - _lastFreshMs < FRESH_GAP_MS) return;
  Host batch[MAX_FRESH];
  size_t n;
  portENTER_CRITICAL(&s_capMux);
  n = s_cap.freshCount;
  memcpy(batch, s_cap.fresh, sizeof(Host) * n);
  for (size_t k = 0; k < n && s_cap.knownCount < NEXORA_PRESENCE_MAX_HOSTS; k++)
    memcpy(s_cap.known[s_cap.knownCount++], batch[k].mac, 6);
  s_cap.freshCount = 0;
  portEXIT_CRITICAL(&s_capMux);
  _lastFreshMs = now;
  String msg = "{\"hosts\":[";
  for (size_t k = 0; k < n; k++) {
    const Host& h = batch[k];
    char entry[48];
    snprintf(entry, sizeof(entry), "%s[\"%02x:%02x:%02x:%02x:%02x:%02x\",\"%u.%u.%u.%u\"]",
             k ? "," : "", h.mac[0], h.mac[1], h.mac[2], h.mac[3], h.mac[4], h.mac[5],
             (unsigned)(h.ip >> 24), (unsigned)((h.ip >> 16) & 0xFF),
             (unsigned)((h.ip >> 8) & 0xFF), (unsigned)(h.ip & 0xFF));
    msg += entry;
  }
  msg += "]}";
  _dev.mqtt().publish(_dev.topic("presence/scan").c_str(), msg.c_str(), false);
  Serial.printf("[presence] %u new host(s) between sweeps\n", (unsigned)n);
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

#endif  // NEXORA_WITH_PRESENCE
