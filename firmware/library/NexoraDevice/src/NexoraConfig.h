#pragma once
// NexoraConfig — the config model that drives a Nexora device.
//
// The whole point of the library is that a device's behaviour is *data*, not
// bespoke code: the (server-generated) sketch registers components with pins and
// types, and the library does WiFi/MQTT/OTA/sensor work. Mirrors the component
// model in the web app (frontend/src/app/rooms/view + frontend/src/lib/ac.ts).

#include <Arduino.h>
#include <functional>

#ifndef NEXORA_MAX_COMPONENTS
#define NEXORA_MAX_COMPONENTS 16
#endif

// Startup rules across all components (see NexoraSchedule.h).
#ifndef NEXORA_MAX_STARTUP_RULES
#define NEXORA_MAX_STARTUP_RULES 24
#endif

// How long component state must be stable before it is written to NVS, so a
// device returns to it after a restart. Short enough that a power cut rarely
// lands inside it; long enough that dragging a dimmer is one write, not fifty.
#ifndef NEXORA_STATE_PERSIST_DELAY_MS
#define NEXORA_STATE_PERSIST_DELAY_MS 2000
#endif

// A warm reset this soon after restoring state (and not a deliberate restart)
// is treated as the restored state crashing the device: the next boot skips the
// restore so the device stays reachable. See s_restoreGuard in NexoraDevice.cpp.
#ifndef NEXORA_RESTORE_GUARD_MS
#define NEXORA_RESTORE_GUARD_MS 15000
#endif

// Below this the system clock is uninitialised rather than merely wrong.
// Matches the threshold NTP sync waits on (2023-11-14).
#ifndef NEXORA_TIME_VALID_EPOCH
#define NEXORA_TIME_VALID_EPOCH 1700000000UL
#endif

namespace nexora {

// Component kinds — 1:1 with the web app's ComponentType.
enum class ComponentType : uint8_t { Toggle, Sensor, Gauge, AC, TV, Dimmer, Rgb };

// How a Sensor/Gauge reads its value.
enum class SensorType : uint8_t { Analog, DHT11, DHT22, DS18B20, SHTC3 };

// Whole AC state — mirrors AcState in frontend/src/lib/ac.ts. The unit encodes
// the entire state in one IR frame, so we always carry all fields together.
struct AcState {
  String power; // "ON" | "OFF"
  int    temp;  // 16..30
  String mode;  // Cool | Heat | Dry | Fan | Auto
  String fan;   // Low | Mid | High | Auto
  String swing; // Off | Horizontal | Vertical | Both
};

// One TV command (power/volume/app) — IR specifics live in the user callback.
struct TvCommand {
  String kind;  // "power" | "volume" | "app"
  String value; // "ON"/"OFF", "0".."30", or app name
};

// Actuation callbacks: the library handles MQTT parse + state echo; the sketch
// supplies the device/protocol-specific IR transmission (the old generated
// "// TODO: send IR frame" becomes this callback).
using AcHandler = std::function<void(const AcState&)>;
using TvHandler = std::function<void(const TvCommand&)>;

struct Component {
  ComponentType type = ComponentType::Toggle;
  String        key;                          // topic suffix, e.g. "led", "temp", "ac"
  uint8_t       pin = 0;                      // relay pin / sensor pin / IR pin / Dimmer PWM pin / Rgb red pin
  bool          activeLow = false;            // Toggle: drive LOW for "ON" (e.g. C3 onboard LED)
  SensorType    sensor = SensorType::Analog;  // Sensor/Gauge only
  AcHandler     ac;                           // AC only
  TvHandler     tv;                           // TV only
  // SHTC3 I2C sensor — uses sdaPin/sclPin instead of pin
  uint8_t       sdaPin = 0;
  uint8_t       sclPin = 0;
  bool          shtc3Humidity = false;        // false = temperature output, true = humidity
  // Rgb only — green/blue PWM pins (red uses `pin` above)
  uint8_t       pinG = 0;
  uint8_t       pinB = 0;
};

// A physical button that toggles a registered component (not visible in the UI).
// Wired to a GPIO pin with INPUT_PULLUP; pressing grounds the pin (active-low).
struct PhysicalButton {
  String  key;          // must match the component key of the toggle to control
  uint8_t pin = 0;
  bool    lastState = HIGH; // debounce: previous raw pin level
  uint32_t lastMs   = 0;   // millis() of last edge for debounce
};

// Top-level device options passed to NexoraDevice. The build service fills these
// from the device's stored credentials + config.
struct DeviceOptions {
  const char* wifiSsid   = nullptr;
  const char* wifiPass   = nullptr;
  const char* broker     = nullptr;  // e.g. "iot.trackbudget.app"
  uint16_t    mqttPort   = 8883;     // MQTTS
  // MQTT login. A device's own login is "<home id>.<device id>"; the home id
  // (topics are home/<home id>/devices/<device id>/…) is the part before the
  // dot. A bare home id is the older shared login and still works.
  const char* userId     = nullptr;  // MQTT username
  const char* mqttSecret = nullptr;  // MQTT password
  const char* deviceId   = nullptr;
  // Signs direct LAN control from the owner's app. Unset: the MQTT password
  // (older devices).
  const char* lanKey     = nullptr;
  const char* fwVersion  = "0.0.0";  // reported on connect / used by OTA
  bool        mqttTls    = true;     // false → plain MQTT (e.g. local dev broker on :1883)

  // Security material. caCert pins the TLS server identity for both MQTT and OTA
  // download; otaPubKey (32-byte Ed25519) verifies the OTA manifest signature.
  // Both nullable for local dev (falls back to insecure TLS + skipped sig).
  const char*    caCert    = nullptr;
  const uint8_t* otaPubKey = nullptr; // 32 bytes when set

  uint32_t sensorIntervalMs = 15000; // how often sensors publish
  uint32_t reconnectDelayMs = 2000;

  // How often the wall clock is checkpointed to NVS so that startup rules still
  // have a time reference after a power cut (see NexoraSchedule.h). Longer =
  // less flash wear, but the restored clock lags by up to this much.
  //
  // 0 means "use the default", not "disable" — the generated sketch builds this
  // struct with designated initializers, where an omitted member is
  // zero-initialised rather than taking the value below, and silently disabled
  // checkpointing would look exactly like the feature not working.
  uint32_t clockPersistMs = 600000; // 10 minutes

  // Optional status LED for at-a-glance diagnostics (great on bare boards):
  //   fast blink = connecting Wi-Fi, slow blink = Wi-Fi up / MQTT down, solid = connected.
  // ESP32-C3 Supermini: onboard LED is GPIO8, active-low.
  int8_t statusLedPin      = -1;    // -1 disables
  bool   statusLedActiveLow = false;
};

} // namespace nexora
