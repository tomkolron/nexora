#include "NexoraDevice.h"
#include "NexoraOTA.h"
#include <ArduinoJson.h>
#include <Preferences.h>
#include <esp_random.h>
#include <esp_system.h>
#include <mbedtls/gcm.h>
#include <driver/gpio.h>
#include <time.h>

// SNTP's sync status is the only trustworthy "has the clock been set from the
// network" signal. Guarded because the header moved between ESP32 core versions;
// without it we fall back to detecting the step change a sync produces.
#if __has_include(<esp_sntp.h>)
#include <esp_sntp.h>
#define NEXORA_HAS_ESP_SNTP 1
#elif __has_include(<sntp.h>)
#include <sntp.h>
#define NEXORA_HAS_ESP_SNTP 1
#endif

// Optional sensor drivers — compiled in only if the libraries are installed.
#if __has_include(<DHT.h>)
#include <DHT.h>
#define NEXORA_HAS_DHT 1
#endif
#if __has_include(<DallasTemperature.h>)
#include <OneWire.h>
#include <DallasTemperature.h>
#define NEXORA_HAS_DS18B20 1
#endif
#ifdef NEXORA_HAS_SHTC3
#include <Wire.h>
#include <Adafruit_SHTC3.h>
#endif

namespace nexora {

// After this many consecutive MQTT failures (WiFi up but broker unreachable /
// wrong creds / wrong port), re-enable BLE so the device can be re-provisioned
// without a USB flash.
static constexpr uint16_t MQTT_FAIL_BLE_THRESHOLD = 5;

// If WiFi has been down this long (wrong SSID/password, network changed),
// also re-enable BLE.
static constexpr uint32_t WIFI_DOWN_BLE_THRESHOLD_MS = 60000;

// How often the health heartbeat is published while connected. The backend
// pings a device it hasn't heard from in 90 s, so this also keeps it from
// having to.
static constexpr uint32_t NEXORA_HEALTH_INTERVAL_MS = 60000;

// PubSubClient takes a plain C callback, so route through a single instance.
// One NexoraDevice per sketch (the normal case).
static NexoraDevice* s_self = nullptr;

// Last driven component state, so a restart comes back to it. Its own namespace,
// like the clock: nvs_clear is a re-provisioning action, and what the lights
// were doing is not a credential. One JSON string for the whole device —
// `{"led":{"t":0,"v":"ON"}, ...}` — so a write is one NVS entry however many
// components changed, and a component dropped from the sketch drops out of NVS
// on the next save rather than lingering under a key of its own.
static constexpr const char* NVS_STATE_NS  = "nexstate";
static constexpr const char* NVS_STATE_KEY = "v1";

// Did this reset leave the power on? Then nothing outside the chip changed and
// the outputs should come back exactly as they were. Power-on and brownout are
// a power cut, and keep their old behaviour: defaults, then the startup
// schedule. Brownout especially — a relay switching on is a classic cause of
// one on a weak supply, and restoring it would just brown out again, forever.
// Anything else — OTA and every other ESP.restart(), a crash, a watchdog, the
// reset pin — is warm.
static const char* resetReasonName(esp_reset_reason_t r); // with the diagnostics below

static bool isWarmReset(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON:
    case ESP_RST_BROWNOUT:
    case ESP_RST_UNKNOWN:
      return false;
    default:
      return true;
  }
}

// Components whose state is a value we drive and can drive again. Sensors are
// read, not driven; a TV command is an action ("volume up"), not a state.
static bool persistsState(ComponentType t) {
  return t == ComponentType::Toggle || t == ComponentType::Dimmer
      || t == ComponentType::Rgb    || t == ComponentType::AC;
}

// Crash-loop guard for the warm restore. Set just before restoring and cleared
// once the device has stayed up NEXORA_RESTORE_GUARD_MS; RTC no-init memory
// survives every reset except a power cut, which is exactly the lifetime it
// needs. Finding it still set on boot means the last restore was followed by a
// reset within seconds. If that reset was not a deliberate ESP.restart(), the
// restored state may be what is killing the device, so this boot leaves the
// outputs at their defaults and lets MQTT reach it.
static constexpr uint32_t RESTORE_GUARD_MAGIC = 0x4e585253; // "NXRS"
RTC_NOINIT_ATTR static uint32_t s_restoreGuard;

// Relay pins latched across a deliberate restart (see NexoraDevice::restart()).
// A reset hands every pad back to its default — floating, or whatever the boot
// ROM does with it — until begin() drives it again, and a relay drops out in a
// few milliseconds: long enough to blink every light on an OTA. Pad hold lives
// in the RTC domain, so it survives a software reset and keeps each pin at the
// level it had; begin() lets go once the output registers say the same thing.
// Power-on clears both the holds and this record, which is what a cold boot
// should get.
static constexpr uint32_t HELD_PINS_MAGIC = 0x4e58484c; // "NXHL"
RTC_NOINIT_ATTR static uint32_t s_heldMagic;
RTC_NOINIT_ATTR static uint64_t s_heldPins;

// SHTC3 static state — sensor is read once per interval cycle and both the
// temperature and humidity gauges pull from the cached values.
#ifdef NEXORA_HAS_SHTC3
static bool          s_shtc3Init = false;
static uint8_t       s_shtc3Sda = 0, s_shtc3Scl = 0;
static Adafruit_SHTC3 s_shtc3;
static float         s_shtc3Temp = NAN, s_shtc3Hum = NAN;

static void shtc3Refresh(uint8_t sda, uint8_t scl) {
  if (!s_shtc3Init || sda != s_shtc3Sda || scl != s_shtc3Scl) {
    Wire.begin(sda, scl);
    s_shtc3.begin();
    s_shtc3Init = true; s_shtc3Sda = sda; s_shtc3Scl = scl;
  }
  sensors_event_t hum, tmp;
  if (s_shtc3.getEvent(&hum, &tmp)) {
    s_shtc3Temp = tmp.temperature;
    s_shtc3Hum  = hum.relative_humidity;
  }
}
#endif
static void mqttTrampoline(char* topic, uint8_t* payload, unsigned int length) {
  if (s_self) s_self->onMqttMessage(topic, payload, length);
}

// Has SNTP actually set the clock from the network?
//
// "The clock looks plausible" is not the same question, and answering that one
// instead is what made a restored clock masquerade as an authoritative sync.
// `baseline`/`startedMs` describe the clock just before configTime() so the
// fallback path can spot the step change a real sync produces.
static bool timeIsSynced(time_t baseline, uint32_t startedMs) {
#ifdef NEXORA_HAS_ESP_SNTP
  (void)baseline; (void)startedMs;
  return sntp_get_sync_status() == SNTP_SYNC_STATUS_COMPLETED;
#else
  time_t now = time(nullptr);
  if (now < (time_t)NEXORA_TIME_VALID_EPOCH) return false;
  // Coming up from 1970 is unambiguous.
  if (baseline < (time_t)NEXORA_TIME_VALID_EPOCH) return true;
  // Otherwise a sync is the clock departing from where free running would leave it.
  long expected = (long)baseline + (long)((millis() - startedMs) / 1000);
  return labs((long)now - expected) > 2;
#endif
}

NexoraDevice::NexoraDevice(const DeviceOptions& opts)
    : _opts(opts) {
  // Defensive defaults: don't rely on in-class member initializers being applied
  // when the caller uses designated initializers under gnu++11 (the ESP32 core's
  // default), where omitted members may be zero-initialized instead.
  if (_opts.mqttPort == 0)          _opts.mqttPort = 8883;
  if (_opts.fwVersion == nullptr)   _opts.fwVersion = "0.0.0";
  if (_opts.sensorIntervalMs == 0)  _opts.sensorIntervalMs = 15000;
  if (_opts.reconnectDelayMs == 0)  _opts.reconnectDelayMs = 2000;
  if (_opts.clockPersistMs   == 0)  _opts.clockPersistMs = 600000;
  // Here rather than in begin(): worker tasks are created (and may post) before
  // begin() runs. Creating a mutex before the scheduler starts is fine.
  _outboxLock = xSemaphoreCreateMutex();
}

// ── Bridge ────────────────────────────────────────────────────────────────────

// Modules left out of this image (NexoraFeatures.h) keep their API as a logged
// no-op, so a sketch written for a bigger tier still builds and runs.

void NexoraDevice::enableBridge() {
#if NEXORA_WITH_BRIDGE
  if (!_bridge) _bridge = new NexoraBridge(*this);
#else
  Serial.println("[nexora] bridge not in this firmware (NEXORA_WITH_BRIDGE=0) — ignored");
#endif
}

void NexoraDevice::enableLan() {
#if NEXORA_WITH_LAN
  if (!_lan) _lan = new NexoraLan(*this);
#else
  Serial.println("[nexora] LAN control not in this firmware (NEXORA_WITH_LAN=0) — ignored");
#endif
}

// ── Startup states ────────────────────────────────────────────────────────────
// The schedule is allocated on first use, so a device with no rules configured
// pays nothing for the feature.

#if NEXORA_WITH_SCHEDULE
void NexoraDevice::setTimezone(const char* posixTz) {
  if (!_schedule) _schedule = new NexoraSchedule(*this);
  _schedule->setTimezone(posixTz);
}

bool NexoraDevice::addStartupRule(const String& key, const String& from, const String& to,
                                  const String& value) {
  if (!_schedule) _schedule = new NexoraSchedule(*this);
  return _schedule->addRule(key, from, to, value);
}

void NexoraDevice::setStartupFallback(const String& key, const String& value) {
  if (!_schedule) _schedule = new NexoraSchedule(*this);
  _schedule->setFallback(key, value);
}
#else
static void scheduleMissing() {
  Serial.println("[nexora] startup states not in this firmware (NEXORA_WITH_SCHEDULE=0) — ignored");
}
void NexoraDevice::setTimezone(const char*) { scheduleMissing(); }
bool NexoraDevice::addStartupRule(const String&, const String&, const String&, const String&) {
  scheduleMissing();
  return false;
}
void NexoraDevice::setStartupFallback(const String&, const String&) { scheduleMissing(); }
#endif

// ── Component registration ────────────────────────────────────────────────────

void NexoraDevice::registerComponent(const Component& c) {
  if (_count >= NEXORA_MAX_COMPONENTS) {
    Serial.println("[nexora] component limit reached; ignoring");
    return;
  }
  _components[_count++] = c;
}

void NexoraDevice::addToggle(const String& key, uint8_t pin, bool activeLow) {
  Component c; c.type = ComponentType::Toggle; c.key = key; c.pin = pin; c.activeLow = activeLow;
  registerComponent(c);
}
void NexoraDevice::addSensor(const String& key, SensorType type, uint8_t pin) {
  Component c; c.type = ComponentType::Sensor; c.key = key; c.pin = pin; c.sensor = type;
  registerComponent(c);
}
void NexoraDevice::addGauge(const String& key, SensorType type, uint8_t pin) {
  Component c; c.type = ComponentType::Gauge; c.key = key; c.pin = pin; c.sensor = type;
  registerComponent(c);
}
void NexoraDevice::addShtc3Temp(const String& key, uint8_t sda, uint8_t scl) {
  Component c; c.type = ComponentType::Gauge; c.key = key;
  c.sensor = SensorType::SHTC3; c.sdaPin = sda; c.sclPin = scl; c.shtc3Humidity = false;
  registerComponent(c);
}
void NexoraDevice::addShtc3Humidity(const String& key, uint8_t sda, uint8_t scl) {
  Component c; c.type = ComponentType::Gauge; c.key = key;
  c.sensor = SensorType::SHTC3; c.sdaPin = sda; c.sclPin = scl; c.shtc3Humidity = true;
  registerComponent(c);
}

void NexoraDevice::addAC(const String& key, uint8_t irPin, AcHandler handler) {
  Component c; c.type = ComponentType::AC; c.key = key; c.pin = irPin; c.ac = handler;
  registerComponent(c);
}
void NexoraDevice::addTV(const String& key, uint8_t irPin, TvHandler handler) {
  Component c; c.type = ComponentType::TV; c.key = key; c.pin = irPin; c.tv = handler;
  registerComponent(c);
}
void NexoraDevice::addDimmer(const String& key, uint8_t pin) {
  Component c; c.type = ComponentType::Dimmer; c.key = key; c.pin = pin;
  registerComponent(c);
}
void NexoraDevice::addRgb(const String& key, uint8_t rPin, uint8_t gPin, uint8_t bPin) {
  Component c; c.type = ComponentType::Rgb; c.key = key; c.pin = rPin; c.pinG = gPin; c.pinB = bPin;
  registerComponent(c);
}

// ── Topic helpers ─────────────────────────────────────────────────────────────

String NexoraDevice::base() const {
  return String("home/") + _homeId + "/devices/" + _deviceId;
}
String NexoraDevice::topic(const String& suffix) const {
  return base() + "/" + suffix;
}

// ── Lifecycle ─────────────────────────────────────────────────────────────────

void NexoraDevice::begin() {
  s_self = this;
  Serial.begin(115200);
  delay(200); // let USB-CDC enumerate on native-USB chips (e.g. ESP32-C3)
  Serial.printf("\n[nexora] NexoraDevice fw=%s\n", _opts.fwVersion);

  if (_opts.statusLedPin >= 0) { pinMode(_opts.statusLedPin, OUTPUT); setLed(false); }

  // Drive toggle pins as outputs (default OFF, honoring active-low); sensors as inputs.
  // Done before anything network-shaped: pin state is the one thing that must not
  // wait on credentials, a broker, or a router that hasn't finished booting.
  for (size_t i = 0; i < _count; i++) {
    const Component& c = _components[i];
    if (c.type == ComponentType::Toggle) {
      pinMode(c.pin, OUTPUT);
      digitalWrite(c.pin, c.activeLow ? HIGH : LOW); // OFF
    } else if (c.type == ComponentType::Sensor || c.type == ComponentType::Gauge) {
      pinMode(c.pin, INPUT);
    } else if (c.type == ComponentType::Dimmer) {
      pinMode(c.pin, OUTPUT);
      analogWrite(c.pin, 0);
    } else if (c.type == ComponentType::Rgb) {
      pinMode(c.pin, OUTPUT); pinMode(c.pinG, OUTPUT); pinMode(c.pinB, OUTPUT);
      analogWrite(c.pin, 0); analogWrite(c.pinG, 0); analogWrite(c.pinB, 0);
    }
  }

  // Put the outputs back. This runs even when the device is about to drop into
  // BLE provisioning below: an unclaimed or de-provisioned device is exactly
  // the one that most needs its lights to come on by itself.
  //
  // How depends on how the device went down:
  //  - warm (OTA, a crash, a watchdog): the power never left, so the last state
  //    the user chose is still the truth. Restore it and hold it against the
  //    schedule — a firmware update at 15:00 must not turn the lights off just
  //    because a rule says 06:00–18:00 → OFF.
  //  - cold (power-on, brownout): unchanged. Defaults, then the baked-in
  //    schedule, which is the user's explicit word on what a power cut means.
  //    Switching a heater back on hours later by itself is not something to do
  //    without being asked.
  // Nothing has been published yet, so after a warm restart the app never sees
  // the defaults above: the first state it hears is the restored one.
  const esp_reset_reason_t reset = esp_reset_reason();
  const bool warm = isWarmReset(reset);
  Serial.printf("[nexora] reset: %s (%s)\n", resetReasonName(reset), warm ? "warm" : "cold");
  {
    Preferences prefs;
    if (prefs.begin(NVS_STATE_NS, true)) {
      _savedStates = prefs.getString(NVS_STATE_KEY, "");
      prefs.end();
    }
  }
  bool restored = false;
  if (warm) {
    if (s_restoreGuard == RESTORE_GUARD_MAGIC && reset != ESP_RST_SW) {
      Serial.println("[nexora] reset right after the last state restore — leaving outputs at defaults");
    } else {
      s_restoreGuard = RESTORE_GUARD_MAGIC;
      restoreStates();
      restored = true;
    }
  }
  if (!restored) s_restoreGuard = 0;
#if NEXORA_WITH_SCHEDULE
  if (_schedule) _schedule->applyAtBoot();
#endif
  // The output registers now hold the restored (or default) levels; hand the
  // latched pads back to them. Normally the same level, so the relay never
  // moves. A pin the new firmware no longer drives is released too — it then
  // does whatever this sketch configured it for. Not gated on `warm`: a
  // brownout during the reboot (Wi-Fi start-up is a classic cause) is cold, and
  // if the holds outlived it, skipping this would leave those relays deaf to
  // every command until a power cycle. Releasing a pad that isn't held is a
  // no-op, so a stale record costs nothing.
  //
  // Except while awaiting settings (the generic image's first boot after an
  // update from a compiled sketch): nothing is registered yet, so releasing
  // the pads would drop every relay until the settings arrive a moment later.
  // They stay latched, and the record with them, for the boot that has them.
  if (!awaitingSettings()) {
    if (s_heldMagic == HELD_PINS_MAGIC) {
      for (int pin = 0; pin < 64; pin++) {
        if (s_heldPins & (1ULL << pin)) gpio_hold_dis((gpio_num_t)pin);
      }
    }
    s_heldMagic = 0;
  }
  // Not restored: the outputs are now at defaults plus whatever the schedule
  // drove, so NVS must say so. Otherwise an OTA before the next command would
  // "restore" the state from before the power cut.
  if (!restored) persistStates();

  // ── Resolve credentials (NVS from BLE provisioning > compiled-in opts) ──────
  // All five fields are loaded here; NVS wins when present (set by NexoraBLEProv).
  // WiFi creds and device identity survive OTA reflashes because NVS is on its
  // own flash partition — so re-provisioning is only ever needed once per device.
  {
    Preferences prefs;
    prefs.begin(NVS_NS, true); // read-only
    _wifiSsid   = prefs.getString(NVS_SSID,      "");
    _wifiPass   = prefs.getString(NVS_PASS,      "");
    _deviceId   = prefs.getString(NVS_DEVICE_ID, "");
    _userId     = prefs.getString(NVS_MQTT_USER, "");
    _mqttSecret = prefs.getString(NVS_MQTT_PASS, "");
    _lanKey     = prefs.getString(NVS_LAN_KEY,   "");
    _broker     = prefs.getString(NVS_BROKER,    "");
    String portStr = prefs.getString(NVS_MPORT,  "");
    if (portStr.length() > 0) _mqttPort = (uint16_t)portStr.toInt();
    prefs.end();
  }
  // A device login built into the firmware ("<home>.<device>") replaces the
  // owner's login that an older setup stored: that's how devices are moved
  // to their own login (backend devices/migrate.rs). Saved, so it sticks.
  if (_opts.userId && strchr(_opts.userId, '.') && _opts.mqttSecret && *_opts.mqttSecret
      && _userId.indexOf('.') < 0) {
    Serial.println("[nexora] moving to this device's own login");
    _userId = _opts.userId;
    _mqttSecret = _opts.mqttSecret;
    _lanKey = (_opts.lanKey && *_opts.lanKey) ? _opts.lanKey : "";
    Preferences prefs;
    prefs.begin(NVS_NS, false);
    prefs.putString(NVS_MQTT_USER, _userId);
    prefs.putString(NVS_MQTT_PASS, _mqttSecret);
    if (_lanKey.length() > 0) prefs.putString(NVS_LAN_KEY, _lanKey);
    prefs.end();
  }
  // Fall back to compiled-in opts for any field not in NVS.
  if (_wifiSsid.length()   == 0 && _opts.wifiSsid   && *_opts.wifiSsid)   _wifiSsid   = _opts.wifiSsid;
  if (_wifiPass.length()   == 0 && _opts.wifiPass   && *_opts.wifiPass)   _wifiPass   = _opts.wifiPass;
  if (_deviceId.length()   == 0 && _opts.deviceId   && *_opts.deviceId)   _deviceId   = _opts.deviceId;
  if (_userId.length()     == 0 && _opts.userId     && *_opts.userId)     _userId     = _opts.userId;
  if (_mqttSecret.length() == 0 && _opts.mqttSecret && *_opts.mqttSecret) _mqttSecret = _opts.mqttSecret;
  if (_broker.length()     == 0 && _opts.broker     && *_opts.broker)     _broker     = _opts.broker;
  if (_mqttPort            == 0) _mqttPort = _opts.mqttPort;
  if (_lanKey.length()     == 0 && _opts.lanKey     && *_opts.lanKey)     _lanKey     = _opts.lanKey;
  // "<home id>.<device id>" is a device's own login; a bare id is the home's.
  int dot = _userId.indexOf('.');
  _homeId = dot > 0 ? _userId.substring(0, dot) : _userId;
  if (_lanKey.length() == 0) _lanKey = _mqttSecret;  // older devices
  loadDeviceKey();

  if (_wifiSsid.length() > 0)
    Serial.printf("[nexora] WiFi: %s\n", _wifiSsid.c_str());
  if (_broker.length() > 0)
    Serial.printf("[nexora] broker: %s:%u  device=%s\n", _broker.c_str(), _mqttPort, _deviceId.c_str());

  if (_wifiSsid.length() == 0 || _deviceId.length() == 0 || _broker.length() == 0) {
    // Missing WiFi, device identity, or broker — enter BLE provisioning mode so the
    // operator can push all credentials via the Nexora Provision page.
    // NexoraBLEProv saves to NVS and calls ESP.restart(); this never returns.
    Serial.println("[nexora] credentials incomplete — entering BLE provisioning mode");
    String name = bleName();
    Serial.printf("[nexora] BLE name: %s\n", name.c_str());
    setLed(true); // solid ON while waiting for BLE provisioning
    NexoraBLEProv prov(name);
    prov.run();
    return; // unreachable — run() calls ESP.restart()
  }

  // Infer TLS from the resolved port (standard MQTT convention: 8883 = MQTTS, 1883 = plain).
  // Falls back to compiled-in opts only for non-standard ports so that BLE-provisioned
  // devices automatically use the right transport without a separate TLS characteristic.
  bool useTls = (_mqttPort == 8883) ? true
              : (_mqttPort == 1883) ? false
              : _opts.mqttTls;

  if (useTls) {
    if (_opts.caCert) _net.setCACert(_opts.caCert);
    else { Serial.println("[nexora] WARNING: no CA cert — TLS not validated (dev only)"); _net.setInsecure(); }
    _client.setClient(_net);
  } else {
    Serial.println("[nexora] MQTT: plain (no TLS)");
    _client.setClient(_netPlain);
  }

  _client.setServer(_broker.c_str(), _mqttPort);
  _client.setCallback(mqttTrampoline);
  // Settings documents run to a few KB (the server caps them at 3 KB).
#if NEXORA_WITH_BRIDGE
  _client.setBufferSize(_bridge ? 8192 : _settingsEnabled ? 4096 : 1024);
#else
  _client.setBufferSize(_settingsEnabled ? 4096 : 1024);
#endif

  _ota = new NexoraOTA(*this);
#if NEXORA_WITH_PRESENCE
  _presence = new NexoraPresence(*this);
#endif

  _wifiDownMs = millis(); // start WiFi-down timer from boot
  startWifi(); // non-blocking; loop() drives the rest
}

void NexoraDevice::loop() {
  updateStatusLed();

  // Ahead of the Wi-Fi gate: checkpointing the clock is the one thing that has
  // to keep happening while the link is down, since that checkpoint is what the
  // next cold boot reads.
#if NEXORA_WITH_SCHEDULE
  if (_schedule) _schedule->loop();
#endif
  // Survived long enough after a restore that it was not the restore crashing us.
  if (s_restoreGuard && millis() >= NEXORA_RESTORE_GUARD_MS) s_restoreGuard = 0;
  // Same reasoning: a state changed by a LAN command or a startup rule while
  // the router is down still has to survive the next restart.
  if (_statesDirty && millis() - _statesDirtyMs >= NEXORA_STATE_PERSIST_DELAY_MS) persistStates();

  // Wi-Fi gate — everything downstream needs the link. Non-blocking so a bare
  // board (or a flaky network) keeps running, blinking, and logging.
  // Re-provisioning over BLE must work with Wi-Fi down too: that's when it's
  // needed (the network changed), and Easy Connect takes the radio off Wi-Fi.
  if (_bleFallbackActive && _bleProv && _bleProv->poll()) restart(500);
  if (WiFi.status() != WL_CONNECTED) {
    if (_wifiUp) { _wifiUp = false; _wifiDownMs = millis(); Serial.println("[nexora] WiFi lost"); }
    uint32_t now = millis();
    if (now - _lastWifiLogMs > 5000) {
      _lastWifiLogMs = now;
      Serial.printf("[nexora] WiFi connecting to %s ...\n", _wifiSsid.c_str());
    }
    if (!_bleFallbackActive && now - _wifiDownMs >= WIFI_DOWN_BLE_THRESHOLD_MS) {
      startBleFallback();
    }
    return;
  }
  if (!_wifiUp) onWifiConnected();

  if (!_client.connected()) reconnect();
  _client.loop();
  flushOutbox();
#if NEXORA_WITH_BRIDGE
  if (_bridge) _bridge->loop();
#endif
#if NEXORA_WITH_LAN
  if (_lan) _lan->loop();
#endif
#if NEXORA_WITH_PRESENCE
  if (_presence && _client.connected()) _presence->loop();
#endif

  uint32_t now = millis();
  if (now - _lastSensorMs >= _opts.sensorIntervalMs) {
    _lastSensorMs = now;
    readSensors();
  }
  if (_client.connected() && now - _lastHealthMs >= NEXORA_HEALTH_INTERVAL_MS) {
    _lastHealthMs = now;
    publishHealth();
  }
}

// The name the device advertises while it waits for Wi-Fi: "Nexora DDEEFF"
// for MAC AA:BB:CC:DD:EE:FF. Short enough to fit in the advertisement next to
// the service UUID, and unique per unit: the factory registers the MAC as the
// unit's serial, and the setup page connects only to this name.
// getEfuseMac() packs the MAC's first byte lowest, so its low 3 bytes are the
// vendor prefix every board of a batch shares; the last 3 are the high ones.
String NexoraDevice::bleName() {
  const uint64_t mac = ESP.getEfuseMac();
  char name[14];
  snprintf(name, sizeof(name), "Nexora %02X%02X%02X",
           (unsigned)((mac >> 24) & 0xFF), (unsigned)((mac >> 32) & 0xFF), (unsigned)((mac >> 40) & 0xFF));
  return String(name);
}

void NexoraDevice::startBleFallback() {
  String name = bleName();
  Serial.printf("[nexora] BLE fallback: advertising as '%s' — re-provision via app\n", name.c_str());
  if (!_bleProv) _bleProv = new NexoraBLEProv(name);
  _bleProv->begin();
  _bleFallbackActive = true;
}

void NexoraDevice::startWifi() {
  Serial.printf("[nexora] WiFi begin: %s\n", _wifiSsid.c_str());
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(_wifiSsid.c_str(), _wifiPass.c_str());
}

void NexoraDevice::onWifiConnected() {
  _wifiUp = true;
  Serial.printf("[nexora] WiFi up: %s\n", WiFi.localIP().toString().c_str());
  syncTime();

#if NEXORA_WITH_LAN
  // Start local LAN control if enabled
  if (_lan) {
    // Build caps string from registered components
    String caps;
    bool hasToggle = false, hasSensor = false, hasAc = false, hasTv = false, hasDimmer = false, hasRgb = false;
    for (size_t i = 0; i < _count; i++) {
      switch (_components[i].type) {
        case ComponentType::Toggle: hasToggle = true; break;
        case ComponentType::Sensor:
        case ComponentType::Gauge:  hasSensor = true; break;
        case ComponentType::AC:     hasAc = true; break;
        case ComponentType::TV:     hasTv = true; break;
        case ComponentType::Dimmer: hasDimmer = true; break;
        case ComponentType::Rgb:    hasRgb = true; break;
      }
    }
    if (hasToggle) caps += "toggle,";
    if (hasSensor) caps += "sensor,";
    if (hasAc)     caps += "ac,";
    if (hasTv)     caps += "tv,";
    if (hasDimmer) caps += "dimmer,";
    if (hasRgb)    caps += "rgb,";
    if (caps.endsWith(",")) caps.remove(caps.length() - 1);

    _lan->begin(_deviceId, _homeId, _lanKey, _opts.fwVersion, caps.c_str());
  }
#endif
}

// Correct wall-clock time is required for TLS certificate validity checks and
// for the OTA manifest expiry.
void NexoraDevice::syncTime() {
  const time_t baseline = time(nullptr);
  const uint32_t startedMs = millis();
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  // configTime() sets TZ to UTC; put ours back before anything reads local time.
#if NEXORA_WITH_SCHEDULE
  if (_schedule) _schedule->applyTimezone();
#endif

  Serial.print("[nexora] syncing time");

  // Wait on SNTP's own status, not on the clock merely *looking* plausible.
  // A clock restored from NVS is already past the validity threshold, so a
  // value-based test returns instantly and hands the schedule a stale estimate
  // labelled as authoritative — which is exactly the bug this replaced.
  bool synced = false;
  for (int i = 0; i < 40 && !synced; i++) {
    delay(250);
    Serial.print('.');
    synced = timeIsSynced(baseline, startedMs);
  }

  time_t now = time(nullptr);
  Serial.printf("\n[nexora] time: %ld%s\n", (long)now, synced ? "" : "  (NTP did not answer)");

  // Only a real sync may correct the startup states; a stale restored clock
  // must keep its "restored" standing so a later sync can still fix it.
#if NEXORA_WITH_SCHEDULE
  if (_schedule && synced) _schedule->onTimeSynced();
#else
  (void)synced;
#endif
}

void NexoraDevice::reconnect() {
  uint32_t now = millis();
  if (_lastReconnectMs && now - _lastReconnectMs < _opts.reconnectDelayMs) return;
  _lastReconnectMs = now;

  Serial.printf("[nexora] MQTT connecting to %s:%u as device=%s user=%s...\n",
                _broker.c_str(), _mqttPort, _deviceId.c_str(), _userId.c_str());
  // Last will: if the connection drops without a clean disconnect (power cut,
  // crash, Wi-Fi gone) the broker publishes a retained "offline" for us, so
  // the backend sees the outage right away instead of after a ping timeout.
  String willTopic = topic("status");
  if (_client.connect(_deviceId.c_str(), _userId.c_str(), _mqttSecret.c_str(),
                      willTopic.c_str(), 0, true, "offline")) {
    Serial.println("connected");
    _mqttFailCount = 0;
    if (_bleFallbackActive && _bleProv) {
      _bleProv->stop();
      _bleFallbackActive = false;
    }
    subscribeAll();
    // Our key for sealing new logins; the server keeps the first it gets.
    // A generic image still on the owner's login sends it too: that is how
    // it is moved to its own (the server seals one for it on keys/new).
    if (_userId.indexOf('.') > 0 || _settingsEnabled) _client.publish(topic("keys").c_str(), _devKeyHex.c_str(), false);
    // Report identity/version (retained so the dashboard always knows the build).
    _client.publish(topic("fw").c_str(), _opts.fwVersion, true);
    _client.publish(topic("status").c_str(), "online", true);
    // Which settings this device runs, so the server knows they arrived.
    if (_settingsEnabled) _client.publish(topic("settings/applied").c_str(), _settingsRev.c_str(), true);
    // Anything driven while the broker was unreachable — a startup rule, a LAN
    // command, a button — is invisible to the app until we say so.
    republishStates();
    // The debug panel's first line: what's running and why it last restarted.
    publishSystemInfo();
    publishHealth();
    _lastHealthMs = millis();
    // Which update-signing keys this firmware trusts, so the server knows when
    // an old one can be retired (backend/src/ota/signing.rs). Retained.
    if (_ota) _client.publish(topic("ota/keys").c_str(), _ota->trustedKeyIds().c_str(), true);
  } else {
    int rc = _client.state();
    Serial.printf("failed rc=%d\n", rc);
    // Refused (4 bad credentials, 5 not authorized): our login may have been
    // replaced while we were offline. Fetch the new one if there is one.
    if ((rc == 4 || rc == 5) && _userId.indexOf('.') > 0) fetchNewLogin();
    _mqttFailCount++;
    if (!_bleFallbackActive && _mqttFailCount >= MQTT_FAIL_BLE_THRESHOLD) {
      startBleFallback();
    }
  }
}

void NexoraDevice::subscribeAll() {
  _client.subscribe(topic("ping").c_str());
  _client.subscribe(topic("ota/cmd").c_str());
  _client.subscribe(topic("nvs_clear").c_str());
  if (_userId.indexOf('.') > 0 || _settingsEnabled) _client.subscribe(topic("keys/new").c_str());
  _client.subscribe(topic("debug").c_str());
#if NEXORA_WITH_PRESENCE
  _client.subscribe(topic("presence/cfg").c_str());
  _client.subscribe(topic("presence/now").c_str());
#endif
  if (_settingsEnabled) _client.subscribe(topic("settings").c_str());
#if NEXORA_WITH_BRIDGE
  if (_bridge) _bridge->subscribe();
#endif
  for (size_t i = 0; i < _count; i++) {
    const Component& c = _components[i];
    switch (c.type) {
      case ComponentType::Toggle:
      case ComponentType::Dimmer:
      case ComponentType::Rgb:
        _client.subscribe(topic(c.key + "_cmd").c_str());
        break;
      case ComponentType::AC:
        _client.subscribe(topic(c.key + "/ac_cmd").c_str());
        break;
      case ComponentType::TV:
        _client.subscribe(topic(c.key + "/power_cmd").c_str());
        _client.subscribe(topic(c.key + "/volume_cmd").c_str());
        _client.subscribe(topic(c.key + "/app_cmd").c_str());
        break;
      default: break; // sensors/gauges are publish-only
    }
  }
}

// ── Diagnostics ───────────────────────────────────────────────────────────────

void NexoraDevice::publishLog(const String& msg) {
  Serial.printf("[log] %s\n", msg.c_str());
  if (_client.connected()) _client.publish(topic("log").c_str(), msg.c_str(), false);
}

// Cross-task publishing. Entries are capped so a task posting while the broker
// is unreachable can't eat the heap; the newest state matters most.
static const size_t OUTBOX_MAX = 16;

void NexoraDevice::postState(const String& key, const String& value, bool retain) {
  if (!_outboxLock) return;
  xSemaphoreTake(_outboxLock, portMAX_DELAY);
  if (_outbox.size() >= OUTBOX_MAX) _outbox.erase(_outbox.begin());
  _outbox.push_back({ key, value, retain, false });
  xSemaphoreGive(_outboxLock);
}

void NexoraDevice::postLog(const String& msg) {
  Serial.printf("[log] %s\n", msg.c_str());
  if (!_outboxLock) return;
  xSemaphoreTake(_outboxLock, portMAX_DELAY);
  if (_outbox.size() >= OUTBOX_MAX) _outbox.erase(_outbox.begin());
  _outbox.push_back({ String(), msg, false, true });
  xSemaphoreGive(_outboxLock);
}

void NexoraDevice::flushOutbox() {
  if (!_outboxLock || !_client.connected()) return; // keep them for after reconnect
  std::vector<Outgoing> batch;
  xSemaphoreTake(_outboxLock, portMAX_DELAY);
  batch.swap(_outbox);
  xSemaphoreGive(_outboxLock);
  for (const Outgoing& o : batch) {
    if (o.log) _client.publish(topic("log").c_str(), o.value.c_str(), false);
    else       publishState(o.key, o.value, o.retain);
  }
}

static const char* resetReasonName(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON:   return "power-on";
    case ESP_RST_EXT:       return "reset pin";
    case ESP_RST_SW:        return "software restart";
    case ESP_RST_PANIC:     return "crash";
    case ESP_RST_INT_WDT:   return "interrupt watchdog";
    case ESP_RST_TASK_WDT:  return "task watchdog";
    case ESP_RST_WDT:       return "watchdog";
    case ESP_RST_DEEPSLEEP: return "deep-sleep wake";
    case ESP_RST_BROWNOUT:  return "brownout";
    case ESP_RST_SDIO:      return "SDIO";
    default:                return "unknown";
  }
}

// The optional modules compiled into this image, e.g. "lan,presence".
static const char* nexoraFeatureList() {
  static const char list[] = ""
#if NEXORA_WITH_BRIDGE
      ",bridge"
#endif
#if NEXORA_WITH_LAN
      ",lan"
#endif
#if NEXORA_WITH_PRESENCE
      ",presence"
#endif
#if NEXORA_WITH_SCHEDULE
      ",schedule"
#endif
      ;
  return list[0] ? list + 1 : "core only";
}

void NexoraDevice::publishSystemInfo() {
  unsigned long up = millis() / 1000;
  char line[256];
  snprintf(line, sizeof(line),
           "fw %s (%s: %s) | %s | up %luh%02lum%02lus | heap %u KB free (min %u KB) | "
           "WiFi %d dBm ch %d | IP %s | last reset: %s",
           _opts.fwVersion, NEXORA_TIER, nexoraFeatureList(), ESP.getChipModel(), up / 3600, (up / 60) % 60, up % 60,
           (unsigned)(ESP.getFreeHeap() / 1024), (unsigned)(ESP.getMinFreeHeap() / 1024),
           (int)WiFi.RSSI(), (int)WiFi.channel(), WiFi.localIP().toString().c_str(),
           resetReasonName(esp_reset_reason()));
  publishLog(line);
}

void NexoraDevice::publishHealth() {
  if (!_client.connected()) return;
  char json[160];
  snprintf(json, sizeof(json),
           "{\"rssi\":%d,\"uptime\":%lu,\"heap\":%u,\"min_heap\":%u,\"reset\":\"%s\"}",
           (int)WiFi.RSSI(), (unsigned long)(millis() / 1000),
           (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getMinFreeHeap(),
           resetReasonName(esp_reset_reason()));
  _client.publish(topic("health").c_str(), json, false);
}

// ── Inbound messages ──────────────────────────────────────────────────────────

void NexoraDevice::onMqttMessage(char* rawTopic, uint8_t* payload, unsigned int length) {
  String t(rawTopic);
  String msg; msg.reserve(length);
  for (unsigned int i = 0; i < length; i++) msg += (char)payload[i];

  String prefix = base() + "/";
  if (!t.startsWith(prefix)) return;
  String suffix = t.substring(prefix.length());

  if (suffix == "ping") { _client.publish(topic("pong").c_str(), "1", false); return; }
  if (suffix == "ota/cmd") { if (_ota) _ota->handleCommand(msg); return; }
  if (suffix == "debug") { publishSystemInfo(); return; }
  if (suffix == "restart") {
    // From the devices page. Not retained, so a reconnect can't replay it.
    Serial.println("[nexora] restart requested");
    publishLog("restarting on request");
    restart();
    return;
  }
#if NEXORA_WITH_BRIDGE
  if (suffix == "bridge/req") { if (_bridge) _bridge->onRequest(msg); return; }
#else
  if (suffix == "bridge/req") return;
#endif
#if NEXORA_WITH_PRESENCE
  if (suffix == "presence/cfg") { if (_presence) _presence->configure(msg); return; }
  if (suffix == "presence/now") { if (_presence) _presence->sweepNow(); return; }
#else
  if (suffix == "presence/cfg" || suffix == "presence/now") return;
#endif
  if (suffix == "keys/new") { if (msg.length() > 0) applyNewLogin(msg); return; }
  if (suffix == "settings") { onSettings(msg); return; }
  if (suffix == "nvs_clear") {
    // Empty: the server clearing the retained wipe (the device was set up
    // again). Only "1" means wipe.
    if (msg.length() == 0) return;
    Serial.println("[nexora] nvs_clear received — erasing credentials and restarting");
    Preferences prefs;
    prefs.begin(NVS_NS, false);
    prefs.clear();
    prefs.end();
    // The next home sends its own settings; these were this one's.
    clearSettings();
    restart(500);
    return;
  }

  handleCommand(suffix, msg);
}

void NexoraDevice::handleCommand(const String& suffix, const String& msg) {
  for (size_t i = 0; i < _count; i++) {
    const Component& c = _components[i];

    bool simple = c.type == ComponentType::Toggle
               || c.type == ComponentType::Dimmer
               || c.type == ComponentType::Rgb;

    if ((simple && suffix == c.key + "_cmd") ||
        (c.type == ComponentType::AC && suffix == c.key + "/ac_cmd")) {
      // A command outranks any baked-in startup rule from here on: the schedule
      // will not re-apply over a component the user has actually touched.
      _userCommanded[i] = true;
      actuate(c, i, msg);
      return;
    }

    if (c.type == ComponentType::TV) {
      const char* kind = nullptr;
      if      (suffix == c.key + "/power_cmd")  kind = "power";
      else if (suffix == c.key + "/volume_cmd") kind = "volume";
      else if (suffix == c.key + "/app_cmd")    kind = "app";
      if (kind) {
        _userCommanded[i] = true;
        if (c.tv) c.tv(TvCommand{ String(kind), msg });
        publishState(c.key + "/" + kind, msg); // echo
        return;
      }
    }
  }
}

// Parse the whole-AC-state JSON the app and the startup rules both speak.
static bool parseAcState(const String& json, AcState& s) {
  JsonDocument doc;
  if (deserializeJson(doc, json)) return false;
  s.power = (const char*)(doc["power"] | "OFF");
  s.temp  = doc["temp"] | 22;
  s.mode  = (const char*)(doc["mode"] | "Cool");
  s.fan   = (const char*)(doc["fan"] | "Auto");
  s.swing = (const char*)(doc["swing"] | "Off");
  return true;
}

static String acStateJson(const AcState& s) {
  JsonDocument doc;
  doc["power"] = s.power;
  doc["temp"]  = s.temp;
  doc["mode"]  = s.mode;
  doc["fan"]   = s.fan;
  doc["swing"] = s.swing;
  String out;
  serializeJson(doc, out);
  return out;
}

bool NexoraDevice::actuate(const Component& c, size_t idx, const String& value) {
  switch (c.type) {
    case ComponentType::Toggle: {
      bool on = (value == "ON");
      digitalWrite(c.pin, (on != c.activeLow) ? HIGH : LOW);
      setLastState(idx, on ? "ON" : "OFF");
      publishState(c.key, _lastState[idx]); // echo for the app
      return true;
    }

    case ComponentType::Dimmer: {
      int pct = constrain(value.toInt(), 0, 100);
      analogWrite(c.pin, map(pct, 0, 100, 0, 255));
      setLastState(idx, String(pct));
      publishState(c.key, _lastState[idx]); // echo for the app
      return true;
    }

    case ComponentType::Rgb: {
      // value is "#RRGGBB"
      long hex = strtol(value.c_str() + (value.startsWith("#") ? 1 : 0), nullptr, 16);
      analogWrite(c.pin,  (hex >> 16) & 0xFF);
      analogWrite(c.pinG, (hex >> 8)  & 0xFF);
      analogWrite(c.pinB, hex & 0xFF);
      // Stored normalised, so a saved entry is bounded whatever the payload was.
      char norm[8];
      snprintf(norm, sizeof(norm), "#%06lx", (unsigned long)(hex & 0xFFFFFF));
      setLastState(idx, norm);
      publishState(c.key, value); // echo for the app
      return true;
    }

    case ComponentType::AC: {
      // Whole AC state arrives as one JSON message → one IR frame (one beep).
      AcState s;
      if (!parseAcState(value, s)) return false;
      // Re-serialised from the parsed state rather than kept raw: the payload
      // may carry any extra fields up to the MQTT buffer size, and this is what
      // goes into NVS.
      setLastState(idx, acStateJson(s));
      if (c.ac) c.ac(s);   // user-supplied IR transmission
      echoAc(c, s);        // echo individual state topics for the app
      return true;
    }

    default:
      return false; // sensors publish, TVs are stateless commands
  }
}

int NexoraDevice::indexOf(const String& key) const {
  for (size_t i = 0; i < _count; i++) {
    if (_components[i].key == key) return (int)i;
  }
  return -1;
}

bool NexoraDevice::applyState(const String& key, const String& value) {
  int idx = indexOf(key);
  if (idx < 0) return false;
  return actuate(_components[idx], (size_t)idx, value);
}

bool NexoraDevice::userCommanded(const String& key) const {
  int idx = indexOf(key);
  return idx >= 0 && _userCommanded[idx];
}

bool NexoraDevice::restoredAtBoot(const String& key) const {
  int idx = indexOf(key);
  return idx >= 0 && _restored[idx];
}

// ── State persistence ─────────────────────────────────────────────────────────

void NexoraDevice::setLastState(size_t idx, const String& value) {
  if (_lastState[idx] == value) return;
  _lastState[idx] = value;
  _statesDirty = true;
  _statesDirtyMs = millis();
}

void NexoraDevice::restoreStates() {
  // No entry at all: this device has never saved state — the first boot after
  // upgrading from firmware that did not. Nothing to restore and nothing to
  // hold, so the schedule applies as it used to. ("{}" is different: saved,
  // with nothing driven since the last cold boot.)
  if (_savedStates.length() == 0) return;

  JsonDocument doc;
  if (deserializeJson(doc, _savedStates)) {
    Serial.println("[nexora] saved state unreadable; ignoring");
    return;
  }
  JsonObjectConst saved = doc.as<JsonObjectConst>();

  for (size_t i = 0; i < _count; i++) {
    const Component& c = _components[i];
    if (!persistsState(c.type)) continue;
    // Held whether or not there is a value to put back. A component missing
    // from the save was never driven since the last cold boot, so its default
    // *is* its last state — and a warm restart must not let a startup rule
    // change it any more than one that was driven.
    _restored[i] = true;

    JsonObjectConst entry = saved[c.key];
    if (entry.isNull()) continue;
    // A rebuilt sketch can reuse a key for a different kind of component, and
    // "ON" means nothing to a dimmer. Same type or nothing.
    if ((entry["t"] | -1) != (int)c.type) continue;
    String value = entry["v"] | "";
    if (value.length() == 0) continue;

    if (c.type == ComponentType::AC) {
      // Memory only, never an IR frame: across a warm restart the AC unit kept
      // its own state, and re-sending it would just beep.
      _lastState[i] = value;
    } else if (!actuate(c, i, value)) {
      continue;
    }
    Serial.printf("[nexora] restored %s = %s\n", c.key.c_str(), value.c_str());
  }
}

// ── Device logins ─────────────────────────────────────────────────────────────

// In its own namespace, so nvs_clear (and setting the device up again) keeps
// it: the server holds the first key it was sent.
static constexpr const char* NVS_KEY_NS = "nexora_k";

static String toHex(const uint8_t* b, size_t n) {
  static const char* digits = "0123456789abcdef";
  String s; s.reserve(n * 2);
  for (size_t i = 0; i < n; i++) { s += digits[b[i] >> 4]; s += digits[b[i] & 15]; }
  return s;
}

static bool fromHex(const char* s, std::vector<uint8_t>& out) {
  size_t n = strlen(s);
  if (n % 2) return false;
  out.resize(n / 2);
  for (size_t i = 0; i < n / 2; i++) {
    char pair[3] = { s[2 * i], s[2 * i + 1], 0 };
    char* end = nullptr;
    out[i] = (uint8_t)strtoul(pair, &end, 16);
    if (end != pair + 2) return false;
  }
  return true;
}

void NexoraDevice::loadDeviceKey() {
  Preferences prefs;
  prefs.begin(NVS_KEY_NS, false);
  if (prefs.getBytes("k", _devKey, sizeof(_devKey)) != sizeof(_devKey)) {
    esp_fill_random(_devKey, sizeof(_devKey));
    prefs.putBytes("k", _devKey, sizeof(_devKey));
  }
  prefs.end();
  _devKeyHex = toHex(_devKey, sizeof(_devKey));
}

// {"n": nonce, "c": ciphertext + tag} (hex), AES-256-GCM with our key, bound
// to our device id; inside, {"user", "secret", "lan_key"}. Saves the new login
// and restarts with it. False if it isn't for us or is already ours.
bool NexoraDevice::applyNewLogin(const String& sealed) {
  JsonDocument outer;
  if (deserializeJson(outer, sealed)) return false;
  std::vector<uint8_t> nonce, data;
  if (!fromHex(outer["n"] | "", nonce) || nonce.size() != 12) return false;
  if (!fromHex(outer["c"] | "", data) || data.size() <= 16) return false;
  size_t len = data.size() - 16;
  std::vector<uint8_t> plain(len + 1, 0);
  mbedtls_gcm_context gcm;
  mbedtls_gcm_init(&gcm);
  int rc = mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, _devKey, 256);
  if (rc == 0) {
    rc = mbedtls_gcm_auth_decrypt(&gcm, len, nonce.data(), nonce.size(),
                                  (const uint8_t*)_deviceId.c_str(), _deviceId.length(),
                                  data.data() + len, 16, data.data(), plain.data());
  }
  mbedtls_gcm_free(&gcm);
  if (rc != 0) {
    Serial.println("[nexora] new login: can't open it (not sealed for this device)");
    return false;
  }
  JsonDocument inner;
  if (deserializeJson(inner, (const char*)plain.data())) return false;
  String user = inner["user"] | "", secret = inner["secret"] | "", lanKey = inner["lan_key"] | "";
  if (user.length() == 0 || secret.length() == 0) return false;
  if (user == _userId && secret == _mqttSecret && lanKey == _lanKey) return false;
  Preferences prefs;
  prefs.begin(NVS_NS, false);
  prefs.putString(NVS_MQTT_USER, user);
  prefs.putString(NVS_MQTT_PASS, secret);
  if (lanKey.length() > 0) prefs.putString(NVS_LAN_KEY, lanKey);
  prefs.end();
  Serial.println("[nexora] new login saved — restarting with it");
  restart(500);
  return true;
}

// Logs in with our (older) secret as "<user>~rekey", which may only read
// keys/new, and waits briefly for a new login sealed for us.
void NexoraDevice::fetchNewLogin() {
  String user = _userId + "~rekey";
  String id = _deviceId + "~rekey";
  if (!_client.connect(id.c_str(), user.c_str(), _mqttSecret.c_str())) return;
  Serial.println("[nexora] login refused; looking for a new one");
  _client.subscribe(topic("keys/new").c_str());
  // Short: buttons and LAN control wait while we do. The broker sends a kept
  // login right after the subscribe, so this is plenty.
  uint32_t start = millis();
  while (_client.connected() && millis() - start < 1500) {
    _client.loop();  // a new login restarts us from onMqttMessage
    delay(50);
  }
  _client.disconnect();
}

void NexoraDevice::restart(uint32_t settleMs) {
  // A warm restart comes back to the saved state, so flush a pending save.
  persistStates();
  delay(settleMs);

  // Latch the relays last, after the settle delay, so nothing can drive them
  // in between. Toggles only: a PWM pin held mid-cycle would freeze fully on
  // or fully off, which is worse than the dip it would be saving.
  // Awaiting settings, the pads the previous firmware latched are still held
  // (see begin()): pass the record on, or the boot that registers them would
  // never release them.
  uint64_t held = (awaitingSettings() && s_heldMagic == HELD_PINS_MAGIC) ? s_heldPins : 0;
  for (size_t i = 0; i < _count; i++) {
    const Component& c = _components[i];
    if (c.type != ComponentType::Toggle) continue;
    if (gpio_hold_en((gpio_num_t)c.pin) == ESP_OK) held |= 1ULL << c.pin;
    else Serial.printf("[nexora] pin %u can't be held across the restart\n", c.pin);
  }
  s_heldPins = held;
  s_heldMagic = HELD_PINS_MAGIC;
  ESP.restart();
}

void NexoraDevice::persistStates() {
  _statesDirty = false;
  // Nothing registered yet: the saved state belongs to the components the
  // settings will bring, and must survive the restart into them.
  if (awaitingSettings()) return;

  JsonDocument doc;
  for (size_t i = 0; i < _count; i++) {
    const Component& c = _components[i];
    if (!persistsState(c.type) || _lastState[i].length() == 0) continue;
    JsonObject entry = doc[c.key].to<JsonObject>();
    entry["t"] = (int)c.type;
    entry["v"] = _lastState[i];
  }
  // Nothing driven (a cold boot with no schedule) is saved as "{}", not as a
  // missing key: the next warm restart then holds everything at its default
  // instead of mistaking this for a device that has never saved state.
  String out = "{}";
  if (!doc.isNull()) { out = ""; serializeJson(doc, out); }
  // The common case after a restore: the state just re-derived is the one NVS
  // already holds. Skip the write.
  if (out == _savedStates) return;

  Preferences prefs;
  if (!prefs.begin(NVS_STATE_NS, false)) {
    Serial.println("[nexora] state not saved: NVS unavailable");
    return;
  }
  bool ok = prefs.putString(NVS_STATE_KEY, out) == out.length();
  prefs.end();
  if (!ok) {
    // Leave _savedStates as it was, so the next change (or flush) tries again
    // instead of believing NVS holds this.
    Serial.printf("[nexora] state not saved: NVS write failed (%u bytes)\n", (unsigned)out.length());
    return;
  }
  _savedStates = out;
}

void NexoraDevice::republishStates() {
  for (size_t i = 0; i < _count; i++) {
    if (_lastState[i].length() == 0) continue;
    const Component& c = _components[i];
    if (c.type == ComponentType::AC) {
      AcState s;
      if (parseAcState(_lastState[i], s)) echoAc(c, s);
    } else {
      publishState(c.key, _lastState[i]);
    }
  }
}

void NexoraDevice::echoAc(const Component& c, const AcState& s) {
  publishState(c.key + "/power", s.power);
  publishState(c.key + "/temp",  String(s.temp));
  publishState(c.key + "/mode",  s.mode);
  publishState(c.key + "/fan",   s.fan);
  publishState(c.key + "/swing", s.swing);
}

// ── Outbound state ──────────────────────────────────────────────────────────

void NexoraDevice::publishState(const String& key, const String& value, bool retain) {
  _client.publish(topic(key).c_str(), value.c_str(), retain);
#if NEXORA_WITH_LAN
  // Also notify local LAN clients
  if (_lan) _lan->broadcastState(key, value);
#endif
}

// ── Sensors ─────────────────────────────────────────────────────────────────

void NexoraDevice::readSensors() {
#ifdef NEXORA_HAS_SHTC3
  // Reset cached SHTC3 values so the first SHTC3 component in this cycle
  // triggers a fresh I2C read; subsequent components reuse the same data.
  s_shtc3Temp = NAN; s_shtc3Hum = NAN;
#endif
  for (size_t i = 0; i < _count; i++) {
    const Component& c = _components[i];
    if (c.type != ComponentType::Sensor && c.type != ComponentType::Gauge) continue;
    float v = readSensor(c);
    if (!isnan(v)) publishState(c.key, String(v, 2));
  }
}

float NexoraDevice::readSensor(const Component& c) {
  switch (c.sensor) {
    case SensorType::Analog:
      return (float)analogRead(c.pin);

    case SensorType::DHT11:
    case SensorType::DHT22: {
#ifdef NEXORA_HAS_DHT
      DHT dht(c.pin, c.sensor == SensorType::DHT22 ? DHT22 : DHT11);
      dht.begin();
      delay(5);
      return dht.readTemperature();
#else
      Serial.println("[nexora] DHT requested but DHT library not installed");
      return NAN;
#endif
    }

    case SensorType::DS18B20: {
#ifdef NEXORA_HAS_DS18B20
      OneWire ow(c.pin);
      DallasTemperature s(&ow);
      s.begin();
      s.requestTemperatures();
      return s.getTempCByIndex(0);
#else
      Serial.println("[nexora] DS18B20 requested but DallasTemperature not installed");
      return NAN;
#endif
    }

    case SensorType::SHTC3: {
#ifdef NEXORA_HAS_SHTC3
      // Refresh from sensor on the first SHTC3 component per cycle; reuse cache after.
      if (isnan(s_shtc3Temp) && isnan(s_shtc3Hum)) shtc3Refresh(c.sdaPin, c.sclPin);
      return c.shtc3Humidity ? s_shtc3Hum : s_shtc3Temp;
#else
      Serial.println("[nexora] SHTC3 requested but Adafruit_SHTC3 not installed");
      return NAN;
#endif
    }
  }
  return NAN;
}

// ── Status LED ────────────────────────────────────────────────────────────────

void NexoraDevice::setLed(bool on) {
  if (_opts.statusLedPin < 0) return;
  _ledOn = on;
  digitalWrite(_opts.statusLedPin, (on != _opts.statusLedActiveLow) ? HIGH : LOW);
}

// fast blink = connecting Wi-Fi · slow blink = Wi-Fi up, MQTT down · heartbeat = connected.
void NexoraDevice::updateStatusLed() {
  if (_opts.statusLedPin < 0) return;
  uint32_t now = millis();

  if (_client.connected()) {
    // Heartbeat: a brief flash every 2s — shows the loop is alive, not hung.
    bool on = (now % 2000) < 60;
    if (on != _ledOn) setLed(on);
    return;
  }

  uint32_t period = (WiFi.status() == WL_CONNECTED) ? 1000 : 200;
  if (now - _lastBlinkMs >= period) { _lastBlinkMs = now; setLed(!_ledOn); }
}

} // namespace nexora
