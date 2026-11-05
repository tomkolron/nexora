// The generic image: one firmware per board, the same for every device.
//
// Built once per board and version in CI (the generic_* envs in
// platformio.ini) instead of compiled per device on the server. Nothing about
// a device is compiled in: credentials come from setup (NVS, as on the units
// we sell), and its components, startup rules, timezone and status LED come
// as settings over MQTT (NexoraSettings.cpp), saved to NVS and registered here
// on every boot. Changing a device's components therefore means sending new
// settings, not new firmware.
//
// This file does what the server's code generator (backend/src/ota/sketch.rs)
// used to write into each device's sketch, from the same component config.
// Keep the two in step until the generator goes.
//
// Compiled only by the generic_* envs. Every other env compiles this file to
// nothing, so it can sit next to the generated nexora_device.ino.
#ifdef NEXORA_GENERIC

#include <NexoraDevice.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <WiFi.h>
#include <WiFiUdp.h>
#include <WiFiClientSecure.h>
#include "NexoraAuxCloud.h"
// The AUX cloud client lives with the other protocol code; a compiled sketch
// gets it staged next to it by the build service. Here it is always in.
#include "../protocols/NexoraAuxCloud.cpp"

// Updates to the generic image must be signed: without the key the library
// skips the OTA signature check, so refuse to build rather than ship that.
#if !__has_include("ota_public_key.h")
#error "firmware/keys/ota_public_key.h is missing: the generic image must verify OTA signatures (scripts/gen_ota_keys.sh)"
#endif
#include "ota_public_key.h"
// Pinned: TLS to the broker and for downloads is checked against these.
#include "nexora_roots.h"

using namespace nexora;

#ifndef NEXORA_FW_VERSION
#define NEXORA_FW_VERSION "0.0.0-dev"
#endif
// Only used by a device that was never set up; setup stores the real ones.
#ifndef NEXORA_GENERIC_BROKER
#define NEXORA_GENERIC_BROKER "iot.trackbudget.app"
#endif
#ifndef NEXORA_GENERIC_MQTT_PORT
#define NEXORA_GENERIC_MQTT_PORT 8883
#endif

// Created in setup(), once the status LED is known from the settings.
static NexoraDevice* dev = nullptr;

// A unit's factory settings: the factory panel's server writes them into its
// copy of this image (backend/src/products/factory_image.rs) after the
// marker, as NUL-terminated JSON of the same shape the server sends, plus the
// broker. Used until the server sends settings, so a unit we sell drives its
// own pins from the first boot. Empty in the image devices update to.
// volatile: the compiler must not fold in the bytes it was built with.
#define NEXORA_FACTORY_MARKER "NXFACTORY1:"
__attribute__((used)) static const volatile char s_factory[1024] = NEXORA_FACTORY_MARKER;

static String factorySettings() {
  String out;
  for (size_t i = sizeof(NEXORA_FACTORY_MARKER) - 1; i < sizeof(s_factory) && s_factory[i]; i++) {
    out += (char)s_factory[i];
  }
  return out;
}

// ── Settings → registration ─────────────────────────────────────────────────

static String str(JsonVariantConst v, const char* fallback = "") {
  return v.is<const char*>() ? String(v.as<const char*>()) : String(fallback);
}

static SensorType sensorType(const String& s) {
  if (s == "dht11")   return SensorType::DHT11;
  if (s == "dht22")   return SensorType::DHT22;
  if (s == "ds18b20") return SensorType::DS18B20;
  return SensorType::Analog;
}

// ── AUX cloud AC ─────────────────────────────────────────────────────────────
// What sketch.rs generated per AUX AC, with the key and login as data. The
// worker owns the cloud client: it keeps the login fresh while idle, renews it
// when the cloud rejects it, retries the newest command for a short while if
// the cloud is unreachable, and reports the link state on `<key>/cloud`
// ("ok", or "<reason>: <detail>") plus the device log.

struct AuxAcCmd { int power, temp, mode, fan, vswing, hswing; };

struct AuxAc {
  String key, email, pass, region;  // the client keeps pointers into these
  NexoraAuxCloud* cloud = nullptr;
  QueueHandle_t q = nullptr;
  String lastReport;
};

static void auxReport(AuxAc& a) {
  NexoraAuxResult r = a.cloud->result();
  String s = r == NexoraAuxResult::Ok ? String("ok")
           : String(nexoraAuxResultName(r)) + ": " + a.cloud->lastError();
  if (s == a.lastReport) return;
  a.lastReport = s;
  dev->postState(a.key + "/cloud", s);
  dev->postLog("[AuxAC:" + a.key + "] cloud " + s);
}

static void auxWorker(void* arg) {
  AuxAc& a = *static_cast<AuxAc*>(arg);
  const uint32_t idleMs = 30000, retryMs = 5000, giveUpMs = 120000;
  bool wifi = false, pending = false;
  uint32_t pendingSince = 0;
  AuxAcCmd cmd{}, next{};
  for (;;) {
    if (WiFi.status() != WL_CONNECTED) { wifi = false; vTaskDelay(500 / portTICK_PERIOD_MS); continue; }
    if (!wifi) { wifi = true; a.cloud->resetBackoff(); }  // retry at once after a reconnect
    bool ok = a.cloud->ensureSession();                    // logs in / renews when due
    auxReport(a);
    // Wake on a command, or periodically to keep the session fresh / retry.
    uint32_t wait = pending ? retryMs : idleMs;
    // The queue is one deep and overwritten, so this is always the newest state.
    if (xQueueReceive(a.q, &next, wait / portTICK_PERIOD_MS) == pdTRUE) {
      cmd = next; pending = true; pendingSince = millis();
      ok = a.cloud->ensureSession();
    }
    if (!pending || !ok) {
      if (pending && millis() - pendingSince >= giveUpMs) {
        pending = false;
        dev->postLog("[AuxAC:" + a.key + "] command dropped, cloud unavailable: " + a.cloud->lastError());
      }
      continue;
    }
    bool vs = (cmd.vswing == 1 || cmd.vswing == 3);
    bool hs = (cmd.hswing == 2 || cmd.hswing == 3);
    if (a.cloud->setState(cmd.power, cmd.temp / 10.0f, cmd.mode, cmd.fan, vs, hs)) {
      pending = false;
    } else if (millis() - pendingSince >= giveUpMs) {
      pending = false;
      dev->postLog("[AuxAC:" + a.key + "] command failed: " + a.cloud->lastError());
    }
    auxReport(a);
  }
}

static void addAuxAc(JsonObjectConst c, const String& key) {
  AuxAc* a = new AuxAc();  // lives as long as the device: never freed
  a->key = key;
  a->email = str(c["auxEmail"]);
  a->pass = str(c["auxPassword"]);
  a->region = str(c["auxRegion"], "usa");
  a->cloud = new NexoraAuxCloud(a->email.c_str(), a->pass.c_str(), a->region.c_str());
  // One slot, overwritten: each command is the whole AC state, so the newest wins.
  a->q = xQueueCreate(1, sizeof(AuxAcCmd));
  xTaskCreate(auxWorker, "auxac", 16384, a, 1, NULL);
  dev->addAC(key, 0, [a](const AcState& s) {
    if (!a->q) return;
    int mode = s.mode == "Cool" ? 0 : s.mode == "Heat" ? 1 :
               s.mode == "Dry"  ? 2 : s.mode == "Fan"  ? 3 : 4;
    int fan  = s.fan  == "Low"  ? 1 : s.fan  == "Mid"  ? 2 :
               s.fan  == "High" ? 3 : s.fan  == "Turbo"? 4 :
               s.fan  == "Quiet"? 5 : 0;
    int sw   = (s.swing == "Vertical" || s.swing == "Both") ? 1 : 0;
    int sh   = (s.swing == "Horizontal" || s.swing == "Both") ? 2 : 0;
    AuxAcCmd cmd = { s.power == "ON" ? 1 : 0, s.temp * 10, mode, fan, sw, sh };
    xQueueOverwrite(a->q, &cmd);
  });
}

// ── LG webOS TV ──────────────────────────────────────────────────────────────
// What sketch.rs generated per LG TV: Wake-on-LAN for power on, and a short
// websocket session per command for everything else. The pairing key the TV
// hands out is kept in NVS (namespace tv_<key>) so the TV asks only once.

static String lgExtractKey(const String& json) {
  const char* m = "\"client-key\":\"";
  int s = json.indexOf(m); if (s < 0) return "";
  s += strlen(m); int e = json.indexOf("\"", s);
  return (e > s) ? json.substring(s, e) : "";
}
static void lgWsSend(WiFiClientSecure& c, const String& text) {
  static const uint8_t mask[4] = {0x37, 0x42, 0x9A, 0x1D};
  size_t len = text.length();
  c.write(0x81);
  if (len < 126) { c.write((uint8_t)(0x80 | len)); }
  else { c.write((uint8_t)(0x80|126)); c.write((uint8_t)(len>>8)); c.write((uint8_t)(len&0xFF)); }
  c.write(mask, 4);
  for (size_t i = 0; i < len; i++) c.write((uint8_t)(text[i] ^ mask[i%4]));
}
static String lgWsRead(WiFiClientSecure& c, uint32_t ms) {
  uint32_t d = millis() + ms;
  while (millis() < d) {
    if (c.available() < 2) { delay(20); continue; }
    uint8_t b0 = c.read(), b1 = c.read();
    uint8_t op = b0 & 0x0F; uint32_t pl = b1 & 0x7F;
    if (pl == 126) { while (c.available()<2&&millis()<d) delay(5); pl=((uint16_t)c.read()<<8)|c.read(); }
    else if (pl == 127) { for (int i=0;i<8;i++){while(!c.available())delay(1);c.read();} pl=0; }
    if (op == 0x8) return "";
    String r=""; for (uint32_t i=0;i<pl;i++){while(!c.available()&&millis()<d)delay(1);if(!c.available())break;r+=(char)c.read();}
    if (op==0x1||op==0x0) return r;
  }
  return "";
}

struct LgCmd { uint8_t kind; char val[24]; };  // kind: 0 power, 1 app, 2 volume

struct LgTv {
  String key, ip, initialKey, ns;
  uint16_t port = 3001;
  uint8_t mac[6] = {};
  QueueHandle_t q = nullptr;
};

static void parseMac(const String& s, uint8_t out[6]) {
  String m = s; m.replace('-', ':');
  int idx = 0, start = 0;
  for (int i = 0; i <= (int)m.length() && idx < 6; i++) {
    if (i == (int)m.length() || m[i] == ':') {
      out[idx++] = (uint8_t)strtoul(m.substring(start, i).c_str(), nullptr, 16);
      start = i + 1;
    }
  }
  if (idx != 6) memset(out, 0, 6);
}

static void lgWoL(LgTv& t) {
  uint8_t pkt[102]; memset(pkt, 0xFF, 6);
  for (int i = 0; i < 16; i++) memcpy(&pkt[6 + i * 6], t.mac, 6);
  WiFiUDP udp; udp.beginPacket("255.255.255.255", 9); udp.write(pkt, 102); udp.endPacket();
  Serial.printf("[LgTV:%s] WoL sent\n", t.key.c_str());
}

static const char* LG_APPS[] = {"youtube.leanback.v4", "netflix", "spotify-beehive"};

static void lgWorker(void* arg) {
  LgTv& t = *static_cast<LgTv*>(arg);
  {
    Preferences prefs;
    prefs.begin(t.ns.c_str(), false);
    if (prefs.getString("key", "").length() == 0) prefs.putString("key", t.initialKey);
    prefs.end();
  }
  LgCmd cmd;
  for (;;) {
    if (xQueueReceive(t.q, &cmd, portMAX_DELAY) != pdTRUE) continue;
    String val(cmd.val);
    if (cmd.kind == 0 && val == "ON") { lgWoL(t); continue; }
    Preferences prefs;
    prefs.begin(t.ns.c_str(), true);
    String k = prefs.getString("key", t.initialKey); prefs.end();
    WiFiClientSecure cl; cl.setInsecure(); cl.setTimeout(12);
    if (!cl.connect(t.ip.c_str(), t.port)) {
      Serial.printf("[LgTV:%s] connect failed\n", t.key.c_str()); continue;
    }
    cl.printf("GET / HTTP/1.1\r\nHost: %s:%d\r\nUpgrade: websocket\r\n"
              "Connection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
              "Sec-WebSocket-Version: 13\r\n\r\n", t.ip.c_str(), t.port);
    String hdr = ""; uint32_t dl = millis() + 5000;
    while (!hdr.endsWith("\r\n\r\n") && millis() < dl) {
      if (cl.available()) hdr += (char)cl.read(); else delay(5);
    }
    if (!hdr.startsWith("HTTP/1.1 101")) { cl.stop(); continue; }
    // Registration (client-key = the pairing key from NVS, not the component key).
    String reg = String("{\"type\":\"register\",\"id\":\"r0\","
      "\"payload\":{\"forcePairing\":false,\"pairingType\":\"PROMPT\","
      "\"client-key\":\"") + k + "\"," +
      "\"manifest\":{\"manifestVersion\":1,\"appVersion\":\"1.1\","
      "\"signed\":{\"created\":\"20140509\",\"appId\":\"com.lge.test\","
      "\"vendorId\":\"com.lge\","
      "\"permissions\":[\"TEST_SECURE\",\"CONTROL_INPUT_TEXT\","
      "\"CONTROL_MOUSE_AND_KEYBOARD\",\"READ_INSTALLED_APPS\","
      "\"CONTROL_POWER\",\"READ_CURRENT_CHANNEL\"]},"
      "\"permissions\":[\"LAUNCH\",\"CONTROL_AUDIO\","
      "\"CONTROL_POWER\",\"READ_RUNNING_APPS\","
      "\"READ_TV_CHANNEL_LIST\",\"WRITE_NOTIFICATION_TOAST\"]}}}";
    lgWsSend(cl, reg);
    bool ok = false;
    for (int i = 0; i < 6 && !ok; i++) {
      String msg = lgWsRead(cl, 3000);
      if (msg.indexOf("\"registered\"") >= 0) {
        ok = true;
        String nk = lgExtractKey(msg);
        if (nk.length() > 0 && nk != k) {
          Preferences p; p.begin(t.ns.c_str(), false); p.putString("key", nk); p.end();
        }
      }
    }
    if (!ok) { cl.stop(); continue; }
    String cmdMsg;
    if (cmd.kind == 0) {
      cmdMsg = "{\"id\":\"c1\",\"type\":\"request\",\"uri\":\"ssap://system/turnOff\"}";
    } else if (cmd.kind == 1) {
      int idx = val == "Netflix" ? 1 : val == "Spotify" ? 2 : 0;
      cmdMsg = String("{\"id\":\"c1\",\"type\":\"request\","
                      "\"uri\":\"ssap://system.launcher/launch\","
                      "\"payload\":{\"id\":\"") + LG_APPS[idx] + "\"}}";
    } else if (cmd.kind == 2) {
      cmdMsg = String("{\"id\":\"c1\",\"type\":\"request\","
                      "\"uri\":\"ssap://audio/setVolume\","
                      "\"payload\":{\"volume\":") + val + "}}";
    }
    if (cmdMsg.length() > 0) { lgWsSend(cl, cmdMsg); lgWsRead(cl, 2000); }
    cl.stop();
  }
}

static void addLgTv(JsonObjectConst c, const String& key) {
  LgTv* t = new LgTv();  // lives as long as the device: never freed
  t->key = key;
  t->ip = str(c["lgTvIp"]);
  t->port = c["lgTvPort"] | 3001;
  t->initialKey = str(c["lgTvKey"]);
  t->ns = String("tv_") + key;
  if (t->ns.length() > 15) t->ns = t->ns.substring(0, 15);  // NVS namespace limit
  parseMac(str(c["lgTvMac"]), t->mac);
  // Queued by value: a String in a FreeRTOS queue would be copied bytewise.
  t->q = xQueueCreate(4, sizeof(LgCmd));
  xTaskCreate(lgWorker, "lgtv", 12288, t, 1, NULL);
  dev->addTV(key, 0, [t](const TvCommand& cmd) {
    if (!t->q) return;
    LgCmd c{};
    c.kind = cmd.kind == "power" ? 0 : cmd.kind == "app" ? 1 : 2;
    strlcpy(c.val, cmd.value.c_str(), sizeof(c.val));
    xQueueSend(t->q, &c, 0);
  });
}

// ── Registration ─────────────────────────────────────────────────────────────

static void addComponent(JsonObjectConst c) {
  String type = str(c["type"]);
  String key = str(c["key"]);
  if (key.length() == 0) return;
  int pin = c["pin"] | 0;

  if (type == "toggle") {
    dev->addToggle(key, pin, c["activeLow"] | false);
  } else if (type == "sensor" || type == "gauge") {
    String st = str(c["sensorType"], "analog");
    st.toLowerCase();
    if (st == "shtc3") {
      int sda = c["sdaPin"] | 8, scl = c["sclPin"] | 9;
      if (str(c["shtc3Output"]) == "humidity") dev->addShtc3Humidity(key, sda, scl);
      else dev->addShtc3Temp(key, sda, scl);
    } else if (type == "sensor") {
      dev->addSensor(key, sensorType(st), pin);
    } else {
      dev->addGauge(key, sensorType(st), pin);
    }
  } else if (type == "dimmer") {
    dev->addDimmer(key, pin);
  } else if (type == "rgb") {
    dev->addRgb(key, pin, c["pinG"] | 0, c["pinB"] | 0);
  } else if (type == "ac") {
    if (str(c["acProtocol"]) == "aux_cloud") addAuxAc(c, key);
    // IR: the state is tracked and echoed; no IR encoder yet (as generated).
    else dev->addAC(key, pin, [](const AcState&) {});
  } else if (type == "tv") {
    if (str(c["tvProtocol"]) == "lg_webos") addLgTv(c, key);
    else dev->addTV(key, pin, [](const TvCommand&) {});
  } else {
    Serial.printf("[generic] unsupported component type: %s\n", type.c_str());
    return;
  }

  // Startup rules, in the order the user arranged them: the first window that
  // matches wins. After the component, which they refer to.
  JsonObjectConst startup = c["startup"];
  if (startup.isNull()) return;
  for (JsonObjectConst r : startup["rules"].as<JsonArrayConst>()) {
    if (!r["from"].is<const char*>() || !r["to"].is<const char*>() || !r["value"].is<const char*>()) continue;
    dev->addStartupRule(key, str(r["from"]), str(r["to"]), str(r["value"]));
  }
  String fallback = str(startup["fallback"]);
  if (fallback.length() > 0) dev->setStartupFallback(key, fallback);
}

// These have to outlive the calls that take them (they keep the pointers).
static String s_tz, s_broker;

void setup() {
  // Read before the device exists: the status LED is a constructor option.
  JsonDocument doc;
  String raw = NexoraDevice::storedSettings();
  if (raw.length() == 0) raw = factorySettings();
  if (raw.length() > 0 && deserializeJson(doc, raw)) {
    Serial.println("[generic] stored settings unreadable; starting without");
    doc.clear();
  }

  DeviceOptions opts;
  // The broker setup stores wins; this is the fallback (a factory image
  // carries the server it was made on).
  s_broker = str(doc["broker"], NEXORA_GENERIC_BROKER);
  opts.broker     = s_broker.c_str();
  opts.mqttPort   = doc["mqttPort"] | NEXORA_GENERIC_MQTT_PORT;
  opts.fwVersion  = NEXORA_FW_VERSION;
  opts.mqttTls    = opts.mqttPort != 1883;
  opts.caCert     = NEXORA_ROOT_CAS;
  opts.otaPubKey  = NEXORA_OTA_PUBLIC_KEY;
  opts.statusLedPin = doc["statusLedPin"] | -1;
  opts.statusLedActiveLow = doc["statusLedActiveLow"] | false;
  dev = new NexoraDevice(opts);
  dev->enableSettings();

  // The timezone first: startup rules are evaluated inside begin().
  s_tz = str(doc["tz"], "UTC0");
  dev->setTimezone(s_tz.c_str());
  for (JsonObjectConst c : doc["components"].as<JsonArrayConst>()) addComponent(c);

  dev->enableLan();
  dev->begin();
}

void loop() {
  dev->loop();
}

#endif  // NEXORA_GENERIC
