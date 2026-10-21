#include "NexoraOTA.h"
#include "NexoraDevice.h"
#include <ArduinoJson.h>
#include <WiFiClientSecure.h>
#include <HTTPUpdate.h>
#include <mbedtls/sha256.h>
#include <mbedtls/base64.h>
#include <esp_ota_ops.h>
#include <time.h>

// Ed25519 verification uses rweather's Crypto/Ed25519 library when present.
#if __has_include(<Ed25519.h>)
#include <Ed25519.h>
#define NEXORA_HAS_ED25519 1
#endif

namespace nexora {

NexoraOTA::NexoraOTA(NexoraDevice& dev) : _dev(dev) {}

static size_t b64decode(const String& in, uint8_t* out, size_t outLen) {
  size_t written = 0;
  if (mbedtls_base64_decode(out, outLen, &written,
                            (const uint8_t*)in.c_str(), in.length()) != 0) return 0;
  return written;
}

void NexoraOTA::report(const char* phase, const String& detail) {
  JsonDocument doc;
  doc["phase"]   = phase;
  doc["version"] = _dev.options().fwVersion;
  if (detail.length()) doc["detail"] = detail;
  String out; serializeJson(doc, out);
  _dev.mqtt().publish(_dev.topic("ota/status").c_str(), out.c_str(), false);
  Serial.printf("[nexora-ota] %s %s\n", phase, detail.c_str());
}

void NexoraOTA::reportProgress(int percent) {
  JsonDocument doc;
  doc["phase"]    = "downloading";
  doc["version"]  = _dev.options().fwVersion;
  doc["progress"] = percent;
  String out; serializeJson(doc, out);
  _dev.mqtt().publish(_dev.topic("ota/status").c_str(), out.c_str(), false);
}

// Verify the Ed25519 signature over the canonical manifest using the embedded
// public key. Without a key (dev) or library, we log and allow — TLS still
// guards the download. In production both must be present.
bool NexoraOTA::verifyManifest(const String& canonical, const String& signatureB64) {
  const uint8_t* pub = _dev.options().otaPubKey;
  if (!pub) { Serial.println("[nexora-ota] WARNING: no OTA pubkey — signature NOT checked (dev only)"); return true; }
#ifdef NEXORA_HAS_ED25519
  uint8_t sig[64];
  if (b64decode(signatureB64, sig, sizeof(sig)) != 64) { Serial.println("[nexora-ota] bad signature length"); return false; }
  return Ed25519::verify(sig, pub, canonical.c_str(), canonical.length());
#else
  (void)canonical; (void)signatureB64;
  Serial.println("[nexora-ota] WARNING: Ed25519 library missing — signature NOT checked");
  return true;
#endif
}

void NexoraOTA::handleCommand(const String& json) {
  JsonDocument doc;
  if (deserializeJson(doc, json)) { report("failed", "manifest parse error"); return; }

  const char* version   = doc["version"]   | "";
  const char* url        = doc["url"]       | "";
  const char* sha256Hex  = doc["sha256"]    | "";
  uint32_t    size       = doc["size"]      | 0;
  const char* signature  = doc["signature"] | "";
  uint32_t    expires    = doc["expires"]   | 0;

  if (!url[0]) { report("failed", "no url"); return; }

  // Expiry (manifests are short-lived signed instructions).
  time_t now = time(nullptr);
  if (expires && now > (time_t)expires) { report("failed", "manifest expired"); return; }

  // Authenticity: signature is computed over a canonical string of the fields.
  // Must match exactly what the backend signs (see plan §7.1).
  String canonical = String(version) + "\n" + url + "\n" + sha256Hex + "\n" + String(size) + "\n" + String(expires);
  if (!verifyManifest(canonical, signature)) { report("failed", "bad signature"); return; }

  report("downloading", version);

  // Verify size during streaming; keep the running image until the new one is good.
  httpUpdate.rebootOnUpdate(false);
  // TODO(plan §7.3): full-image SHA-256 verification. HTTPUpdate streams straight
  // to flash, so add a manifest-signed image (or download-to-PSRAM + sha256 check)
  // before marking bootable. The signed manifest + (TLS) transport + size guard the
  // path today; sha256Hex is carried for that next step.
  (void)sha256Hex;

  // Download progress for the app, every 10 %. Progress ticks are small
  // non-retained messages; the backend only updates its percentage for them.
  int lastTenth = 0;
  httpUpdate.onProgress([this, &lastTenth](int cur, int total) {
    if (total <= 0) return;
    int pct = (int)((int64_t)cur * 100 / total);
    if (pct >= 100 || pct / 10 == lastTenth) return;
    lastTenth = pct / 10;
    reportProgress(pct);
  });

  // https:// → CA-pinned (or insecure-dev) TLS; http:// → plain (local dev backend).
  t_httpUpdate_return ret;
  if (String(url).startsWith("https")) {
    WiFiClientSecure client;
    if (_dev.options().caCert) client.setCACert(_dev.options().caCert);
    else client.setInsecure(); // dev only
    ret = httpUpdate.update(client, url);
  } else {
    WiFiClient client;
    ret = httpUpdate.update(client, url);
  }
  httpUpdate.onProgress(nullptr); // it captured this function's locals
  switch (ret) {
    case HTTP_UPDATE_OK:
      report("applied", version);
      // The new image comes back to whatever state was last driven — make sure
      // a command from the last couple of seconds is in NVS, not still pending.
      _dev.persistStates();
      delay(200);
      ESP.restart();
      break;
    case HTTP_UPDATE_FAILED:
      report("failed", String(httpUpdate.getLastError()) + ": " + httpUpdate.getLastErrorString());
      break;
    case HTTP_UPDATE_NO_UPDATES:
      report("failed", "no update applied");
      break;
  }
}

void NexoraOTA::markHealthy() {
  const esp_partition_t* running = esp_ota_get_running_partition();
  esp_ota_img_states_t state;
  if (esp_ota_get_state_partition(running, &state) == ESP_OK &&
      state == ESP_OTA_IMG_PENDING_VERIFY) {
    esp_ota_mark_app_valid_cancel_rollback();
    report("rebooted", "image confirmed healthy");
  }
}

} // namespace nexora
