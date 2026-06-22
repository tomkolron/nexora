#pragma once
// NexoraLan — local-first UDP control + mDNS discovery.
//
// Enables direct device control over the local network without a cloud
// round-trip. Devices are discoverable via mDNS (_nexora._udp) and respond
// to UDP datagrams on port 51999 using the nexora-lan/1 protocol.
//
// Usage in the sketch (before dev.begin()):
//   dev.enableLan();
//
// Protocol: JSON-over-UDP, HMAC-SHA256 authenticated.
// See docs/LOCAL-FIRST-DESIGN.md for the full specification.

#include <Arduino.h>
#include <WiFiUdp.h>

#define NEXORA_LAN_PORT       51999
#define NEXORA_LAN_MAX_DGRAM  508    // safe UDP payload without fragmentation
#define NEXORA_LAN_DEDUP_SIZE 16     // message ID dedup ring buffer size
#define NEXORA_LAN_TS_WINDOW  30     // seconds of clock skew tolerance
#define NEXORA_LAN_MAX_PEERS  4      // max local clients to track for STATE broadcast

namespace nexora {

class NexoraDevice;

class NexoraLan {
public:
  explicit NexoraLan(NexoraDevice& dev);

  // Called from NexoraDevice::onWifiConnected() — starts mDNS + UDP listener.
  void begin(const String& deviceId, const String& userId,
             const String& mqttSecret, const char* fwVersion,
             const char* caps);

  // Called from NexoraDevice::loop() — processes incoming datagrams.
  void loop();

  // Called after a local or MQTT command actuates something — sends STATE
  // to all recently-seen local clients.
  void broadcastState(const String& key, const String& value);

private:
  void deriveKey(const String& mqttSecret, const String& deviceId);
  bool verifyMac(const char* json, size_t len);
  String computeMac(const char* json, size_t len);
  String computeMacFields(int v, const char* t, const char* did,
                          const char* uid, const char* id,
                          long ts, const String& bodyJson);

  void handleDatagram(const char* data, size_t len, IPAddress remoteIp, uint16_t remotePort);
  void handleDiscover(IPAddress remoteIp, uint16_t remotePort);
  void handleCmd(const char* data, size_t len, IPAddress remoteIp, uint16_t remotePort);
  void handlePing(const char* data, size_t len, IPAddress remoteIp, uint16_t remotePort);

  void sendJson(const String& json, IPAddress ip, uint16_t port);
  void trackPeer(IPAddress ip, uint16_t port);
  bool isDuplicate(const String& msgId);
  bool isTimestampValid(long ts);

  NexoraDevice& _dev;
  WiFiUDP       _udp;
  bool          _started = false;

  // Per-device HMAC key derived via HKDF
  uint8_t       _key[32];

  // Device identity (cached from begin())
  String        _deviceId;
  String        _userId;
  String        _fwVersion;
  String        _caps;

  // Message ID dedup ring buffer
  String        _seenIds[NEXORA_LAN_DEDUP_SIZE];
  uint8_t       _seenIdx = 0;

  // Recently-seen local peers (for STATE broadcast)
  struct Peer {
    IPAddress ip;
    uint16_t  port = 0;
    uint32_t  lastMs = 0;
  };
  Peer _peers[NEXORA_LAN_MAX_PEERS];
};

} // namespace nexora
