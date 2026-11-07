#pragma once
// NexoraBLEProv — first-boot BLE WiFi provisioning + MQTT failsafe re-provisioning.
//
// COMMIT ("CMIT") takes one of:
//   "1"   save the SSID/password written over BLE, with the identity, and restart.
//   "dpp" Wi-Fi Easy Connect: start a DPP enrollee and serve its URI on the DPP
//         characteristic. The app hands the URI to Android's "Share Wi-Fi"
//         sheet, which sends this device the phone's network; then the
//         network and the identity written over BLE are saved together and
//         the device restarts. Nothing is saved if DPP never completes.
//         Needs CONFIG_ESP_WIFI_DPP_SUPPORT (platformio.ini custom_sdkconfig);
//         without it the URI stays empty and the app falls back to typing.
//
// Uses NimBLE-Arduino (h2zero/NimBLE-Arduino, platformio.ini lib_deps), not
// Arduino-ESP32's built-in BLE library. On the classic ESP32 that replaces the
// Bluedroid stack (~224 KB less flash); on the C3/S3/C6 the framework is
// already NimBLE and NimBLE-Arduino runs on it, trimmed by custom_sdkconfig.
// The service, characteristics, payloads and advertising name are unchanged,
// so every app version still sets devices up the same way.
//
// NEXORA_BLE_PROV turns BLE setup on for a build. Without it the stubs at the
// end of NexoraBLEProv.cpp are compiled instead and the device needs another
// way to get Wi-Fi. Chips with no BLE radio (ESP32-S2) must leave it off.
//
// First-boot (blocking): NexoraDevice::begin() calls run() when credentials are missing.
// Failsafe (non-blocking): NexoraDevice::loop() calls begin() then poll() each tick when
//   MQTT has failed too many times or WiFi has been down too long.
//
// UUIDs match the frontend /provision page exactly.

#include <Arduino.h>
#include <Preferences.h>

// Keep this condition to the build flag alone: PlatformIO's dependency finder
// evaluates it, and only knows build flags, not chip headers. Behind anything
// else it misses the include and builds without NimBLE.
#ifdef NEXORA_BLE_PROV
#include <soc/soc_caps.h>
#if !SOC_BLE_SUPPORTED
#error "NEXORA_BLE_PROV is set, but this chip has no BLE: leave the flag out of this board's build_flags"
#endif
#define NEXORA_HAS_BLE 1
#include <NimBLEDevice.h>
#endif

namespace nexora {

// NVS namespace + keys shared with NexoraDevice (reads) and NexoraBLEProv (writes).
constexpr const char* NVS_NS        = "nexora";
constexpr const char* NVS_SSID      = "wifi_ssid";
constexpr const char* NVS_PASS      = "wifi_pass";
constexpr const char* NVS_DEVICE_ID = "device_id";
constexpr const char* NVS_MQTT_USER = "mqtt_user";
constexpr const char* NVS_MQTT_PASS = "mqtt_pass";
constexpr const char* NVS_BROKER    = "mqtt_broker";
constexpr const char* NVS_MPORT     = "mqtt_port";
constexpr const char* NVS_LAN_KEY   = "lan_key";

// Service and characteristic UUIDs — must match frontend/src/app/provision/page.tsx
#define NEXORA_PROV_SVC_UUID  "4e585200-4f54-4120-8000-00805f9b34fb"
#define NEXORA_PROV_SSID_UUID "4e585201-4f54-4120-8000-00805f9b34fb"
#define NEXORA_PROV_PASS_UUID "4e585202-4f54-4120-8000-00805f9b34fb"
#define NEXORA_PROV_CMIT_UUID "4e585203-4f54-4120-8000-00805f9b34fb"
#define NEXORA_PROV_DID_UUID  "4e585204-4f54-4120-8000-00805f9b34fb"
#define NEXORA_PROV_MUSR_UUID "4e585205-4f54-4120-8000-00805f9b34fb"
#define NEXORA_PROV_MPAS_UUID "4e585206-4f54-4120-8000-00805f9b34fb"
#define NEXORA_PROV_BRKR_UUID "4e585207-4f54-4120-8000-00805f9b34fb"
#define NEXORA_PROV_MPRT_UUID "4e585208-4f54-4120-8000-00805f9b34fb"
#define NEXORA_PROV_LANK_UUID "4e585209-4f54-4120-8000-00805f9b34fb"
// Read: this device's Wi-Fi Easy Connect (DPP) URI, after a COMMIT of "dpp".
#define NEXORA_PROV_DPP_UUID  "4e58520a-4f54-4120-8000-00805f9b34fb"

class NexoraBLEProv {
public:
    explicit NexoraBLEProv(const String& deviceName) : _name(deviceName) {}

    // ── Blocking first-boot path ──────────────────────────────────────────────
    // Blocks until credentials are received, saves to NVS, then restarts.
    // Never returns.
    void run();

    // ── Non-blocking failsafe path ────────────────────────────────────────────
    // Start BLE advertising in the background. Safe to call multiple times
    // (no-op if already advertising). WiFi/MQTT keep running in parallel.
    void begin();

    // Call from the main loop. Returns true when a valid COMMIT was received
    // and credentials are saved to NVS — caller must then call ESP.restart().
    bool poll();

    // Shut BLE down and give its heap back (call once MQTT connects
    // successfully). begin() can start it again afterwards.
    void stop();

private:
    String _name;
};

} // namespace nexora
