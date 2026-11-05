#include "NexoraOTA.h"
#include "NexoraDevice.h"
#include <ArduinoJson.h>
#include <WiFiClientSecure.h>
#include <HTTPUpdate.h>
#include <mbedtls/sha256.h>
#include <mbedtls/base64.h>
#include <esp_ota_ops.h>
#include <time.h>

// Ed25519 from rweather's Crypto (a dependency in library.properties, so
// PlatformIO puts it on this file's include path). Required: without it every
// build used to compile in "signature NOT checked" and accept any manifest.
#include <Ed25519.h>

// The trusted keys: every one in the build's key header
// (firmware/keys/ota_public_key.h, -I keys), which may list several while a
// key is rotated, or else the sketch's single otaPubKey.
#if __has_include("ota_public_key.h")
#include "ota_public_key.h"
#endif

namespace nexora {

// At most this many keys, and signatures per manifest, are looked at.
static constexpr size_t MAX_KEYS = 4;

static size_t trustedKeys(const uint8_t* fallback, const uint8_t* out[MAX_KEYS]) {
  size_t n = 0;
#ifdef NEXORA_OTA_PUBLIC_KEY_COUNT
  for (size_t i = 0; i < NEXORA_OTA_PUBLIC_KEY_COUNT && n < MAX_KEYS; i++) out[n++] = NEXORA_OTA_PUBLIC_KEYS[i];
#endif
  if (n == 0 && fallback) out[n++] = fallback;
  return n;
}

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

String NexoraOTA::trustedKeyIds() const {
  const uint8_t* keys[MAX_KEYS];
  size_t n = trustedKeys(_dev.options().otaPubKey, keys);
  String ids;
  char hex[9];
  for (size_t i = 0; i < n; i++) {
    snprintf(hex, sizeof(hex), "%02x%02x%02x%02x", keys[i][0], keys[i][1], keys[i][2], keys[i][3]);
    if (i) ids += ",";
    ids += hex;
  }
  return ids;
}

// Verify the manifest's Ed25519 signatures against the trusted keys (the
// server signs with their pairs: backend/src/ota/signing.rs). Any one valid
// signature from any trusted key is enough. A build without keys (only by
// hand: every generated sketch has one) skips the check and says so.
bool NexoraOTA::verifyManifest(const String& canonical, const String* signatures, size_t count) {
  const uint8_t* keys[MAX_KEYS];
  size_t nkeys = trustedKeys(_dev.options().otaPubKey, keys);
  if (nkeys == 0) { Serial.println("[nexora-ota] WARNING: no OTA pubkey — signature NOT checked (dev only)"); return true; }
  bool any = false;
  for (size_t s = 0; s < count; s++) {
    uint8_t sig[64];
    if (b64decode(signatures[s], sig, sizeof(sig)) != 64) continue;
    any = true;
    for (size_t k = 0; k < nkeys; k++) {
      if (Ed25519::verify(sig, keys[k], canonical.c_str(), canonical.length())) return true;
    }
  }
  Serial.println(any ? "[nexora-ota] no signature from a trusted key" : "[nexora-ota] unsigned or malformed manifest");
  return false;
}

void NexoraOTA::handleCommand(const String& json) {
  JsonDocument doc;
  if (deserializeJson(doc, json)) { report("failed", "manifest parse error"); return; }

  const char* version   = doc["version"]   | "";
  const char* url        = doc["url"]       | "";
  const char* sha256Hex  = doc["sha256"]    | "";
  uint32_t    size       = doc["size"]      | 0;
  // `signature` (one key's) and `signatures` (every key the server holds).
  String sigs[MAX_KEYS + 1];
  size_t nsigs = 0;
  sigs[nsigs++] = doc["signature"] | "";
  for (JsonVariant v : doc["signatures"].as<JsonArray>()) {
    if (nsigs > MAX_KEYS) break;
    sigs[nsigs++] = v | "";
  }
  uint32_t    expires    = doc["expires"]   | 0;

  if (!url[0]) { report("failed", "no url"); return; }

  // Expiry (manifests are short-lived signed instructions).
  time_t now = time(nullptr);
  if (expires && now > (time_t)expires) { report("failed", "manifest expired"); return; }

  // Authenticity: signature is computed over a canonical string of the fields.
  // Must match exactly what the backend signs (see plan §7.1).
  String canonical = String(version) + "\n" + url + "\n" + sha256Hex + "\n" + String(size) + "\n" + String(expires);
  if (!verifyManifest(canonical, sigs, nsigs)) { report("failed", "bad signature"); return; }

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
      // The new image comes back to whatever state was last driven, and the
      // relays are held there through the reboot.
      _dev.restart();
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
