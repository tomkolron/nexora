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
// Pinned: TLS to the broker and for downloads is checked against these.
#include "nexora_roots.h"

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
// A unit's own pins, chosen in the admin panel and passed in by the server's
// build (PLATFORMIO_BUILD_FLAGS); the model's defaults otherwise.
#ifndef NEXORA_UNIT_PIN
#define NEXORA_UNIT_PIN NEXORA_PRODUCT_PIN
#endif
#ifndef NEXORA_UNIT_LED_PIN
#define NEXORA_UNIT_LED_PIN NEXORA_PRODUCT_LED_PIN
#endif
#ifndef NEXORA_UNIT_ACTIVE_LOW
#define NEXORA_UNIT_ACTIVE_LOW NEXORA_PRODUCT_ACTIVE_LOW
#endif
#ifndef NEXORA_UNIT_LED_ACTIVE_LOW
#define NEXORA_UNIT_LED_ACTIVE_LOW 1
#endif
#ifndef NEXORA_PRODUCT_ACTIVE_LOW
#define NEXORA_PRODUCT_ACTIVE_LOW 0
#endif

static const DeviceOptions OPTS = {
  .broker     = NEXORA_PRODUCT_BROKER,
  .mqttPort   = NEXORA_PRODUCT_MQTT_PORT,
  .fwVersion  = "0.1.0",
  .mqttTls    = NEXORA_PRODUCT_MQTT_PORT != 1883,
  .caCert     = NEXORA_ROOT_CAS,
  .otaPubKey  = NEXORA_PRODUCT_OTA_KEY,
  .statusLedPin = NEXORA_UNIT_LED_PIN,
  .statusLedActiveLow = NEXORA_UNIT_LED_ACTIVE_LOW,
};

NexoraDevice dev(OPTS);

void setup() {
  if (strcmp(NEXORA_PRODUCT_TYPE, "dimmer") == 0) {
    dev.addDimmer(NEXORA_PRODUCT_KEY, NEXORA_UNIT_PIN);
  } else {
    dev.addToggle(NEXORA_PRODUCT_KEY, NEXORA_UNIT_PIN, NEXORA_UNIT_ACTIVE_LOW);
  }
  dev.begin();
}

void loop() {
  dev.loop();
}

#endif  // NEXORA_PRODUCT
