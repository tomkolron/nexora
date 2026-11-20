// Compiled only by the panel_* envs (-DNEXORA_PANEL); other envs build the
// whole sketch dir.
#ifdef NEXORA_PANEL
#include "model.h"

#include <ArduinoJson.h>
#include <mbedtls/base64.h>
#include <deque>
#include <map>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

namespace model {

std::vector<Room> rooms;
std::vector<Command> commands;
String tz = "UTC0";
int iconSize = 0;
int tileIconSize = 0;
static std::map<String, std::vector<uint8_t>> s_icons, s_tileIcons;
static volatile bool s_resubscribe = false;
static volatile bool s_sawHome = false;      // another device's message arrived
static uint32_t s_lastResubscribeMs = 0;

static String s_home, s_self, s_prefix, s_layoutTopic, s_rev;
static bool s_hasLayout = false;

struct Msg { String topic, payload; };
static std::deque<Msg> s_in, s_out;
static SemaphoreHandle_t s_lock = xSemaphoreCreateMutex();

static std::map<String, String> s_states;   // "<device>/<suffix>" → value
struct Pending { String prev; uint32_t at; };
static std::map<String, Pending> s_pending;
static constexpr uint32_t PENDING_MS = 3000;

// Topics nobody draws; skipping them keeps the state map small.
static bool ignored(const String& sub) {
    return sub == "log" || sub == "health" || sub == "info" || sub == "pong" || sub.startsWith("ota/") ||
           sub.startsWith("presence/") || sub.startsWith("keys") || sub == "settings" || sub.endsWith("_cmd") ||
           sub.startsWith("bridge/") || sub == "nvs_clear" || sub.startsWith("settings/");
}

void setIdentity(const String& homeId, const String& selfId) {
    s_home = homeId;
    s_self = selfId;
    s_prefix = "home/" + homeId + "/devices/";
    s_layoutTopic = s_prefix + selfId + "/layout";
}

String homeTopicFilter() { return s_prefix + "+/#"; }
String layoutTopic() { return s_layoutTopic; }

bool takeResubscribe() {
    if (!s_resubscribe) return false;
    s_resubscribe = false;
    // Resubscribing replays the retained layout; don't let a home with
    // nothing else in it loop on that.
    if (s_lastResubscribeMs && millis() - s_lastResubscribeMs < 30000) return false;
    s_lastResubscribeMs = millis();
    return true;
}

const std::vector<uint8_t>& iconMask(const String& name) {
    static const std::vector<uint8_t> none;
    auto it = s_icons.find(name);
    return it == s_icons.end() ? none : it->second;
}

const std::vector<uint8_t>& tileIconMask(const String& name) {
    static const std::vector<uint8_t> none;
    auto it = s_tileIcons.find(name);
    return it == s_tileIcons.end() ? none : it->second;
}

// name → A8 mask, from {"<name>": base64} with masks of size x size.
static void readMasks(JsonObjectConst from, int size, std::map<String, std::vector<uint8_t>>& into) {
    into.clear();
    if (size <= 0) return;
    for (JsonPairConst kv : from) {
        const char* b64 = kv.value().as<const char*>();
        if (!b64) continue;
        std::vector<uint8_t> mask(size * size);
        size_t got = 0;
        if (mbedtls_base64_decode(mask.data(), mask.size(), &got, (const unsigned char*)b64, strlen(b64)) == 0 &&
            got == mask.size()) {
            into[String(kv.key().c_str())] = std::move(mask);
        }
    }
}

bool inbound(const char* topic, const uint8_t* payload, unsigned int len) {
    if (s_prefix.length() == 0 || strncmp(topic, s_prefix.c_str(), s_prefix.length()) != 0) return false;
    const char* rest = topic + s_prefix.length();
    const char* slash = strchr(rest, '/');
    if (!slash) return false;
    bool own = (size_t)(slash - rest) == s_self.length() && strncmp(rest, s_self.c_str(), s_self.length()) == 0;
    if (own && strcmp(topic, s_layoutTopic.c_str()) != 0) return false;
    if (!own && ignored(String(slash + 1))) return true;
    if (!own && len > 256) return true;

    // A layout while nothing of the home's has come in: the home subscription
    // was refused (made before this was a panel). See takeResubscribe().
    if (own && !s_sawHome) s_resubscribe = true;
    if (!own) s_sawHome = true;

    Msg m;
    m.topic = topic;
    m.payload.reserve(len);
    for (unsigned i = 0; i < len; i++) m.payload += (char)payload[i];
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_in.push_back(std::move(m));
    xSemaphoreGive(s_lock);
    return true;
}

void flushOutbox(PubSubClient& mqtt) {
    if (!mqtt.connected()) return;
    for (;;) {
        Msg m;
        xSemaphoreTake(s_lock, portMAX_DELAY);
        if (s_out.empty()) { xSemaphoreGive(s_lock); return; }
        m = std::move(s_out.front());
        s_out.pop_front();
        xSemaphoreGive(s_lock);
        mqtt.publish(m.topic.c_str(), m.payload.c_str(), false);
    }
}

static uint32_t parseColor(const char* s) {
    if (!s || s[0] != '#') return 0xb197fc;
    return strtoul(s + 1, nullptr, 16);
}

static void applyLayout(const String& json) {
    JsonDocument doc;
    if (json.length() == 0) { rooms.clear(); commands.clear(); s_hasLayout = false; s_rev = ""; return; }
    if (deserializeJson(doc, json)) {
        Serial.println("[panel] layout unreadable");
        return;
    }
    String rev = doc["rev"] | "";
    if (s_hasLayout && rev == s_rev) return;
    s_rev = rev;
    tz = doc["tz"] | "UTC0";
    rooms.clear();
    for (JsonObjectConst r : doc["rooms"].as<JsonArrayConst>()) {
        Room room;
        room.id = r["id"] | "";
        room.name = r["name"] | "";
        for (JsonObjectConst t : r["tiles"].as<JsonArrayConst>()) {
            Tile tile;
            tile.id = t["id"] | "";
            tile.d = t["d"] | "";
            tile.t = t["t"] | "";
            tile.n = t["n"] | "";
            tile.s = t["s"] | "";
            tile.c = t["c"] | "cmd";
            tile.i = t["i"] | "";
            tile.unit = t["cfg"]["unit"] | "";
            room.tiles.push_back(tile);
        }
        rooms.push_back(room);
    }
    commands.clear();
    for (JsonObjectConst c : doc["commands"].as<JsonArrayConst>()) {
        Command cmd;
        cmd.id = c["id"] | "";
        cmd.name = c["name"] | "";
        cmd.icon = c["icon"] | "";
        cmd.color = parseColor(c["color"] | "");
        for (JsonArrayConst a : c["send"].as<JsonArrayConst>()) cmd.send.push_back({a[0] | "", a[1] | "", a[2] | ""});
        for (JsonArrayConst a : c["ac"].as<JsonArrayConst>()) cmd.ac.push_back({a[0] | "", a[1] | "", a[2] | ""});
        commands.push_back(cmd);
    }
    iconSize = doc["icons"]["size"] | 0;
    readMasks(doc["icons"]["a8"].as<JsonObjectConst>(), iconSize, s_icons);
    tileIconSize = doc["icons"]["tileSize"] | 0;
    readMasks(doc["icons"]["tile"].as<JsonObjectConst>(), tileIconSize, s_tileIcons);
    s_hasLayout = true;
    Serial.printf("[panel] layout %s: %u rooms, %u commands\n", s_rev.c_str(), (unsigned)rooms.size(), (unsigned)commands.size());
}

uint32_t drain() {
    uint32_t changed = NONE;
    for (int budget = 64; budget > 0; budget--) {
        Msg m;
        xSemaphoreTake(s_lock, portMAX_DELAY);
        if (s_in.empty()) { xSemaphoreGive(s_lock); break; }
        m = std::move(s_in.front());
        s_in.pop_front();
        xSemaphoreGive(s_lock);

        if (m.topic == s_layoutTopic) {
            applyLayout(m.payload);
            changed |= LAYOUT;
            continue;
        }
        String key = m.topic.substring(s_prefix.length());
        s_pending.erase(key);   // the device answered
        auto it = s_states.find(key);
        if (it == s_states.end() || it->second != m.payload) {
            s_states[key] = m.payload;
            changed |= STATES;
        }
    }
    uint32_t now = millis();
    for (auto it = s_pending.begin(); it != s_pending.end();) {
        if (now - it->second.at > PENDING_MS) {
            s_states[it->first] = it->second.prev;   // no echo: show what's real
            it = s_pending.erase(it);
            changed |= STATES;
        } else {
            ++it;
        }
    }
    return changed;
}

bool hasLayout() { return s_hasLayout; }

String state(const String& device, const String& suffix) {
    auto it = s_states.find(device + "/" + suffix);
    return it == s_states.end() ? String() : it->second;
}

bool online(const String& device) {
    String s = state(device, "status");
    return s.length() == 0 || s == "online";
}

bool pending(const String& device, const String& suffix) {
    return s_pending.count(device + "/" + suffix) > 0;
}

void send(const String& device, const String& suffix, const String& payload,
          const String& stateSuffix, const String& optimistic) {
    Msg m{s_prefix + device + "/" + suffix, payload};
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_out.push_back(std::move(m));
    xSemaphoreGive(s_lock);
    if (stateSuffix.length()) {
        String key = device + "/" + stateSuffix;
        if (!s_pending.count(key)) s_pending[key] = Pending{s_states[key], millis()};
        else s_pending[key].at = millis();
        s_states[key] = optimistic;
    }
}

bool isOn(const Tile& t) {
    if (t.t == "toggle") return state(t.d, t.s) == "ON";
    if (t.t == "dimmer") return state(t.d, t.s).toInt() > 0;
    if (t.t == "ac") return state(t.d, t.s + "/power") == "ON";
    if (t.t == "tv") return state(t.d, t.s + "/power") == "ON";
    if (t.t == "rgb") { String v = state(t.d, t.s); return v.length() && v != "#000000"; }
    return false;
}

void toggle(const Tile& t) {
    bool on = isOn(t);
    if (t.t == "toggle") {
        String v = on ? "OFF" : "ON";
        send(t.d, t.c, v, t.s, v);
    } else if (t.t == "dimmer") {
        setDimmer(t, on ? 0 : 100);
    } else if (t.t == "ac") {
        setAc(t, "power", on ? "OFF" : "ON");
    } else if (t.t == "tv") {
        String v = on ? "OFF" : "ON";
        send(t.d, t.s + "/power_cmd", v, t.s + "/power", v);
    } else if (t.t == "rgb") {
        String v = on ? "#000000" : "#ffffff";
        send(t.d, t.c, v, t.s, v);
    }
}

void setDimmer(const Tile& t, int percent) {
    String v(constrain(percent, 0, 100));
    send(t.d, t.c, v, t.s, v);
}

// The whole AC state in one ac_cmd (one IR frame), the rest as the unit last
// reported it: the app's acCommandPayload(readAcState(...)).
void setAc(const Tile& t, const String& field, const String& value) {
    auto cur = [&](const char* f, const char* dflt) {
        String v = state(t.d, t.s + "/" + f);
        return v.length() ? v : String(dflt);
    };
    JsonDocument doc;
    doc["power"] = field == "power" ? value : cur("power", "OFF");
    int temp = (field == "temp" ? value : cur("temp", "22")).toInt();
    doc["temp"] = temp ? temp : 22;
    doc["mode"] = field == "mode" ? value : cur("mode", "Cool");
    doc["fan"] = field == "fan" ? value : cur("fan", "Auto");
    doc["swing"] = field == "swing" ? value : cur("swing", "Off");
    String out;
    serializeJson(doc, out);
    send(t.d, t.s + "/ac_cmd", out, t.s + "/" + field, value);
}

void runCommand(const Command& c) {
    for (const auto& m : c.send) {
        // Show toggles' new state right away; dimmers/TVs echo soon enough.
        String stateSuffix = m[1].endsWith("_cmd") && !m[1].endsWith("/power_cmd") ? m[1].substring(0, m[1].length() - 4) : "";
        send(m[0], m[1], m[2], stateSuffix, m[2]);
    }
    for (const auto& a : c.ac) {
        Tile t;
        t.d = a[0];
        t.s = a[1];
        t.t = "ac";
        setAc(t, "power", a[2]);
    }
}

}  // namespace model

#endif  // NEXORA_PANEL
