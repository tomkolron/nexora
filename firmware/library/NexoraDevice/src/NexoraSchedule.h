#pragma once
// NexoraSchedule — time-of-day startup states, baked into the firmware.
//
// The problem this solves: a power cut at 21:00 comes back and the lights stay
// off, because "on" lives on a server the device cannot reach yet — or cannot
// reach at all, if it was the router that died. Everything here therefore runs
// before Wi-Fi is even attempted, from data compiled into the sketch. No broker,
// no LAN, no internet.
//
//   dev.setTimezone("GMT0BST,M3.5.0/1,M10.5.0");
//   dev.addStartupRule("led", "18:00", "23:30", "ON");
//   dev.setStartupFallback("led", "OFF");
//
// Rules are half-open windows in *local* time — [from, to) — and are tested in
// registration order, first match wins. A window whose end is before its start
// wraps midnight ("22:00".."06:00" is the night). from == to means all day.
//
// ## Knowing the time without a network
//
// An ESP32 has no battery-backed RTC: on a cold boot the clock reads 1970 and
// there is no way to derive the real time locally. So the device checkpoints the
// wall clock to NVS every `DeviceOptions::clockPersistMs` while it is synced,
// and restores that value on boot.
//
// The restored clock is an *estimate*, and it is always behind: by up to one
// checkpoint interval, plus however long the power was actually out. A blink or
// a brownout lands within minutes of the truth, which is what this feature is
// for. A four-hour outage does not — the device resumes believing it is still
// the moment the power died, and picks the rule for that time. It is wrong in
// the same direction a human would be wrong waking up in a dark room, and it
// beats the alternative of sitting in the dark on purpose. NTP corrects it
// within seconds of the network returning, and the rules are re-evaluated then
// (see below), so the error is self-healing rather than sticky.
//
// ClockSource records which of these applies, and it is logged and published so
// the discrepancy is visible rather than mysterious.
//
// ## Re-evaluation after NTP
//
// When the network does come back and NTP corrects the clock, the rules are
// evaluated a second time — but only for components the user has not touched
// since boot. Someone who reached for a physical switch, the app, or a LAN
// command has expressed an intent more current than any baked-in rule, and
// re-applying over the top of it would look like the device fighting them.
//
// ## Warm restarts
//
// None of this is for a restart that did not cut the power — an OTA update, a
// crash, a watchdog. NexoraDevice restores the last driven state from NVS on
// those and marks it held (NexoraDevice::restoredAtBoot), and the schedule
// skips held components both at boot and after NTP. On a cold boot the schedule
// goes first and the saved state only fills in where it has no opinion.

#include "NexoraConfig.h"

namespace nexora {

class NexoraDevice;

/// One time window for one component.
struct StartupRule {
  String   key;          // component key, matches Component::key
  uint16_t fromMin = 0;  // minutes since local midnight, inclusive
  uint16_t toMin   = 0;  // minutes since local midnight, exclusive
  String   value;        // command payload: "ON"/"OFF", "0".."100", "#RRGGBB", AC JSON
};

/// A component's state when no rule applies — including when the clock is
/// unknown, which is the case on a first-ever boot with no network.
struct StartupFallback {
  String key;
  String value;
};

/// Where the boot-time clock came from, worst to best.
enum class ClockSource : uint8_t {
  None,     // no idea what time it is — only fallbacks can be applied
  Restored, // read back from NVS; lags by the outage duration (see above)
  Retained, // the RTC kept running (a software reset, not a power cut)
  Ntp,      // synced against a time server; authoritative
};

const char* clockSourceName(ClockSource s);

class NexoraSchedule {
public:
  explicit NexoraSchedule(NexoraDevice& dev);

  // ── Configuration (call before NexoraDevice::begin()) ─────────────────────
  /// POSIX TZ string, e.g. "GMT0BST,M3.5.0/1,M10.5.0" or "EST5EDT,M3.2.0,M11.1.0".
  /// Not an IANA name — newlib has no tz database. Defaults to UTC.
  void setTimezone(const char* posixTz);
  /// "HH:MM" times. Returns false (and logs) if either fails to parse.
  bool addRule(const String& key, const String& from, const String& to, const String& value);
  void setFallback(const String& key, const String& value);

  bool empty() const { return _ruleCount == 0 && _fallbackCount == 0; }

  // ── Lifecycle (driven by NexoraDevice) ────────────────────────────────────
  /// Restore the clock and apply states. Runs before Wi-Fi, after pin setup.
  void applyAtBoot();
  /// Checkpoint the clock; re-apply once if NTP has corrected it.
  void loop();
  /// Called after a successful NTP sync so the clock can be re-checked.
  void onTimeSynced();

  /// Re-assert the TZ environment. configTime() sets TZ itself, so this has to
  /// run after every call to it or local-time rules get evaluated against UTC.
  void applyTimezone() const;

  ClockSource source() const { return _source; }
  /// Local minutes since midnight, or -1 when the clock is unknown.
  int nowMinutes() const;

private:
  void apply(bool skipUserCommanded);
  bool valueFor(const String& key, int nowMin, String& out) const;
  void checkpointClock();

  NexoraDevice&   _dev;
  const char*     _tz = nullptr;
  StartupRule     _rules[NEXORA_MAX_STARTUP_RULES];
  size_t          _ruleCount = 0;
  StartupFallback _fallbacks[NEXORA_MAX_COMPONENTS];
  size_t          _fallbackCount = 0;

  ClockSource _source = ClockSource::None;
  bool        _reappliedAfterSync = false;
  uint32_t    _lastCheckpointMs = 0;
};

} // namespace nexora
