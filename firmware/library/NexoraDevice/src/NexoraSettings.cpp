// Settings delivered over MQTT — what lets one image serve every device.
//
// The server publishes a device's settings retained on <base>/settings:
//
//   {"rev":"<16 hex>","statusLedPin":8,"statusLedActiveLow":true,
//    "tz":"UTC0","components":[{"type":"toggle","key":"led","pin":4,...}]}
//
// `rev` is a hash of the rest, computed by the server (backend/src/ota/settings.rs).
// A rev other than the one saved is written to NVS whole, and the device
// restarts into it: components are registered once, before begin(), exactly as
// a compiled sketch registers them, so nothing in the runtime has to cope with
// components appearing or changing while it runs. The restart is warm, so the
// outputs come back where they were (NexoraDevice::restoreStates).
//
// Being retained, the settings reach a device that was offline when they were
// changed on its next connect; the same rev arriving again (every reconnect)
// is a no-op. The device reports the rev it runs on <base>/settings/applied.
//
// Only the generic image (firmware/sketch/generic.cpp) and product firmware
// that opt in call enableSettings(); a compiled sketch never subscribes.

#include "NexoraDevice.h"
#include <ArduinoJson.h>
#include <Preferences.h>

namespace nexora {

// Its own namespace: nvs_clear wipes the credentials namespace, and settings
// are cleared alongside explicitly (clearSettings) rather than by accident.
static constexpr const char* NVS_SETTINGS_NS  = "nexsettings";
static constexpr const char* NVS_SETTINGS_REV = "rev";
static constexpr const char* NVS_SETTINGS_DOC = "doc";

// Larger than any settings document the server sends (it refuses to send one
// over 3 KB), so a truncated write can't be mistaken for a valid one.
static constexpr size_t SETTINGS_MAX_BYTES = 4096;

void NexoraDevice::enableSettings() {
  _settingsEnabled = true;
  Preferences prefs;
  if (prefs.begin(NVS_SETTINGS_NS, true)) {
    _settingsRev = prefs.getString(NVS_SETTINGS_REV, "");
    prefs.end();
  }
}

String NexoraDevice::storedSettings() {
  Preferences prefs;
  if (!prefs.begin(NVS_SETTINGS_NS, true)) return "";
  // A blob, not a string: NVS strings stop at 4000 bytes including the NUL.
  size_t len = prefs.getBytesLength(NVS_SETTINGS_DOC);
  String out;
  if (len > 0 && len <= SETTINGS_MAX_BYTES) {
    char* buf = (char*)malloc(len + 1);
    if (buf) {
      prefs.getBytes(NVS_SETTINGS_DOC, buf, len);
      buf[len] = '\0';
      out = buf;
      free(buf);
    }
  }
  prefs.end();
  return out;
}

void NexoraDevice::onSettings(const String& msg) {
  if (!_settingsEnabled) return;
  if (msg.length() == 0) return;  // cleared retained message
  if (msg.length() > SETTINGS_MAX_BYTES) {
    publishLog("[settings] ignored: " + String(msg.length()) + " bytes is too large");
    return;
  }
  JsonDocument doc;
  if (deserializeJson(doc, msg)) {
    publishLog("[settings] ignored: not JSON");
    return;
  }
  String rev = doc["rev"] | "";
  if (rev.length() == 0 || !doc["components"].is<JsonArray>()) {
    publishLog("[settings] ignored: no rev or components");
    return;
  }
  if (rev == _settingsRev) return;  // already running these

  Preferences prefs;
  if (!prefs.begin(NVS_SETTINGS_NS, false)) {
    publishLog("[settings] not saved: NVS unavailable");
    return;
  }
  // Doc first, rev last: a power cut in between leaves the old rev, so the
  // retained message is applied again on the next connect.
  bool ok = prefs.putBytes(NVS_SETTINGS_DOC, msg.c_str(), msg.length()) == msg.length()
         && prefs.putString(NVS_SETTINGS_REV, rev) > 0;
  prefs.end();
  if (!ok) {
    publishLog("[settings] not saved: NVS write failed");
    return;
  }
  publishLog("[settings] rev " + rev + " saved, restarting to apply");
  restart(500);
}

void NexoraDevice::clearSettings() {
  Preferences prefs;
  if (prefs.begin(NVS_SETTINGS_NS, false)) {
    prefs.clear();
    prefs.end();
  }
  _settingsRev = "";
}

} // namespace nexora
