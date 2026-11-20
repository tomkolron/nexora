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
#include "NexoraPresence.h"
#include "NexoraSchedule.h"
#include <WiFi.h>            // WiFi, WiFiClient (Arduino 3: no longer via WiFiClientSecure.h)
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <vector>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <functional>
#include <vector>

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

  // ── Startup states (call before begin()) ──────────────────────────────────
  // Time-of-day states applied at boot from data baked into the firmware, so a
  // device that comes back from a power cut with no network still does the
  // right thing. See NexoraSchedule.h for the semantics and the caveats about
  // knowing the time offline.
  //
  //   dev.setTimezone("GMT0BST,M3.5.0/1,M10.5.0");
  //   dev.addStartupRule("led", "18:00", "23:30", "ON");
  //   dev.setStartupFallback("led", "OFF");
  void setTimezone       (const char* posixTz);
  bool addStartupRule    (const String& key, const String& from, const String& to, const String& value);
  void setStartupFallback(const String& key, const String& value);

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

  // Publish a one-line health snapshot (firmware, chip, uptime, heap, WiFi,
  // IP, last reset reason) as a log message. Sent on every MQTT connect and
  // whenever the app's debug panel asks for it (a "debug" message).
  void publishSystemInfo();

  // Thread-safe variants of publishState()/publishLog() for code running on
  // its own FreeRTOS task (e.g. a cloud-AC worker): PubSubClient may only be
  // touched from loop(), so these queue the message and loop() sends it once
  // the broker is connected. Bounded — the oldest entries go when it's full.
  void postState(const String& key, const String& value, bool retain = true);
  void postLog(const String& msg);

  // Publish the machine-readable heartbeat on home/<uid>/devices/<did>/health
  // (non-retained JSON: rssi, uptime, heap, min_heap, reset). Sent on connect
  // and every NEXORA_HEALTH_INTERVAL_MS; the devices page's health view and
  // its diagnoses (weak signal, crashes, offline) are built on it.
  void publishHealth();

  PubSubClient& mqtt() { return _client; }

  // ── Extra MQTT traffic (call before begin()) ──────────────────────────────
  // For images that follow other devices' topics, like the wall panel. Each
  // extra topic is subscribed on every connect; every incoming message goes
  // to the handler first, and one it returns true for goes nowhere else.
  using MessageHandler = std::function<bool(const char* topic, const uint8_t* payload, unsigned int length)>;
  void addSubscription(const String& topicFilter) { _extraSubs.push_back(topicFilter); }
  void setMessageHandler(MessageHandler h) { _messageHandler = h; }
  void setMqttBufferSize(uint16_t bytes) { _mqttBufferSize = bytes; }

  // A set-up device normally falls back to Bluetooth setup when Wi-Fi or the
  // broker stay unreachable. Off: it just keeps retrying (the wall panel,
  // whose screen leaves too little internal RAM for Bluetooth beside Wi-Fi,
  // and which offers setup from its own Settings instead).
  void disableBleFallback() { _autoBleFallback = false; }
  // Bluetooth setup on request, for a new Wi-Fi. Call from loop()'s task.
  void startSetupMode() { if (!_bleFallbackActive) startBleFallback(); }
  // Forgets Wi-Fi, login and settings and restarts into setup, as the
  // server's nvs_clear does. Call from loop()'s task.
  void factoryReset();
  const DeviceOptions& options() const { return _opts; }

  // The resolved device id — NVS-provisioned value if present, else the
  // compiled-in one. Prefer this over options().deviceId.
  const String& deviceId() const { return _deviceId; }
  // The MQTT login ("<home id>.<device id>"), "" before setup.
  const String& mqttUser() const { return _userId; }
  // The name setup shows for this device (its Bluetooth name).
  static String setupName() { return bleName(); }

  // Topic helpers — base = home/<uid>/devices/<did>.
  String base() const;
  String topic(const String& suffix) const;

  // Internal MQTT message entry point (invoked by the C-style trampoline).
  void onMqttMessage(char* topic, uint8_t* payload, unsigned int length);

  // Command dispatch — public so NexoraLan can reuse it for local commands.
  // Marks the component as user-commanded, which suppresses any later startup-rule
  // re-evaluation for it (see NexoraSchedule.h).
  void handleCommand(const String& suffix, const String& msg);

  // Drive a component to a value without recording it as a user command.
  // Used by the startup schedule; `value` is the same payload a command would
  // carry. Returns false if no component has that key.
  bool applyState(const String& key, const String& value);

  // True once a command for `key` has arrived from MQTT, LAN or a button.
  bool userCommanded(const String& key) const;

  // True when `key` was put back to its pre-restart state at boot. Such a
  // component is held against the startup schedule, like a user command: a
  // firmware update or a crash is not a power cut, and must not change what
  // the output is doing.
  bool restoredAtBoot(const String& key) const;

  // Write any not-yet-saved component state to NVS now. State is saved a
  // moment after each change (NEXORA_STATE_PERSIST_DELAY_MS) to spare the flash
  // during a dimmer drag; restart() calls this first so the debounce window is
  // not lost.
  void persistStates();

  // Restart on purpose (OTA, a restart request, re-provisioning): save state,
  // wait settleMs for outgoing messages, then reset with the relay pins latched
  // at their current level, so the lights stay as they are while the device
  // reboots instead of dropping out until begin() restores them. Never returns.
  void restart(uint32_t settleMs = 200);

  // Enable HTTP-over-MQTT bridge mode. Call before begin().
  // The device will forward HTTP requests arriving on bridge/req to local LAN
  // devices and publish the response back on bridge/res.
  void enableBridge();

  // Enable local-first LAN control. Call before begin().
  // The device will advertise via mDNS and accept UDP commands on port 51999.
  void enableLan();

  // ── Settings delivered over MQTT (the generic image) ──────────────────────
  // A device running the stock image for its board gets its components,
  // startup rules and status LED as data instead of compiled code: the server
  // keeps them retained on <base>/settings, the device saves them to NVS and
  // restarts into them (see NexoraSettings.cpp). Call enableSettings() before
  // begin(); storedSettings() is what to register components from.
  // Compiled sketches leave it off and ignore the topic.
  void   enableSettings();
  // The saved settings JSON, "" if none. Static: it is read before the
  // device is constructed, since the status LED is a constructor option.
  static String storedSettings();
  const String& settingsRev() const { return _settingsRev; }
  // Enabled, nothing saved and nothing registered: the first boot after an
  // update from a compiled sketch. Outputs are left as the last firmware held
  // them until the settings arrive. (A unit running its factory settings has
  // components, so it isn't waiting.)
  bool   awaitingSettings() const { return _settingsEnabled && _settingsRev.length() == 0 && _count == 0; }

private:
  void onSettings(const String& msg);
  void clearSettings();

  void startWifi();          // non-blocking: kicks off the connection
  void onWifiConnected();    // one-shot when the link comes up (time + TLS)
  void syncTime();
  void reconnect();
  void subscribeAll();
  void registerComponent(const Component& c);

  // Drive one component's hardware and echo its state. Shared by inbound
  // commands and the startup schedule so both take exactly the same path.
  // False when the component's type has no driveable state (sensors, TV).
  bool actuate(const Component& c, size_t idx, const String& value);
  int  indexOf(const String& key) const; // -1 when unknown
  void republishStates();
  // Drive components back to the state saved in NVS and hold them against the
  // startup schedule. Warm resets only — see begin().
  void restoreStates();
  // The one writer of _lastState: records the change and schedules a save.
  void setLastState(size_t idx, const String& value);

  void echoAc(const Component& c, const AcState& s);
  void readSensors();
  float readSensor(const Component& c);

  void flushOutbox();         // sends what postState()/postLog() queued

  void setLed(bool on);
  void updateStatusLed();
  void startBleFallback();
  static String bleName();
  // Device logins (backend devices/login.rs): this device's own key, which it
  // sends the server on every connect and with which the server seals new
  // logins on keys/new; and fetching them with an older secret.
  void loadDeviceKey();
  bool applyNewLogin(const String& sealed);
  void fetchNewLogin();
  void pollButtons();

  DeviceOptions    _opts;
  WiFiClientSecure _net;      // used when mqttTls
  WiFiClient       _netPlain; // used for plain MQTT (local dev broker)
  PubSubClient     _client;
  Component        _components[NEXORA_MAX_COMPONENTS];
  size_t           _count = 0;
  uint32_t         _lastSensorMs = 0;
  uint32_t         _lastHealthMs = 0;
  uint32_t         _lastReconnectMs = 0;
  uint32_t         _lastWifiLogMs = 0;
  uint32_t         _lastBlinkMs = 0;
  uint32_t         _lastWifiBeginMs = 0; // last time the connection was started over
  uint32_t         _wifiDownMs = 0;    // millis() when WiFi went down (or begin() time)
  uint16_t         _mqttFailCount = 0; // consecutive MQTT failures since last success
  bool             _wifiUp = false;
  bool             _ledOn = false;
  bool             _bleFallbackActive = false;
  NexoraOTA*       _ota = nullptr;
  NexoraBLEProv*   _bleProv = nullptr;
  NexoraBridge*    _bridge = nullptr;
  NexoraLan*       _lan = nullptr;
  NexoraSchedule*  _schedule = nullptr;
  NexoraPresence*  _presence = nullptr; // idle until the backend sends presence/cfg
  bool             _settingsEnabled = false;
  std::vector<String> _extraSubs;
  MessageHandler   _messageHandler;
  uint16_t         _mqttBufferSize = 0;   // 0: chosen in begin()
  bool             _autoBleFallback = true;
  String           _settingsRev;       // rev of the settings in NVS, "" if none
  struct Outgoing { String key; String value; bool retain; bool log; };
  std::vector<Outgoing> _outbox;            // guarded by _outboxLock
  SemaphoreHandle_t _outboxLock = nullptr;
  PhysicalButton   _buttons[NEXORA_MAX_COMPONENTS];
  size_t           _buttonCount = 0;
  // Parallel to _components. _lastState is the value last driven onto the
  // hardware — republished on every MQTT (re)connect so the dashboard reflects
  // states applied while the broker was unreachable, e.g. by a startup rule —
  // and saved to NVS so the next boot can drive it again (restoreStates()).
  String           _lastState[NEXORA_MAX_COMPONENTS];
  bool             _userCommanded[NEXORA_MAX_COMPONENTS] = {};
  bool             _restored[NEXORA_MAX_COMPONENTS] = {};
  // NVS persistence of _lastState: a change marks it dirty, loop() writes it
  // once things have been quiet for NEXORA_STATE_PERSIST_DELAY_MS. _savedStates
  // is what NVS holds, so a change that lands back where it started (or a boot
  // restore) costs no flash write.
  bool             _statesDirty = false;
  uint32_t         _statesDirtyMs = 0;
  String           _savedStates;
  // Resolved credentials — NVS values (from BLE provisioning) take priority over
  // compiled-in opts; all populated in begin() before startWifi() is called.
  String           _wifiSsid;
  String           _wifiPass;
  String           _deviceId;
  String           _userId;      // MQTT username
  String           _homeId;      // topics' home id (see DeviceOptions::userId)
  String           _mqttSecret;
  String           _lanKey;
  uint8_t          _devKey[32] = {};
  String           _devKeyHex;
  String           _broker;
  uint16_t         _mqttPort = 0;
};

} // namespace nexora
