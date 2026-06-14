// Basic NexoraDevice example — a room with a relay toggle, a DHT22 temperature
// sensor, and an IR air-conditioner. This is what the generated thin sketch
// looks like; only the registrations + credentials differ per device.

#include <NexoraDevice.h>
using namespace nexora;

const char* WIFI_SSID = "YOUR_WIFI_SSID";
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";

static const DeviceOptions OPTS = {
  .wifiSsid   = WIFI_SSID,
  .wifiPass   = WIFI_PASS,
  .broker     = "iot.trackbudget.app",
  .mqttPort   = 8883,
  .userId     = "YOUR_USER_ID",
  .mqttSecret = "YOUR_MQTT_SECRET",
  .deviceId   = "YOUR_DEVICE_ID",
  .fwVersion  = "0.1.0",
  // .caCert / .otaPubKey omitted → insecure TLS + skipped sig (DEV ONLY).
};

NexoraDevice dev(OPTS);

void setup() {
  dev.addToggle("led", 4);
  dev.addSensor("temp", SensorType::DHT22, 15);

  dev.addAC("ac", 23, [](const AcState& s) {
    // Whole AC state in one frame → one IR transmission → one beep.
    // TODO: encode (s.power, s.temp, s.mode, s.fan, s.swing) and transmit on the
    //       IR LED pin using your IR library (e.g. IRremoteESP8266).
    Serial.printf("[ac] %s %d %s %s %s\n",
      s.power.c_str(), s.temp, s.mode.c_str(), s.fan.c_str(), s.swing.c_str());
  });

  dev.begin();
}

void loop() {
  dev.loop();
}
