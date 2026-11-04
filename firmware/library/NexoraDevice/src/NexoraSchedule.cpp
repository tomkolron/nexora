// Compiled only into images built with NEXORA_WITH_SCHEDULE (see NexoraFeatures.h).
#include "NexoraFeatures.h"
#if NEXORA_WITH_SCHEDULE

#include "NexoraSchedule.h"
#include "NexoraDevice.h"
#include <Preferences.h>
#include <sys/time.h>
#include <time.h>

namespace nexora {

// Its own namespace, not the credential one: clearing credentials (nvs_clear)
// is a re-provisioning action and shouldn't also throw away the clock.
static constexpr const char* NVS_CLOCK_NS  = "nexclock";
static constexpr const char* NVS_CLOCK_KEY = "epoch";

const char* clockSourceName(ClockSource s) {
  switch (s) {
    case ClockSource::None:     return "none";
    case ClockSource::Restored: return "restored";
    case ClockSource::Retained: return "retained";
    case ClockSource::Ntp:      return "ntp";
  }
  return "?";
}

// "HH:MM" → minutes since midnight. Strict: a typo in a generated sketch should
// surface as a log line at boot, not as a window that silently means midnight.
static bool parseHhMm(const String& s, uint16_t& out) {
  int colon = s.indexOf(':');
  if (colon < 1 || colon != (int)s.length() - 3) return false;
  for (size_t i = 0; i < s.length(); i++) {
    if (i == (size_t)colon) continue;
    if (!isdigit((unsigned char)s[i])) return false;
  }
  int h = s.substring(0, colon).toInt();
  int m = s.substring(colon + 1).toInt();
  if (h < 0 || h > 23 || m < 0 || m > 59) return false;
  out = (uint16_t)(h * 60 + m);
  return true;
}

// Half-open [from, to). Equal bounds mean "all day"; a start after the end wraps
// midnight, which is how anyone writing "22:00 to 06:00" means it.
static bool inWindow(uint16_t from, uint16_t to, int m) {
  if (from == to) return true;
  if (from < to)  return m >= (int)from && m < (int)to;
  return m >= (int)from || m < (int)to;
}

NexoraSchedule::NexoraSchedule(NexoraDevice& dev) : _dev(dev) {}

// ── Configuration ─────────────────────────────────────────────────────────────

void NexoraSchedule::setTimezone(const char* posixTz) {
  _tz = (posixTz && *posixTz) ? posixTz : nullptr;
}

bool NexoraSchedule::addRule(const String& key, const String& from, const String& to,
                             const String& value) {
  if (_ruleCount >= NEXORA_MAX_STARTUP_RULES) {
    Serial.println("[nexora] startup rule limit reached; ignoring");
    return false;
  }
  uint16_t f, t;
  if (!parseHhMm(from, f) || !parseHhMm(to, t)) {
    Serial.printf("[nexora] bad startup rule for '%s': %s..%s (want HH:MM)\n",
                  key.c_str(), from.c_str(), to.c_str());
    return false;
  }
  StartupRule& r = _rules[_ruleCount++];
  r.key = key; r.fromMin = f; r.toMin = t; r.value = value;
  return true;
}

void NexoraSchedule::setFallback(const String& key, const String& value) {
  for (size_t i = 0; i < _fallbackCount; i++) {
    if (_fallbacks[i].key == key) { _fallbacks[i].value = value; return; }
  }
  if (_fallbackCount >= NEXORA_MAX_COMPONENTS) return;
  _fallbacks[_fallbackCount].key = key;
  _fallbacks[_fallbackCount].value = value;
  _fallbackCount++;
}

// ── Clock ─────────────────────────────────────────────────────────────────────

void NexoraSchedule::applyTimezone() const {
  // Re-applied after every configTime(), which sets TZ itself and would
  // otherwise leave us evaluating local-time rules against UTC.
  setenv("TZ", _tz ? _tz : "UTC0", 1);
  tzset();
}

int NexoraSchedule::nowMinutes() const {
  if (_source == ClockSource::None) return -1;
  time_t now = time(nullptr);
  if (now < (time_t)NEXORA_TIME_VALID_EPOCH) return -1;
  struct tm lt;
  localtime_r(&now, &lt);
  return lt.tm_hour * 60 + lt.tm_min;
}

void NexoraSchedule::checkpointClock() {
  time_t now = time(nullptr);
  if (now < (time_t)NEXORA_TIME_VALID_EPOCH) return;
  Preferences prefs;
  if (!prefs.begin(NVS_CLOCK_NS, false)) return;
  prefs.putULong(NVS_CLOCK_KEY, (uint32_t)now);
  prefs.end();
}

// ── Lifecycle ─────────────────────────────────────────────────────────────────

void NexoraSchedule::applyAtBoot() {
  applyTimezone();

  time_t now = time(nullptr);
  if (now >= (time_t)NEXORA_TIME_VALID_EPOCH) {
    // A software reset, not a power cut — the RTC never stopped.
    _source = ClockSource::Retained;
  } else {
    Preferences prefs;
    uint32_t saved = 0;
    if (prefs.begin(NVS_CLOCK_NS, true)) {
      saved = prefs.getULong(NVS_CLOCK_KEY, 0);
      prefs.end();
    }
    if (saved >= NEXORA_TIME_VALID_EPOCH) {
      struct timeval tv = { (time_t)saved, 0 };
      settimeofday(&tv, nullptr);
      _source = ClockSource::Restored;
    }
  }

  int m = nowMinutes();
  if (m < 0) {
    Serial.println("[nexora] startup states: clock unknown — applying fallbacks only");
  } else {
    Serial.printf("[nexora] startup states: %02d:%02d local (clock %s)\n",
                  m / 60, m % 60, clockSourceName(_source));
  }

  apply(/*skipUserCommanded=*/false);
  _lastCheckpointMs = millis();
}

void NexoraSchedule::onTimeSynced() {
  applyTimezone(); // configTime() just overwrote TZ
  ClockSource was = _source;
  _source = ClockSource::Ntp;

  // Every sketch calls setTimezone(), so most devices reach here with no rules
  // at all. Those must not checkpoint: nothing would ever read the value back,
  // and it is a flash write every ten minutes for the life of the device.
  if (empty()) return;

  checkpointClock();
  _lastCheckpointMs = millis();

  if (_reappliedAfterSync) return;
  _reappliedAfterSync = true;

  // The boot-time decision was made on a guessed clock (or none at all).
  // Now that the real time is known, correct it — but never over the top of a
  // user action taken since boot.
  if (was == ClockSource::Ntp) return;
  int m = nowMinutes();
  if (m < 0) return;
  Serial.printf("[nexora] startup states: NTP says %02d:%02d local — re-evaluating\n",
                m / 60, m % 60);
  apply(/*skipUserCommanded=*/true);
}

void NexoraSchedule::loop() {
  if (empty()) return; // no rules → nothing will ever read the checkpoint back
  uint32_t now = millis();
  if (now - _lastCheckpointMs < _dev.options().clockPersistMs) return;
  _lastCheckpointMs = now;
  checkpointClock();
}

// ── Evaluation ────────────────────────────────────────────────────────────────

bool NexoraSchedule::valueFor(const String& key, int nowMin, String& out) const {
  if (nowMin >= 0) {
    for (size_t i = 0; i < _ruleCount; i++) {
      const StartupRule& r = _rules[i];
      if (r.key == key && inWindow(r.fromMin, r.toMin, nowMin)) { out = r.value; return true; }
    }
  }
  for (size_t i = 0; i < _fallbackCount; i++) {
    if (_fallbacks[i].key == key) { out = _fallbacks[i].value; return true; }
  }
  return false; // no opinion — leave the pin at its power-on default
}

void NexoraSchedule::apply(bool skipUserCommanded) {
  int nowMin = nowMinutes();
  size_t total = _ruleCount + _fallbackCount;

  for (size_t i = 0; i < total; i++) {
    const String& key = (i < _ruleCount) ? _rules[i].key : _fallbacks[i - _ruleCount].key;

    // One decision per component: skip a key already handled at a lower index.
    bool seen = false;
    for (size_t j = 0; j < i && !seen; j++) {
      const String& prev = (j < _ruleCount) ? _rules[j].key : _fallbacks[j - _ruleCount].key;
      seen = (prev == key);
    }
    if (seen) continue;

    // Put back to its pre-restart state by a warm reset (OTA, a crash): the
    // power never went away, so this is not the boot the schedule is for.
    if (_dev.restoredAtBoot(key)) {
      if (!skipUserCommanded) // say it once, at boot, not again after NTP
        Serial.printf("[nexora] startup states: '%s' held — restored after a restart\n", key.c_str());
      continue;
    }
    if (skipUserCommanded && _dev.userCommanded(key)) {
      Serial.printf("[nexora] startup states: '%s' held — commanded since boot\n", key.c_str());
      continue;
    }

    String value;
    if (!valueFor(key, nowMin, value)) continue;
    if (_dev.applyState(key, value)) {
      Serial.printf("[nexora] startup states: %s = %s\n", key.c_str(), value.c_str());
    }
  }
}

} // namespace nexora

#endif  // NEXORA_WITH_SCHEDULE
