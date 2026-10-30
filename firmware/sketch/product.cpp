// Factory firmware for the products we sell (see backend/src/products/products.json).
//
// One image per model, the same for every unit: no Wi-Fi, account or device id
// baked in. A new unit boots straight into Bluetooth setup as "Nexora DDEEFF"
// (its MAC), and the /setup page sends it everything once its owner scans the
// QR label. The component it drives comes from the env's NEXORA_PRODUCT_*
// flags in platformio.ini, which match the tile the backend lays out when the
// unit is added to a home.
//
// Compiled only by the product_* envs. Every other env compiles this file to
// nothing, so it can sit next to the generated nexora_device.ino.
#ifdef NEXORA_PRODUCT

#include <NexoraDevice.h>
// Units we sell must only ever run firmware we signed: without the key the
// library skips the OTA signature check, so a product build refuses to compile
// rather than ship that. Generate it with scripts/gen_ota_keys.sh.
#if !__has_include("ota_public_key.h")
#error "firmware/keys/ota_public_key.h is missing: product firmware must verify OTA signatures (scripts/gen_ota_keys.sh)"
#endif
#include "ota_public_key.h"
#define NEXORA_PRODUCT_OTA_KEY NEXORA_OTA_PUBLIC_KEY

using namespace nexora;

#ifndef NEXORA_PRODUCT_BROKER
#define NEXORA_PRODUCT_BROKER "iot.trackbudget.app"
#endif
#ifndef NEXORA_PRODUCT_MQTT_PORT
#define NEXORA_PRODUCT_MQTT_PORT 8883
#endif
#ifndef NEXORA_PRODUCT_LED_PIN
#define NEXORA_PRODUCT_LED_PIN 8
#endif
#ifndef NEXORA_PRODUCT_ACTIVE_LOW
#define NEXORA_PRODUCT_ACTIVE_LOW 0
#endif

static const DeviceOptions OPTS = {
  .broker     = NEXORA_PRODUCT_BROKER,
  .mqttPort   = NEXORA_PRODUCT_MQTT_PORT,
  .fwVersion  = "0.1.0",
  .mqttTls    = NEXORA_PRODUCT_MQTT_PORT != 1883,
  .otaPubKey  = NEXORA_PRODUCT_OTA_KEY,
  .statusLedPin = NEXORA_PRODUCT_LED_PIN,
  .statusLedActiveLow = true,
};

NexoraDevice dev(OPTS);

void setup() {
  if (strcmp(NEXORA_PRODUCT_TYPE, "dimmer") == 0) {
    dev.addDimmer(NEXORA_PRODUCT_KEY, NEXORA_PRODUCT_PIN);
  } else {
    dev.addToggle(NEXORA_PRODUCT_KEY, NEXORA_PRODUCT_PIN, NEXORA_PRODUCT_ACTIVE_LOW);
  }
  dev.begin();
}

void loop() {
  dev.loop();
}

#endif  // NEXORA_PRODUCT
