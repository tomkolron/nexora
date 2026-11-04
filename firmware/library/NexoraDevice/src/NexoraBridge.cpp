// Compiled only into images built with NEXORA_WITH_BRIDGE (see NexoraFeatures.h).
#include "NexoraFeatures.h"
#if NEXORA_WITH_BRIDGE

#include "NexoraBridge.h"
#include "NexoraDevice.h"
#include <ArduinoJson.h>
#include <HTTPClient.h>

namespace nexora {

NexoraBridge::NexoraBridge(NexoraDevice& dev) : _dev(dev) {}

void NexoraBridge::subscribe() {
  _dev.mqtt().subscribe(_dev.topic("bridge/req").c_str());
  Serial.println("[bridge] ready");
}

void NexoraBridge::onRequest(const String& payload) {
  if (_pending) {
    Serial.println("[bridge] busy — request dropped");
    return;
  }

  JsonDocument doc;
  if (deserializeJson(doc, payload) != DeserializationError::Ok) {
    Serial.println("[bridge] JSON parse error");
    return;
  }

  _pendingId     = doc["id"]     | "";
  _pendingMethod = doc["method"] | "GET";
  _pendingUrl    = doc["url"]    | "";
  _pendingBody   = doc["body"]   | "";

  _headerCount = 0;
  if (doc["headers"].is<JsonObject>()) {
    for (JsonPair kv : doc["headers"].as<JsonObject>()) {
      if (_headerCount < 8) {
        _headerKeys[_headerCount] = kv.key().c_str();
        _headerVals[_headerCount] = kv.value().as<String>();
        _headerCount++;
      }
    }
  }

  if (_pendingId.length() == 0 || _pendingUrl.length() == 0) {
    Serial.println("[bridge] missing id or url — ignored");
    return;
  }

  _pending = true;
  Serial.printf("[bridge] queued: %s %s\n", _pendingMethod.c_str(), _pendingUrl.c_str());
}

void NexoraBridge::loop() {
  if (!_pending) return;
  _pending = false;
  executeRequest();
}

void NexoraBridge::executeRequest() {
  if (!_pendingUrl.startsWith("http://")) {
    Serial.printf("[bridge] rejected url (must be http://): %s\n", _pendingUrl.c_str());
    JsonDocument err;
    err["id"]    = _pendingId;
    err["error"] = "url must use http://";
    String out; serializeJson(err, out);
    _dev.mqtt().publish(_dev.topic("bridge/res").c_str(), out.c_str(), false);
    return;
  }

  HTTPClient http;
  if (!http.begin(_pendingUrl)) {
    Serial.printf("[bridge] begin() failed for %s\n", _pendingUrl.c_str());
    // Publish error response so the sidecar doesn't time out waiting.
    JsonDocument err;
    err["id"]    = _pendingId;
    err["error"] = String("begin() failed: ") + _pendingUrl;
    String out; serializeJson(err, out);
    _dev.mqtt().publish(_dev.topic("bridge/res").c_str(), out.c_str(), false);
    return;
  }

  http.setTimeout(8000);

  for (int i = 0; i < _headerCount; i++) {
    http.addHeader(_headerKeys[i], _headerVals[i]);
  }

  String method = _pendingMethod;
  method.toUpperCase();

  int code;
  if (method == "POST") {
    if (_pendingBody.length() > 0) http.addHeader("Content-Type", "application/json");
    code = http.POST(_pendingBody);
  } else if (method == "PUT") {
    if (_pendingBody.length() > 0) http.addHeader("Content-Type", "application/json");
    code = http.PUT(_pendingBody);
  } else {
    code = http.GET();
  }

  JsonDocument res;
  res["id"] = _pendingId;

  if (code > 0) {
    String body = http.getString();
    if (body.length() > NEXORA_BRIDGE_MAX_BODY)
      body = body.substring(0, NEXORA_BRIDGE_MAX_BODY);
    res["status"] = code;
    res["body"]   = body;
    Serial.printf("[bridge] %d (%u bytes)\n", code, (unsigned)body.length());
  } else {
    res["error"] = String("HTTPClient error ") + String(code);
    Serial.printf("[bridge] error %d\n", code);
  }

  http.end();

  String out;
  serializeJson(res, out);
  _dev.mqtt().publish(_dev.topic("bridge/res").c_str(), out.c_str(), false);
}

} // namespace nexora

#endif  // NEXORA_WITH_BRIDGE
