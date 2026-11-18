// What the panel knows about the home: the layout the server publishes
// (backend/src/panel/mod.rs) and the last state of every device topic.
//
// Two tasks touch it. The network task (NexoraDevice, core 0) only calls
// inbound() and flushOutbox(); everything else runs on the UI task (LVGL,
// core 1). Messages cross through two locked queues, so the UI never touches
// MQTT and the network task never touches LVGL.
#pragma once
#include <Arduino.h>
#include <PubSubClient.h>
#include <array>
#include <vector>

namespace model {

struct Tile {
    String id;    // component id
    String d;     // device id it lives on
    String t;     // toggle | dimmer | rgb | sensor | gauge | ac | tv
    String n;     // label
    String s;     // state topic suffix (the component key)
    String c;     // command suffix
    String unit;
};

struct Room {
    String id, name;
    std::vector<Tile> tiles;
};

struct Command {
    String id, name, icon;
    uint32_t color = 0xb197fc;
    std::vector<std::array<String, 3>> send;  // device, suffix, payload
    std::vector<std::array<String, 3>> ac;    // device, suffix, ON|OFF
};

extern std::vector<Room> rooms;
extern std::vector<Command> commands;
extern String tz;   // POSIX TZ for the clock, from the layout

// Set once the device knows its login (network task, before begin()).
void setIdentity(const String& homeId, const String& selfId);
String homeTopicFilter();   // home/<home>/devices/+/#

// Network task: hands a message over. True when it's the panel's (a layout,
// or another device's topic), false for the device's own topics.
bool inbound(const char* topic, const uint8_t* payload, unsigned int len);
// Network task: publishes what the UI queued.
void flushOutbox(PubSubClient& mqtt);

enum Change : uint32_t { NONE = 0, LAYOUT = 1, STATES = 2 };
// UI task: applies queued messages, expires unconfirmed commands.
uint32_t drain();

bool hasLayout();
// "" when unknown.
String state(const String& device, const String& suffix);
bool online(const String& device);
bool pending(const String& device, const String& suffix);

// UI task: publishes home/<home>/devices/<device>/<suffix>, and shows
// `optimistic` on <stateSuffix> until the device echoes (or 3 s pass).
void send(const String& device, const String& suffix, const String& payload,
          const String& stateSuffix = "", const String& optimistic = "");

// Component actions, as the app does them.
void toggle(const Tile& t);
void setDimmer(const Tile& t, int percent);
void setAc(const Tile& t, const String& field, const String& value);
void runCommand(const Command& c);

bool isOn(const Tile& t);

}  // namespace model
