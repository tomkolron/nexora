#pragma once
// NexoraBLEProv — first-boot BLE WiFi provisioning.
//
// Uses the built-in Arduino-ESP32 BLE library (BLEDevice.h) which ships with
// espressif32 @ 6.x (Arduino-ESP32 3.x / IDF 5.x). No external library needed.
//
// When a device has no WiFi credentials, NexoraDevice::begin() calls run().
// A browser (Web Bluetooth, Chrome/Edge) connects and writes:
//   SSID char  → WiFi network name
//   PASS char  → WiFi password
//   COMMIT char → "1" to apply: saves to NVS and restarts
//
// UUIDs match the frontend /provision page exactly.

#include <Arduino.h>
#include <Preferences.h>

#ifdef NEXORA_BLE_PROV
#define NEXORA_HAS_BLE 1
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEService.h>
#include <BLECharacteristic.h>
#include <BLEAdvertising.h>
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

class NexoraBLEProv {
public:
    explicit NexoraBLEProv(const String& deviceName) : _name(deviceName) {}

    // Blocks until credentials are received, saves to NVS, then restarts.
    // Never returns.
    void run();

private:
    String _name;
};

} // namespace nexora
