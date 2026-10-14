#include "NexoraDevice.h"
#include "NexoraOTA.h"
#include "NexoraBridge.h"
#include "NexoraLan.h"
#include <ArduinoJson.h>
#include <Preferences.h>
#include <time.h>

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

// PubSubClient takes a plain C callback, so route through a single instance.
// One NexoraDevice per sketch (the normal case).
static NexoraDevice* s_self = nullptr;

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

NexoraDevice::NexoraDevice(const DeviceOptions& opts)
    : _opts(opts) {
  // Defensive defaults: don't rely on in-class member initializers being applied
  // when the caller uses designated initializers under gnu++11 (the ESP32 core's
  // default), where omitted members may be zero-initialized instead.
  if (_opts.mqttPort == 0)          _opts.mqttPort = 8883;
  if (_opts.fwVersion == nullptr)   _opts.fwVersion = "0.0.0";
  if (_opts.sensorIntervalMs == 0)  _opts.sensorIntervalMs = 15000;
  if (_opts.reconnectDelayMs == 0)  _opts.reconnectDelayMs = 2000;
}

// ── Bridge ────────────────────────────────────────────────────────────────────

void NexoraDevice::enableBridge() {
  if (!_bridge) _bridge = new NexoraBridge(*this);
}

void NexoraDevice::enableLan() {
  if (!_lan) _lan = new NexoraLan(*this);
}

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
  return String("home/") + _userId + "/devices/" + _deviceId;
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
    _broker     = prefs.getString(NVS_BROKER,    "");
    String portStr = prefs.getString(NVS_MPORT,  "");
    if (portStr.length() > 0) _mqttPort = (uint16_t)portStr.toInt();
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

  if (_wifiSsid.length() > 0)
    Serial.printf("[nexora] WiFi: %s\n", _wifiSsid.c_str());
  if (_broker.length() > 0)
    Serial.printf("[nexora] broker: %s:%u  device=%s\n", _broker.c_str(), _mqttPort, _deviceId.c_str());

  if (_wifiSsid.length() == 0 || _deviceId.length() == 0 || _broker.length() == 0) {
    // Missing WiFi, device identity, or broker — enter BLE provisioning mode so the
    // operator can push all credentials via the Nexora Provision page.
    // NexoraBLEProv saves to NVS and calls ESP.restart(); this never returns.
    Serial.println("[nexora] credentials incomplete — entering BLE provisioning mode");
    // Name: "Nexora AABBCC" where AABBCC = lower 3 bytes of chip MAC.
    // Short enough to fit in the BLE advertisement alongside the service UUID,
    // and unique so the user can identify their device in the browser picker.
    char suffix[7];
    snprintf(suffix, sizeof(suffix), "%06llX", (unsigned long long)(ESP.getEfuseMac() & 0xFFFFFF));
    String name = String("Nexora ") + suffix;
    Serial.printf("[nexora] BLE name: %s\n", name.c_str());
    setLed(true); // solid ON while waiting for BLE provisioning
    NexoraBLEProv prov(name);
    prov.run();
    return; // unreachable — run() calls ESP.restart()
  }

  // Drive toggle pins as outputs (default OFF, honoring active-low); sensors as inputs.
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
  _client.setBufferSize(_bridge ? 8192 : 1024);

  _ota = new NexoraOTA(*this);
  // Always available: it is a generic network capability with no per-device
  // configuration, so enabling it per sketch would only mean regenerating every
  // sketch to gain it. A probe reply tops out around 500 bytes, well inside the
  // buffer set above.
  _probe = new NexoraProbe(*this);

  _wifiDownMs = millis(); // start WiFi-down timer from boot
  startWifi(); // non-blocking; loop() drives the rest
}

void NexoraDevice::loop() {
  updateStatusLed();

  // Wi-Fi gate — everything downstream needs the link. Non-blocking so a bare
  // board (or a flaky network) keeps running, blinking, and logging.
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

  if (_bleFallbackActive && _bleProv && _bleProv->poll()) {
    delay(500);
    ESP.restart();
  }

  if (!_client.connected()) reconnect();
  _client.loop();
  if (_bridge) _bridge->loop();
  if (_lan) _lan->loop();
  if (_probe) _probe->loop();

  uint32_t now = millis();
  if (now - _lastSensorMs >= _opts.sensorIntervalMs) {
    _lastSensorMs = now;
    readSensors();
  }
}

void NexoraDevice::startBleFallback() {
  char suffix[7];
  snprintf(suffix, sizeof(suffix), "%06llX", (unsigned long long)(ESP.getEfuseMac() & 0xFFFFFF));
  String name = String("Nexora ") + suffix;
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

    _lan->begin(_deviceId, _userId, _mqttSecret, _opts.fwVersion, caps.c_str());
  }
}

// Correct wall-clock time is required for TLS certificate validity checks and
// for the OTA manifest expiry.
void NexoraDevice::syncTime() {
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  Serial.print("[nexora] syncing time");
  time_t now = time(nullptr);
  for (int i = 0; i < 40 && now < 1700000000; i++) { delay(250); Serial.print('.'); now = time(nullptr); }
  Serial.printf("\n[nexora] time: %ld\n", (long)now);
}

void NexoraDevice::reconnect() {
  uint32_t now = millis();
  if (_lastReconnectMs && now - _lastReconnectMs < _opts.reconnectDelayMs) return;
  _lastReconnectMs = now;

  Serial.printf("[nexora] MQTT connecting to %s:%u as device=%s user=%s...\n",
                _broker.c_str(), _mqttPort, _deviceId.c_str(), _userId.c_str());
  if (_client.connect(_deviceId.c_str(), _userId.c_str(), _mqttSecret.c_str())) {
    Serial.println("connected");
    _mqttFailCount = 0;
    if (_bleFallbackActive && _bleProv) {
      _bleProv->stop();
      _bleFallbackActive = false;
    }
    subscribeAll();
    // Report identity/version (retained so the dashboard always knows the build).
    _client.publish(topic("fw").c_str(), _opts.fwVersion, true);
    _client.publish(topic("status").c_str(), "online", true);
  } else {
    Serial.printf("failed rc=%d\n", _client.state());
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
  if (_bridge) _bridge->subscribe();
  if (_probe) _probe->subscribe();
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
  if (suffix == "bridge/req") { if (_bridge) _bridge->onRequest(msg); return; }
  if (suffix == "probe/cmd") { if (_probe) _probe->onCommand(msg); return; }
  if (suffix == "nvs_clear") {
    Serial.println("[nexora] nvs_clear received — erasing credentials and restarting");
    Preferences prefs;
    prefs.begin(NVS_NS, false);
    prefs.clear();
    prefs.end();
    delay(500);
    ESP.restart();
    return;
  }

  handleCommand(suffix, msg);
}

void NexoraDevice::handleCommand(const String& suffix, const String& msg) {
  for (size_t i = 0; i < _count; i++) {
    const Component& c = _components[i];

    if (c.type == ComponentType::Toggle && suffix == c.key + "_cmd") {
      bool on = (msg == "ON");
      digitalWrite(c.pin, (on != c.activeLow) ? HIGH : LOW);
      publishState(c.key, on ? "ON" : "OFF"); // echo for the app
      return;
    }

    if (c.type == ComponentType::Dimmer && suffix == c.key + "_cmd") {
      int pct = constrain(msg.toInt(), 0, 100);
      analogWrite(c.pin, map(pct, 0, 100, 0, 255));
      publishState(c.key, String(pct)); // echo for the app
      return;
    }

    if (c.type == ComponentType::Rgb && suffix == c.key + "_cmd") {
      // msg is "#RRGGBB"
      long hex = strtol(msg.c_str() + (msg.startsWith("#") ? 1 : 0), nullptr, 16);
      analogWrite(c.pin,  (hex >> 16) & 0xFF);
      analogWrite(c.pinG, (hex >> 8)  & 0xFF);
      analogWrite(c.pinB, hex & 0xFF);
      publishState(c.key, msg); // echo for the app
      return;
    }

    if (c.type == ComponentType::AC && suffix == c.key + "/ac_cmd") {
      // Whole AC state arrives as one JSON message → one IR frame (one beep).
      JsonDocument doc;
      if (deserializeJson(doc, msg)) return;
      AcState s;
      s.power = (const char*)(doc["power"] | "OFF");
      s.temp  = doc["temp"] | 22;
      s.mode  = (const char*)(doc["mode"] | "Cool");
      s.fan   = (const char*)(doc["fan"] | "Auto");
      s.swing = (const char*)(doc["swing"] | "Off");
      if (c.ac) c.ac(s);   // user-supplied IR transmission
      echoAc(c, s);        // echo individual state topics for the app
      return;
    }

    if (c.type == ComponentType::TV) {
      const char* kind = nullptr;
      if      (suffix == c.key + "/power_cmd")  kind = "power";
      else if (suffix == c.key + "/volume_cmd") kind = "volume";
      else if (suffix == c.key + "/app_cmd")    kind = "app";
      if (kind) {
        if (c.tv) c.tv(TvCommand{ String(kind), msg });
        publishState(c.key + "/" + kind, msg); // echo
        return;
      }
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
  // Also notify local LAN clients
  if (_lan) _lan->broadcastState(key, value);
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
