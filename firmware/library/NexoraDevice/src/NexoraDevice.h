#pragma once
// NexoraDevice — the device runtime. Owns WiFi, MQTT (Nexora topic scheme),
// component handling, periodic sensor publishing, ping/pong, and OTA.
//
//   NexoraDevice dev(opts);
//   void setup() { dev.addToggle("led", 4); dev.addSensor("temp", SensorType::DHT22, 15); dev.begin(); }
//   void loop()  { dev.loop(); }

#include "NexoraConfig.h"
#include "NexoraBLEProv.h"
#include "NexoraBridge.h"
#include "NexoraLan.h"
#include "NexoraProbe.h"
#include <WiFiClientSecure.h>
#include <PubSubClient.h>

namespace nexora {

class NexoraOTA;

class NexoraDevice {
public:
  explicit NexoraDevice(const DeviceOptions& opts);

  // ── Component registration (call before begin()) ──────────────────────────
  void addToggle      (const String& key, uint8_t pin, bool activeLow = false);
  // Register a physical button that toggles the named component.
  // The pin is configured INPUT_PULLUP; press = drive to GND. Not shown in UI.
  void addButton      (const String& toggleKey, uint8_t pin);
  void addSensor      (const String& key, SensorType type, uint8_t pin);
  void addGauge       (const String& key, SensorType type, uint8_t pin);
  void addShtc3Temp   (const String& key, uint8_t sdaPin, uint8_t sclPin);
  void addShtc3Humidity(const String& key, uint8_t sdaPin, uint8_t sclPin);
  void addAC          (const String& key, uint8_t irPin, AcHandler handler);
  void addTV          (const String& key, uint8_t irPin, TvHandler handler);
  // Dimmer — single PWM pin, 0..100 brightness (percent).
  void addDimmer      (const String& key, uint8_t pin);
  // Rgb — three PWM pins, one per channel. Commands/state are "#RRGGBB" hex strings.
  void addRgb         (const String& key, uint8_t rPin, uint8_t gPin, uint8_t bPin);

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  void begin();
  void loop();

  // Publish a value on a component's state topic. Public so custom sketches can
  // push readings the library doesn't know how to take.
  void publishState(const String& key, const String& value, bool retain = true);

  // Publish a log message to home/<uid>/devices/<did>/log (non-retained).
  // Also prints to Serial so it appears in the serial monitor.
  // The server logs these at debug level and does not persist them.
  void publishLog(const String& msg);

  PubSubClient& mqtt() { return _client; }
  const DeviceOptions& options() const { return _opts; }

  // The resolved device id — NVS-provisioned value if present, else the
  // compiled-in one. Prefer this over options().deviceId.
  const String& deviceId() const { return _deviceId; }

  // Topic helpers — base = home/<uid>/devices/<did>.
  String base() const;
  String topic(const String& suffix) const;

  // Internal MQTT message entry point (invoked by the C-style trampoline).
  void onMqttMessage(char* topic, uint8_t* payload, unsigned int length);

  // Command dispatch — public so NexoraLan can reuse it for local commands.
  void handleCommand(const String& suffix, const String& msg);

  // Enable HTTP-over-MQTT bridge mode. Call before begin().
  // The device will forward HTTP requests arriving on bridge/req to local LAN
  // devices and publish the response back on bridge/res.
  void enableBridge();

  // Enable local-first LAN control. Call before begin().
  // The device will advertise via mDNS and accept UDP commands on port 51999.
  void enableLan();

private:
  void startWifi();          // non-blocking: kicks off the connection
  void onWifiConnected();    // one-shot when the link comes up (time + TLS)
  void syncTime();
  void reconnect();
  void subscribeAll();
  void registerComponent(const Component& c);

  void echoAc(const Component& c, const AcState& s);
  void readSensors();
  float readSensor(const Component& c);

  void setLed(bool on);
  void updateStatusLed();
  void startBleFallback();
  void pollButtons();

  DeviceOptions    _opts;
  WiFiClientSecure _net;      // used when mqttTls
  WiFiClient       _netPlain; // used for plain MQTT (local dev broker)
  PubSubClient     _client;
  Component        _components[NEXORA_MAX_COMPONENTS];
  size_t           _count = 0;
  uint32_t         _lastSensorMs = 0;
  uint32_t         _lastReconnectMs = 0;
  uint32_t         _lastWifiLogMs = 0;
  uint32_t         _lastBlinkMs = 0;
  uint32_t         _wifiDownMs = 0;    // millis() when WiFi went down (or begin() time)
  uint16_t         _mqttFailCount = 0; // consecutive MQTT failures since last success
  bool             _wifiUp = false;
  bool             _ledOn = false;
  bool             _bleFallbackActive = false;
  NexoraOTA*       _ota = nullptr;
  NexoraBLEProv*   _bleProv = nullptr;
  NexoraBridge*    _bridge = nullptr;
  NexoraLan*       _lan = nullptr;
  NexoraProbe*     _probe = nullptr;
  PhysicalButton   _buttons[NEXORA_MAX_COMPONENTS];
  size_t           _buttonCount = 0;
  String           _toggleStates[NEXORA_MAX_COMPONENTS]; // parallel to _components; "ON"/"OFF"
  // Resolved credentials — NVS values (from BLE provisioning) take priority over
  // compiled-in opts; all populated in begin() before startWifi() is called.
  String           _wifiSsid;
  String           _wifiPass;
  String           _deviceId;
  String           _userId;
  String           _mqttSecret;
  String           _broker;
  uint16_t         _mqttPort = 0;
};

} // namespace nexora
