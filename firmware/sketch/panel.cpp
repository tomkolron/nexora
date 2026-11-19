// The wall panel image (docs/plan-wall-panel.md): a touchscreen that shows
// the home's commands and up to 3 rooms, and switches their devices.
//
// It is a Nexora device like any other: set up from the app (Bluetooth),
// its own login, OTA, health. What it adds:
//   - follows home/<home>/devices/+/# (the server lets a device marked as a
//     panel read and command its home: backend/src/panel/mod.rs),
//   - draws the retained layout the server publishes on its own `layout`.
//
// Two tasks, one rule: the network task (core 0) runs NexoraDevice and only
// moves messages in and out of model::; the UI task (Arduino loop, core 1)
// owns every LVGL call. See sketch/panel/model.h.
//
//   pio run -e panel_crowpanel_5 -t upload && pio device monitor
#ifdef NEXORA_PANEL

#include <NexoraDevice.h>
#include <WiFi.h>
#include <lvgl.h>
#include <time.h>
#include <esp_heap_caps.h>

#if !__has_include("ota_public_key.h")
#error "firmware/keys/ota_public_key.h is missing: the panel image must verify OTA signatures (scripts/gen_ota_keys.sh)"
#endif
#include "ota_public_key.h"
#include "nexora_roots.h"

#include "panel/hal.h"
#include "panel/model.h"
#include "panel/ui.h"

using namespace nexora;

#ifndef NEXORA_FW_VERSION
#define NEXORA_FW_VERSION "0.0.0-dev"
#endif
#ifndef NEXORA_PANEL_BROKER
#define NEXORA_PANEL_BROKER "iot.trackbudget.app"
#endif

static NexoraDevice* dev = nullptr;
static volatile bool s_started = false;   // begin() returned

// Runs begin() too: on a panel that isn't set up yet, begin() stays in
// Bluetooth setup until the app provisions it (then restarts), so it must
// not run on the UI task.
static void netTask(void*) {
    dev->begin();
    // The login is known once begin() has read what setup stored.
    String user = dev->mqttUser();
    int dot = user.indexOf('.');
    String home = dot > 0 ? user.substring(0, dot) : user;
    if (home.length()) {
        model::setIdentity(home, dev->deviceId());
        // Its own layout always (its own topic); the home's devices only once
        // the server has made it a panel (see model::takeResubscribe).
        dev->addSubscription(model::layoutTopic());
        dev->addSubscription(model::homeTopicFilter());
    }
    s_started = true;
    for (;;) {
        dev->loop();
        if (model::takeResubscribe() && dev->mqtt().connected()) {
            Serial.println("[panel] layout arrived: subscribing to the home again");
            dev->mqtt().subscribe(model::homeTopicFilter().c_str());
        }
        if (ui::takeSetupRequest()) dev->startSetupMode();
        if (ui::takeFactoryReset()) {
            Serial.println("[panel] factory reset from Settings");
            dev->factoryReset();
        }
        model::flushOutbox(dev->mqtt());
        vTaskDelay(pdMS_TO_TICKS(5));
    }
}

void setup() {
    Serial.begin(115200);
    delay(100);
    Serial.printf("\n[panel] Nexora wall panel %s\n", NEXORA_FW_VERSION);

    if (!panel_hal::begin(ui::savedFlip())) {
        Serial.println("[panel] display failed to start");
    }

    DeviceOptions opts;
    opts.broker = NEXORA_PANEL_BROKER;   // setup stores the real one
    opts.mqttPort = 8883;
    opts.mqttTls = true;
    opts.fwVersion = NEXORA_FW_VERSION;
    opts.caCert = NEXORA_ROOT_CAS;
    opts.otaPubKey = NEXORA_OTA_PUBLIC_KEY;
    dev = new NexoraDevice(opts);
    // The layout (with its icons) runs to tens of KB; the buffer lives in PSRAM.
    dev->setMqttBufferSize(32 * 1024);
    // Bluetooth beside Wi-Fi and the screen runs internal RAM out (the panel
    // hung): a panel that loses Wi-Fi keeps retrying, and offers Bluetooth
    // setup from Settings instead.
    dev->disableBleFallback();
    dev->setMessageHandler(model::inbound);

    ui::begin();
    lv_timer_handler();
    panel_hal::setBacklight(100);

    Serial.printf("[panel] internal RAM free: %u KB (largest block %u KB)\n",
                  (unsigned)(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024),
                  (unsigned)(heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL) / 1024));
    xTaskCreatePinnedToCore(netTask, "nexora_net", 16384, nullptr, 2, nullptr, 0);
}

void loop() {
    uint32_t changes = model::drain();
    if (changes & model::LAYOUT) {
        setenv("TZ", model::tz.c_str(), 1);
        tzset();
    }

    static uint32_t lastStatus = 0;
    static ui::Status st;
    if (changes || millis() - lastStatus > 500) {
        lastStatus = millis();
        st.provisioned = s_started && dev->mqttUser().length() > 0;
        st.wifi = s_started && WiFi.status() == WL_CONNECTED;
        st.server = s_started && dev->mqtt().connected();
        st.deviceId = dev->deviceId();
        st.setupName = NexoraDevice::setupName();
        st.version = NEXORA_FW_VERSION;
        st.ip = st.wifi ? WiFi.localIP().toString() : "";
        st.rssi = st.wifi ? WiFi.RSSI() : 0;
    }
    ui::update(changes, st);
    lv_timer_handler();

    if (ui::restartRequested()) {
        delay(100);
        ESP.restart();
    }
    delay(5);
}

#endif  // NEXORA_PANEL
