// The panel's screens (LVGL, UI task only). Reads model::, never MQTT.
#pragma once
#include <Arduino.h>

namespace ui {

struct Status {
    bool wifi = false;
    bool server = false;
    bool provisioned = false;   // has Wi-Fi + login from setup
    String deviceId;
    String setupName;           // what the app's Add device list shows
    String setupCode;           // a factory-made panel's code ("ABCD-2345-EFGH"), else ""
    String setupUrl;            // and its QR link (/setup?c=…)
    String version;
    String ip;
    int rssi = 0;
};

// The saved "flip upside down" setting; read before the display starts.
bool savedFlip();

void begin();
// Call every frame with what model::drain() returned.
void update(uint32_t changes, const Status& status);

// Set by Settings buttons, read (once) by the main loop / network task.
bool restartRequested();
bool takeSetupRequest();
bool takeFactoryReset();

}  // namespace ui
