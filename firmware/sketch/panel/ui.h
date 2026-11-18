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
    String version;
    String ip;
    int rssi = 0;
};

void begin();
// Call every frame with what model::drain() returned.
void update(uint32_t changes, const Status& status);

// Settings → Restart is pressed: set by the UI, read by the main loop.
bool restartRequested();

}  // namespace ui
