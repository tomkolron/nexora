// Compiled only into images built with NEXORA_WITH_LAN (see NexoraFeatures.h).
#include "NexoraFeatures.h"
#if NEXORA_WITH_LAN

#include "NexoraLan.h"
#include "NexoraDevice.h"
#include <ArduinoJson.h>
#include <ESPmDNS.h>
#include <WiFi.h>
#include <time.h>

// mbedtls (built into ESP-IDF) for HMAC-SHA256
#include <mbedtls/md.h>
#include <mbedtls/base64.h>

namespace nexora {

// ── HKDF-SHA256 (manual — mbedtls_hkdf not available in all ESP-IDF builds) ─

static void hmac_sha256(const uint8_t* key, size_t keyLen,
                        const uint8_t* data, size_t dataLen,
                        uint8_t out[32]) {
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  const mbedtls_md_info_t* md = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  mbedtls_md_setup(&ctx, md, 1);
  mbedtls_md_hmac_starts(&ctx, key, keyLen);
  mbedtls_md_hmac_update(&ctx, data, dataLen);
  mbedtls_md_hmac_finish(&ctx, out);
  mbedtls_md_free(&ctx);
}

static void hkdf_sha256(const uint8_t* ikm, size_t ikmLen,
                        const uint8_t* info, size_t infoLen,
                        uint8_t* okm, size_t okmLen) {
  // Extract: PRK = HMAC-SHA256(salt, IKM). Salt = 32 zero bytes.
  uint8_t salt[32] = {0};
  uint8_t prk[32];
  hmac_sha256(salt, 32, ikm, ikmLen, prk);

  // Expand: T(1) = HMAC-SHA256(PRK, info || 0x01)
  // For 32-byte output we only need one iteration.
  uint8_t expandInput[256]; // info + 1 byte counter
  size_t expandLen = 0;
  if (infoLen > 0 && infoLen < sizeof(expandInput) - 1) {
    memcpy(expandInput, info, infoLen);
    expandLen = infoLen;
  }
  expandInput[expandLen++] = 0x01;
  hmac_sha256(prk, 32, expandInput, expandLen, okm);
  (void)okmLen; // always 32 for our use
}

NexoraLan::NexoraLan(NexoraDevice& dev) : _dev(dev) {}

// ── Key derivation ───────────────────────────────────────────────────────────

void NexoraLan::deriveKey(const String& mqttSecret, const String& deviceId) {
  // HKDF-SHA256: ikm = mqttSecret, salt = zeros, info = deviceId
  hkdf_sha256(
    (const uint8_t*)mqttSecret.c_str(), mqttSecret.length(),
    (const uint8_t*)deviceId.c_str(), deviceId.length(),
    _key, 32);
  Serial.println("[lan] per-device key derived");
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

void NexoraLan::begin(const String& deviceId, const String& userId,
                      const String& mqttSecret, const char* fwVersion,
                      const char* caps) {
  _deviceId  = deviceId;
  _userId    = userId;
  _fwVersion = fwVersion ? fwVersion : "0.0.0";
  _caps      = caps ? caps : "";

  deriveKey(mqttSecret, deviceId);

  // Start mDNS — advertise _nexora._udp with TXT records
  String hostname = "nexora-" + deviceId.substring(0, 8);
  if (MDNS.begin(hostname.c_str())) {
    MDNS.addService("nexora", "udp", NEXORA_LAN_PORT);
    MDNS.addServiceTxt("nexora", "udp", "did", deviceId.c_str());
    MDNS.addServiceTxt("nexora", "udp", "uid", userId.c_str());
    MDNS.addServiceTxt("nexora", "udp", "fw", _fwVersion.c_str());
    MDNS.addServiceTxt("nexora", "udp", "proto", "1");
    MDNS.addServiceTxt("nexora", "udp", "caps", _caps.c_str());
    Serial.printf("[lan] mDNS: %s.local  _nexora._udp:%d\n", hostname.c_str(), NEXORA_LAN_PORT);
  } else {
    Serial.println("[lan] mDNS start failed");
  }

  // Start UDP listener
  if (_udp.begin(NEXORA_LAN_PORT)) {
    Serial.printf("[lan] UDP listening on port %d\n", NEXORA_LAN_PORT);
    _started = true;
  } else {
    Serial.printf("[lan] UDP bind failed on port %d\n", NEXORA_LAN_PORT);
  }
}

void NexoraLan::loop() {
  if (!_started) return;

  int packetSize = _udp.parsePacket();
  if (packetSize <= 0) return;
  if (packetSize > NEXORA_LAN_MAX_DGRAM) {
    // Discard oversized datagrams
    while (_udp.available()) _udp.read();
    return;
  }

  char buf[NEXORA_LAN_MAX_DGRAM + 1];
  int len = _udp.read(buf, sizeof(buf) - 1);
  if (len <= 0) return;
  buf[len] = '\0';

  handleDatagram(buf, len, _udp.remoteIP(), _udp.remotePort());
}

// ── Datagram dispatch ────────────────────────────────────────────────────────

void NexoraLan::handleDatagram(const char* data, size_t len, IPAddress remoteIp, uint16_t remotePort) {
  // Quick JSON parse to get message type
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, data, len);
  if (err) {
    Serial.printf("[lan] JSON parse error: %s\n", err.c_str());
    return;
  }

  const char* msgType = doc["t"] | "";
  int version = doc["v"] | 0;
  if (version != 1) return; // unknown protocol version

  if (strcmp(msgType, "DISCOVER") == 0) {
    // DISCOVER is unauthenticated — only check uid matches
    const char* uid = doc["uid"] | "";
    if (_userId == uid) {
      handleDiscover(remoteIp, remotePort);
    }
    return;
  }

  if (strcmp(msgType, "CMD") == 0) {
    handleCmd(data, len, remoteIp, remotePort);
    return;
  }

  if (strcmp(msgType, "PING") == 0) {
    handlePing(data, len, remoteIp, remotePort);
    return;
  }
}

// ── DISCOVER -> ANNOUNCE ─────────────────────────────────────────────────────

void NexoraLan::handleDiscover(IPAddress remoteIp, uint16_t remotePort) {
  Serial.printf("[lan] DISCOVER from %s:%d\n", remoteIp.toString().c_str(), remotePort);

  JsonDocument resp;
  resp["v"] = 1;
  resp["t"] = "ANNOUNCE";
  resp["did"] = _deviceId;
  JsonObject body = resp["body"].to<JsonObject>();
  body["ip"]    = WiFi.localIP().toString();
  body["port"]  = NEXORA_LAN_PORT;
  body["fw"]    = _fwVersion;
  body["proto"] = 1;
  body["caps"]  = _caps;
  body["name"]  = _deviceId.substring(0, 8); // TODO: use a friendly name if available

  String json;
  serializeJson(resp, json);
  sendJson(json, remoteIp, remotePort);
}

// ── CMD -> ACK + STATE ───────────────────────────────────────────────────────

void NexoraLan::handleCmd(const char* data, size_t len, IPAddress remoteIp, uint16_t remotePort) {
  // Verify HMAC
  if (!verifyMac(data, len)) {
    Serial.printf("[lan] CMD rejected: invalid MAC from %s\n", remoteIp.toString().c_str());
    return;
  }

  JsonDocument doc;
  deserializeJson(doc, data, len);

  // Replay protection: timestamp check
  long ts = doc["ts"] | 0;
  if (!isTimestampValid(ts)) {
    Serial.printf("[lan] CMD rejected: timestamp out of range from %s\n", remoteIp.toString().c_str());
    return;
  }

  // Replay protection: message ID dedup
  String msgId = doc["id"] | "";
  if (isDuplicate(msgId)) {
    Serial.printf("[lan] CMD rejected: duplicate id %s\n", msgId.c_str());
    return;
  }

  // Track this peer for STATE broadcasts
  trackPeer(remoteIp, remotePort);

  // Extract command
  const char* key     = doc["body"]["key"] | "";
  const char* payload = doc["body"]["payload"] | "";

  Serial.printf("[lan] CMD from %s: key=%s payload=%s\n", remoteIp.toString().c_str(), key, payload);

  // Dispatch to the same handler as MQTT commands
  String suffix(key);
  String msg(payload);
  _dev.handleCommand(suffix, msg);

  // Send ACK
  {
    JsonDocument ack;
    ack["v"] = 1;
    ack["t"] = "ACK";
    ack["did"] = _deviceId;
    ack["uid"] = _userId;
    ack["id"]  = msgId;
    ack["ts"]  = (long)time(nullptr);
    JsonObject body = ack["body"].to<JsonObject>();
    body["id"] = msgId;
    body["ok"] = true;

    String ackJson;
    serializeJson(ack, ackJson);
    // Add MAC
    String mac = computeMac(ackJson.c_str(), ackJson.length());
    // Re-serialize with MAC
    ack["mac"] = mac;
    String ackSigned;
    serializeJson(ack, ackSigned);
    sendJson(ackSigned, remoteIp, remotePort);
  }
}

// ── PING -> PONG ─────────────────────────────────────────────────────────────

void NexoraLan::handlePing(const char* data, size_t len, IPAddress remoteIp, uint16_t remotePort) {
  if (!verifyMac(data, len)) {
    Serial.printf("[lan] PING rejected: invalid MAC from %s\n", remoteIp.toString().c_str());
    return;
  }

  JsonDocument doc;
  deserializeJson(doc, data, len);

  String msgId = doc["id"] | "";
  trackPeer(remoteIp, remotePort);

  Serial.printf("[lan] PING from %s\n", remoteIp.toString().c_str());

  JsonDocument pong;
  pong["v"]   = 1;
  pong["t"]   = "PONG";
  pong["did"] = _deviceId;
  pong["uid"] = _userId;
  pong["id"]  = msgId;
  pong["ts"]  = (long)time(nullptr);
  JsonObject body = pong["body"].to<JsonObject>();
  body["fw"]     = _fwVersion;
  body["uptime"] = (long)(millis() / 1000);

  String pongJson;
  serializeJson(pong, pongJson);
  String mac = computeMac(pongJson.c_str(), pongJson.length());
  pong["mac"] = mac;
  String pongSigned;
  serializeJson(pong, pongSigned);
  sendJson(pongSigned, remoteIp, remotePort);
}

// ── STATE broadcast ──────────────────────────────────────────────────────────

void NexoraLan::broadcastState(const String& key, const String& value) {
  if (!_started) return;

  uint32_t now = millis();
  for (int i = 0; i < NEXORA_LAN_MAX_PEERS; i++) {
    if (_peers[i].port == 0) continue;
    // Expire peers after 60 seconds
    if (now - _peers[i].lastMs > 60000) { _peers[i].port = 0; continue; }

    JsonDocument state;
    state["v"]   = 1;
    state["t"]   = "STATE";
    state["did"] = _deviceId;
    state["uid"] = _userId;
    state["id"]  = String(millis(), HEX);
    state["ts"]  = (long)time(nullptr);
    JsonObject body = state["body"].to<JsonObject>();
    JsonObject entries = body["entries"].to<JsonObject>();
    entries[key] = value;

    String stateJson;
    serializeJson(state, stateJson);
    String mac = computeMac(stateJson.c_str(), stateJson.length());
    state["mac"] = mac;
    String stateSigned;
    serializeJson(state, stateSigned);
    sendJson(stateSigned, _peers[i].ip, _peers[i].port);
  }
}

// ── HMAC-SHA256 ──────────────────────────────────────────────────────────────

// MAC is computed over a simple concatenation of fields in a fixed order:
//   "v|t|did|uid|id|ts|body_json"
// Both sides (Python + ESP32) must produce identical strings.
// This avoids JSON re-serialization and key-sorting entirely.

static String extractBodyJson(const char* json, size_t len) {
  // Find "body": in the raw JSON and extract its value
  JsonDocument doc;
  deserializeJson(doc, json, len);
  String bodyStr;
  serializeJson(doc["body"], bodyStr);
  return bodyStr;
}

String NexoraLan::computeMacFields(int v, const char* t, const char* did,
                                    const char* uid, const char* id,
                                    long ts, const String& bodyJson) {
  // Build: "1|CMD|deviceid|userid|msgid|12345|{...}"
  String payload = String(v) + "|" + t + "|" + did + "|" + uid + "|" + id + "|" + String(ts) + "|" + bodyJson;

  uint8_t hmacResult[32];
  hmac_sha256(_key, 32,
              (const uint8_t*)payload.c_str(), payload.length(),
              hmacResult);

  size_t olen = 0;
  char b64[48];
  mbedtls_base64_encode((uint8_t*)b64, sizeof(b64), &olen, hmacResult, 32);
  b64[olen] = '\0';
  return String(b64);
}

String NexoraLan::computeMac(const char* json, size_t len) {
  JsonDocument doc;
  deserializeJson(doc, json, len);
  int v        = doc["v"] | 1;
  const char* t   = doc["t"] | "";
  const char* did = doc["did"] | "";
  const char* uid = doc["uid"] | "";
  const char* id  = doc["id"] | "";
  long ts      = doc["ts"] | 0L;
  String bodyJson;
  serializeJson(doc["body"], bodyJson);

  return computeMacFields(v, t, did, uid, id, ts, bodyJson);
}

bool NexoraLan::verifyMac(const char* json, size_t len) {
  JsonDocument doc;
  deserializeJson(doc, json, len);
  const char* receivedMac = doc["mac"] | "";
  if (strlen(receivedMac) == 0) return false;

  String computed = computeMac(json, len);
  return computed == String(receivedMac);
}

// ── Helpers ──────────────────────────────────────────────────────────────────

void NexoraLan::sendJson(const String& json, IPAddress ip, uint16_t port) {
  int ok = _udp.beginPacket(ip, port);
  if (!ok) { Serial.printf("[lan] beginPacket failed -> %s:%d\n", ip.toString().c_str(), port); return; }
  _udp.write((const uint8_t*)json.c_str(), json.length());
  ok = _udp.endPacket();
  Serial.printf("[lan] sent %d bytes -> %s:%d (ok=%d)\n", json.length(), ip.toString().c_str(), port, ok);
}

void NexoraLan::trackPeer(IPAddress ip, uint16_t port) {
  uint32_t now = millis();
  // Update existing peer
  for (int i = 0; i < NEXORA_LAN_MAX_PEERS; i++) {
    if (_peers[i].ip == ip && _peers[i].port == port) {
      _peers[i].lastMs = now;
      return;
    }
  }
  // Find empty or oldest slot
  int oldest = 0;
  for (int i = 0; i < NEXORA_LAN_MAX_PEERS; i++) {
    if (_peers[i].port == 0) { oldest = i; break; }
    if (_peers[i].lastMs < _peers[oldest].lastMs) oldest = i;
  }
  _peers[oldest].ip     = ip;
  _peers[oldest].port   = port;
  _peers[oldest].lastMs = now;
}

bool NexoraLan::isDuplicate(const String& msgId) {
  if (msgId.length() == 0) return false;
  for (int i = 0; i < NEXORA_LAN_DEDUP_SIZE; i++) {
    if (_seenIds[i] == msgId) return true;
  }
  _seenIds[_seenIdx] = msgId;
  _seenIdx = (_seenIdx + 1) % NEXORA_LAN_DEDUP_SIZE;
  return false;
}

bool NexoraLan::isTimestampValid(long ts) {
  time_t now = time(nullptr);
  if (now < 1700000000) return true; // NTP not synced yet, allow all
  long diff = (long)now - ts;
  return (diff >= -NEXORA_LAN_TS_WINDOW && diff <= NEXORA_LAN_TS_WINDOW);
}

} // namespace nexora

#endif  // NEXORA_WITH_LAN
