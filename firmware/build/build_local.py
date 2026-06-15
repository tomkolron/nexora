#!/usr/bin/env python3
"""Local Nexora firmware build — the seed of the server-side build service.

Reads a device config JSON (components + pins + credentials), renders the thin
sketch against the NexoraDevice library, compiles it with PlatformIO, and emits
firmware.bin + sha256 + size + version (ready to serve + OTA).

Usage:
  build_local.py --config device.json [--env c3_supermini] [--out /tmp/nexora_ota]

Config shape:
{
  "wifiSsid": "...", "wifiPass": "...",
  "broker": "iot.trackbudget.app", "mqttPort": 8883,
  "userId": "...", "mqttSecret": "...", "deviceId": "...",
  "fwVersion": "0.3.0",
  "statusLedPin": -1, "statusLedActiveLow": false,
  "components": [
    {"type": "toggle",  "key": "led",      "pin": 8,  "activeLow": true},
    {"type": "gauge",   "key": "temp",     "pin": 4,  "sensorType": "dht22"},
    {"type": "gauge",   "key": "temp",     "sensorType": "shtc3", "sdaPin": 8, "sclPin": 9, "shtc3Output": "temperature"},
    {"type": "gauge",   "key": "humidity", "sensorType": "shtc3", "sdaPin": 8, "sclPin": 9, "shtc3Output": "humidity"},
    {"type": "ac",      "key": "ac",       "acProtocol": "aux_cloud",
     "auxEmail": "user@example.com", "auxPassword": "pass", "auxRegion": "usa"},
    {"type": "tv",      "key": "tv",       "tvProtocol": "lg_webos",
     "lgTvIp": "192.168.1.x", "lgTvPort": 3001, "lgTvMac": "AA:BB:CC:DD:EE:FF",
     "lgTvKey": "client-key-here"}
  ]
}
"""
import argparse, fcntl, hashlib, json, os, shutil, subprocess, sys

FW_DIR      = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # firmware/
SKETCH_DIR  = os.path.join(FW_DIR, "sketch")
SKETCH      = os.path.join(SKETCH_DIR, "nexora_device.ino")
PROTOCOLS   = os.path.join(FW_DIR, "protocols")  # optional per-protocol source files
PIO = os.environ.get("NEXORA_PIO") or shutil.which("pio") or os.path.expanduser("~/.local/bin/pio")

SENSOR_ENUM = {
    "analog":  "SensorType::Analog",
    "dht11":   "SensorType::DHT11",
    "dht22":   "SensorType::DHT22",
    "ds18b20": "SensorType::DS18B20",
}

# ── Per-component code generation ────────────────────────────────────────────
# Each function returns (include_snippet, global_snippet, setup_snippet, reg_line).

def _toggle(c):
    key  = c["key"]
    pin  = int(c.get("pin", 0))
    al   = "true" if c.get("activeLow") else "false"
    return ("", "", "", f'  dev.addToggle("{key}", {pin}, {al});')


def _sensor_gauge(c):
    key = c["key"]
    st  = str(c.get("sensorType", "analog")).lower()
    t   = c["type"]

    if st == "shtc3":
        sda = int(c.get("sdaPin", 8))
        scl = int(c.get("sclPin", 9))
        fn  = "addShtc3Humidity" if c.get("shtc3Output") == "humidity" else "addShtc3Temp"
        return ("", "", "", f'  dev.{fn}("{key}", {sda}, {scl});')

    st_enum = SENSOR_ENUM.get(st, "SensorType::Analog")
    pin = int(c.get("pin", 0))
    fn  = "addSensor" if t == "sensor" else "addGauge"
    return ("", "", "", f'  dev.{fn}("{key}", {st_enum}, {pin});')


def _mac_bytes(mac_str):
    """Convert 'AA:BB:CC:DD:EE:FF' → '0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF'."""
    parts = mac_str.replace("-", ":").split(":")
    if len(parts) != 6:
        return "0,0,0,0,0,0"
    return ", ".join(f"0x{p.upper():0>2}" for p in parts)


def _aux_ac(c):
    key      = c["key"]
    email    = c.get("auxEmail", "")
    password = c.get("auxPassword", "")
    region   = c.get("auxRegion", "usa")

    # NexoraAuxCloud.cpp is copied to the sketch dir by main() when needed,
    # so we use a local (quoted) include that resolves from the sketch directory.
    inc = '#include "NexoraAuxCloud.h"'

    glb = f'''\
// ── AUX AC: {key} ──────────────────────────────────────────────────────────────
struct _AuxAcCmd_{key} {{ int power, temp, mode, fan, vswing, hswing; }};
static NexoraAuxCloud _auxAc_{key}("{email}", "{password}", "{region}");
static QueueHandle_t  _auxAcQ_{key} = nullptr;
static bool           _auxAcReady_{key} = false;

static void _auxAcWorker_{key}(void*) {{
  // Wait for WiFi before initialising the cloud session
  while (WiFi.status() != WL_CONNECTED) {{ vTaskDelay(500 / portTICK_PERIOD_MS); }}
  for (int _i = 0; _i < 3 && !_auxAcReady_{key}; _i++) {{
    if (_auxAc_{key}.begin()) {{ _auxAcReady_{key} = true; }}
    else {{ vTaskDelay(3000 / portTICK_PERIOD_MS); }}
  }}
  if (!_auxAcReady_{key}) Serial.println("[AuxAC:{key}] unavailable — WiFi/creds ok?");
  _AuxAcCmd_{key} _cmd;
  for (;;) {{
    if (xQueueReceive(_auxAcQ_{key}, &_cmd, portMAX_DELAY) != pdTRUE) continue;
    if (!_auxAcReady_{key}) continue;
    bool _vs = (_cmd.vswing == 1 || _cmd.vswing == 3);
    bool _hs = (_cmd.hswing == 2 || _cmd.hswing == 3);
    _auxAc_{key}.setState(_cmd.power, _cmd.temp / 10.0f,
                          _cmd.mode, _cmd.fan, _vs, _hs);
  }}
}}'''

    setup = f'''\
  _auxAcQ_{key} = xQueueCreate(8, sizeof(_AuxAcCmd_{key}));
  xTaskCreate(_auxAcWorker_{key}, "auxac_{key}", 16384, NULL, 1, NULL);'''

    # Map AcState string fields → AUX int values inside the lambda
    reg = f'''\
  dev.addAC("{key}", 0, [](const AcState& s) {{
    if (!_auxAcQ_{key}) return;
    int _mode = s.mode == "Cool" ? 0 : s.mode == "Heat" ? 1 :
                s.mode == "Dry"  ? 2 : s.mode == "Fan"  ? 3 : 4;
    int _fan  = s.fan  == "Low"  ? 1 : s.fan  == "Mid"  ? 2 :
                s.fan  == "High" ? 3 : s.fan  == "Turbo"? 4 :
                s.fan  == "Quiet"? 5 : 0;
    int _sw   = (s.swing == "Vertical" || s.swing == "Both") ? 1 : 0;
    int _sh   = (s.swing == "Horizontal" || s.swing == "Both") ? 2 : 0;
    _AuxAcCmd_{key} _c = {{ s.power == "ON" ? 1 : 0, s.temp * 10, _mode, _fan, _sw, _sh }};
    xQueueSend(_auxAcQ_{key}, &_c, 0);
  }});'''

    return (inc, glb, setup, reg)


# LG WebOS WebSocket + WoL helper code (generated once, shared by all LG TV components)
_LG_TV_HELPERS = '''\
// ── LG WebOS helpers ──────────────────────────────────────────────────────────
static String _lgExtractKey(const String& json) {
  const char* m = "\\"client-key\\":\\"";
  int s = json.indexOf(m); if (s < 0) return "";
  s += strlen(m); int e = json.indexOf("\\"", s);
  return (e > s) ? json.substring(s, e) : "";
}
static void _lgWsSend(WiFiClientSecure& c, const String& text) {
  static const uint8_t mask[4] = {0x37, 0x42, 0x9A, 0x1D};
  size_t len = text.length();
  c.write(0x81);
  if (len < 126) { c.write((uint8_t)(0x80 | len)); }
  else { c.write((uint8_t)(0x80|126)); c.write((uint8_t)(len>>8)); c.write((uint8_t)(len&0xFF)); }
  c.write(mask, 4);
  for (size_t i = 0; i < len; i++) c.write((uint8_t)(text[i] ^ mask[i%4]));
}
static String _lgWsRead(WiFiClientSecure& c, uint32_t ms) {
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
}'''

_lg_helpers_emitted = False  # emit once per sketch


def _lg_tv(c):
    global _lg_helpers_emitted
    key     = c["key"]
    ip      = c.get("lgTvIp", "")
    port    = int(c.get("lgTvPort", 3001))
    mac_str = c.get("lgTvMac", "")
    tv_key  = c.get("lgTvKey", "")
    mac_b   = _mac_bytes(mac_str)

    # WiFiUDP is part of WiFi.h on ESP32 — do not include WiFiUDP.h directly.
    inc = '#include <Preferences.h>\n#include <WiFi.h>'

    helpers = _LG_TV_HELPERS if not _lg_helpers_emitted else ""
    _lg_helpers_emitted = True

    # TV_APP_IDS used by app commands
    glb = f'''\
{helpers}
// ── LG TV: {key} ───────────────────────────────────────────────────────────────
static const char*    _lgIp_{key}    = "{ip}";
static const uint16_t _lgPort_{key}  = {port};
static const uint8_t  _lgMac_{key}[] = {{ {mac_b} }};
static const char*    _lgKey_{key}   = "{tv_key}";
static const char* _lgApps_{key}[]   = {{"youtube.leanback.v4","netflix","spotify-beehive"}};

struct _LgCmd_{key} {{ uint8_t kind; String val; }};
static QueueHandle_t _lgQ_{key} = nullptr;

static void _lgWoL_{key}() {{
  uint8_t pkt[102]; memset(pkt, 0xFF, 6);
  for (int i=0;i<16;i++) memcpy(&pkt[6+i*6], _lgMac_{key}, 6);
  WiFiUDP udp; udp.beginPacket("255.255.255.255", 9); udp.write(pkt, 102); udp.endPacket();
  Serial.println("[LgTV:{key}] WoL sent");
}}

static void _lgTvWorker_{key}(void*) {{
  Preferences prefs;
  prefs.begin("tv_{key}", false);
  if (prefs.getString("key","").length()==0) prefs.putString("key", _lgKey_{key});
  prefs.end();
  _LgCmd_{key} cmd;
  for (;;) {{
    if (xQueueReceive(_lgQ_{key}, &cmd, portMAX_DELAY) != pdTRUE) continue;
    if (cmd.kind == 0 && cmd.val == "ON") {{ _lgWoL_{key}(); continue; }}
    prefs.begin("tv_{key}", true);
    String k = prefs.getString("key", _lgKey_{key}); prefs.end();
    WiFiClientSecure cl; cl.setInsecure(); cl.setTimeout(12);
    if (!cl.connect(_lgIp_{key}, _lgPort_{key})) {{
      Serial.println("[LgTV:{key}] connect failed"); continue;
    }}
    cl.printf("GET / HTTP/1.1\\r\\nHost: %s:%d\\r\\nUpgrade: websocket\\r\\n"
              "Connection: Upgrade\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\n"
              "Sec-WebSocket-Version: 13\\r\\n\\r\\n", _lgIp_{key}, _lgPort_{key});
    String hdr=""; uint32_t dl=millis()+5000;
    while (!hdr.endsWith("\\r\\n\\r\\n") && millis()<dl) {{
      if (cl.available()) hdr+=(char)cl.read(); else delay(5);
    }}
    if (!hdr.startsWith("HTTP/1.1 101")) {{ cl.stop(); continue; }}
    String reg = String("{{\\\"type\\\":\\\"register\\\",\\\"id\\\":\\\"r0\\\","
      "\\\"payload\\\":{{\\\"forcePairing\\\":false,\\\"pairingType\\\":\\\"PROMPT\\\","
      "\\\"client-key\\\":\\\"") + k + "\\\"," +
      "\\\"manifest\\\":{{\\\"manifestVersion\\\":1,\\\"appVersion\\\":\\\"1.1\\\","
      "\\\"signed\\\":{{\\\"created\\\":\\\"20140509\\\",\\\"appId\\\":\\\"com.lge.test\\\","
      "\\\"vendorId\\\":\\\"com.lge\\\","
      "\\\"permissions\\\":[\\\"TEST_SECURE\\\",\\\"CONTROL_INPUT_TEXT\\\","
      "\\\"CONTROL_MOUSE_AND_KEYBOARD\\\",\\\"READ_INSTALLED_APPS\\\","
      "\\\"CONTROL_POWER\\\",\\\"READ_CURRENT_CHANNEL\\\"]}},"
      "\\\"permissions\\\":[\\\"LAUNCH\\\",\\\"CONTROL_AUDIO\\\","
      "\\\"CONTROL_POWER\\\",\\\"READ_RUNNING_APPS\\\","
      "\\\"READ_TV_CHANNEL_LIST\\\",\\\"WRITE_NOTIFICATION_TOAST\\\"]}}}}}}";
    _lgWsSend(cl, reg);
    bool ok = false;
    for (int i=0;i<6&&!ok;i++) {{
      String msg = _lgWsRead(cl, 3000);
      if (msg.indexOf("\\"registered\\"")>=0) {{
        ok = true;
        String nk = _lgExtractKey(msg);
        if (nk.length()>0 && nk!=k) {{
          Preferences p; p.begin("tv_{key}",false); p.putString("key",nk); p.end();
        }}
      }}
    }}
    if (!ok) {{ cl.stop(); continue; }}
    String cmdMsg;
    if (cmd.kind == 0)      cmdMsg = "{{\\\"id\\\":\\\"c1\\\",\\\"type\\\":\\\"request\\\","
                                     "\\\"uri\\\":\\\"ssap://system/turnOff\\\"}}";
    else if (cmd.kind == 1) {{
      int idx = cmd.val=="Netflix"?1:cmd.val=="Spotify"?2:0;
      cmdMsg = String("{{\\\"id\\\":\\\"c1\\\",\\\"type\\\":\\\"request\\\","
               "\\\"uri\\\":\\\"ssap://system.launcher/launch\\\","
               "\\\"payload\\\":{{\\\"id\\\":\\\"") + _lgApps_{key}[idx] + "\\\"}}}}";
    }} else if (cmd.kind == 2) {{
      cmdMsg = String("{{\\\"id\\\":\\\"c1\\\",\\\"type\\\":\\\"request\\\","
               "\\\"uri\\\":\\\"ssap://audio/setVolume\\\","
               "\\\"payload\\\":{{\\\"volume\\\":") + cmd.val + "}}}}";
    }}
    if (cmdMsg.length()>0) {{ _lgWsSend(cl, cmdMsg); _lgWsRead(cl, 2000); }}
    cl.stop();
  }}
}}'''

    setup = f'''\
  _lgQ_{key} = xQueueCreate(4, sizeof(_LgCmd_{key}));
  xTaskCreate(_lgTvWorker_{key}, "lgtv_{key}", 12288, NULL, 1, NULL);'''

    reg = f'''\
  dev.addTV("{key}", 0, [](const TvCommand& cmd) {{
    if (!_lgQ_{key}) return;
    uint8_t _k = cmd.kind=="power"?0:cmd.kind=="app"?1:2;
    _LgCmd_{key} _c = {{_k, cmd.value}};
    xQueueSend(_lgQ_{key}, &_c, 0);
  }});'''

    return (inc, glb, setup, reg)


def _ir_ac(c):
    key = c["key"]
    pin = int(c.get("pin", 0))
    return ("", "", "",
            f'  dev.addAC("{key}", {pin}, [](const AcState& s) {{\n'
            f'    // TODO: encode s into an IR frame on pin {pin}\n  }});')


def _ir_tv(c):
    key = c["key"]
    pin = int(c.get("pin", 0))
    return ("", "", "",
            f'  dev.addTV("{key}", {pin}, [](const TvCommand& cmd) {{\n'
            f'    // TODO: encode cmd into an IR frame on pin {pin}\n  }});')


def component_parts(c):
    """Return (include, global_code, setup_code, reg_line) for one component."""
    t = c.get("type", "")
    if t == "toggle":
        return _toggle(c)
    if t in ("sensor", "gauge"):
        return _sensor_gauge(c)
    if t == "ac":
        return _aux_ac(c) if c.get("acProtocol") == "aux_cloud" else _ir_ac(c)
    if t == "tv":
        return _lg_tv(c) if c.get("tvProtocol") == "lg_webos" else _ir_tv(c)
    return ("", "", "", f"  // unsupported component type: {t}")


# ── Sketch renderer ───────────────────────────────────────────────────────────

def render(cfg):
    global _lg_helpers_emitted
    _lg_helpers_emitted = False  # reset for each render call

    comps = cfg.get("components", [])
    parts = [component_parts(c) for c in comps]

    # Deduplicate includes (same header may appear for multiple components)
    seen_inc = set()
    includes = []
    for p in parts:
        for line in p[0].splitlines():
            line = line.strip()
            if line and line not in seen_inc:
                seen_inc.add(line)
                includes.append(line)

    inc_block   = "\n".join(includes)
    global_block = "\n\n".join(p[1] for p in parts if p[1])
    setup_block  = "\n".join(p[2] for p in parts if p[2])
    reg_block    = "\n".join(p[3] for p in parts) or "  // no components"

    return f'''// GENERATED by build/build_local.py — do not edit.
#include <NexoraDevice.h>
#include "ota_public_key.h"
{inc_block}
using namespace nexora;

static const DeviceOptions OPTS = {{
  .wifiSsid   = "{cfg['wifiSsid']}",
  .wifiPass   = "{cfg['wifiPass']}",
  .broker     = "{cfg.get('broker', 'iot.trackbudget.app')}",
  .mqttPort   = {cfg.get('mqttPort', 8883)},
  .userId     = "{cfg['userId']}",
  .mqttSecret = "{cfg['mqttSecret']}",
  .deviceId   = "{cfg['deviceId']}",
  .fwVersion  = "{cfg.get('fwVersion', '0.0.0')}",
  .mqttTls    = {str(cfg.get('mqttTls', True)).lower()},
  .otaPubKey  = NEXORA_OTA_PUBLIC_KEY,
  .statusLedPin = {cfg.get('statusLedPin', -1)},
  .statusLedActiveLow = {"true" if cfg.get('statusLedActiveLow') else "false"},
}};

NexoraDevice dev(OPTS);

{global_block}

void setup() {{
{setup_block}
{reg_block}
  dev.begin();
}}

void loop() {{ dev.loop(); }}
'''


# ── Entry point ───────────────────────────────────────────────────────────────

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--env", default="c3_supermini")
    ap.add_argument("--out", default="/tmp/nexora_ota")
    args = ap.parse_args()

    cfg = json.load(open(args.config))
    comps = cfg.get("components", [])
    print(f"[build] generating sketch for {len(comps)} component(s): "
          + ", ".join(f"{c.get('type')}({c.get('key')})" for c in comps))

    # Protocol source files that live in firmware/protocols/ and must be copied
    # into the sketch directory so PlatformIO compiles them only when needed.
    # NexoraAuxCloud.cpp is NOT in the library src/ to avoid always-compiled breakage.
    extra_files_copied = []
    needs_aux_cloud = any(
        c.get("type") == "ac" and c.get("acProtocol") == "aux_cloud"
        for c in comps
    )
    if needs_aux_cloud:
        # NexoraAuxCloud.h stays in the library's include path (no copy needed).
        # Only the .cpp implementation must be staged in the sketch dir so PlatformIO
        # compiles it as part of this build only.
        aux_cpp = os.path.join(PROTOCOLS, "NexoraAuxCloud.cpp")
        aux_dst = os.path.join(SKETCH_DIR, "NexoraAuxCloud.cpp")
        if os.path.exists(aux_cpp):
            shutil.copy(aux_cpp, aux_dst)
            extra_files_copied.append(aux_dst)
            print(f"[build] staged NexoraAuxCloud.cpp in sketch dir")
        else:
            print(f"[build] ERROR: {aux_cpp} not found — AUX cloud AC will not compile",
                  file=sys.stderr)

    # Serialise builds: only one PlatformIO invocation may write to sketch/ at a time.
    # Concurrent requests (e.g. two users hitting Build & Deploy simultaneously) would
    # otherwise overwrite nexora_device.ino mid-compile and produce corrupt firmware.
    lock_path = os.path.join(FW_DIR, ".build.lock")
    with open(lock_path, "w") as _lock:
        print("[build] acquiring build lock …")
        fcntl.flock(_lock, fcntl.LOCK_EX)
        print("[build] build lock acquired")

        open(SKETCH, "w").write(render(cfg))

        print(f"[build] running: {PIO} run -e {args.env}")
        result = subprocess.run(
            [PIO, "run", "-e", args.env],
            cwd=FW_DIR,
            capture_output=False,   # let stdout/stderr flow to parent process for logging
        )
        # fcntl.LOCK_UN released automatically when 'with' exits

    # Clean up protocol files that were staged in the sketch dir
    for path in extra_files_copied:
        try: os.remove(path)
        except OSError: pass

    if result.returncode != 0:
        sys.exit(f"[build] PlatformIO build failed (exit {result.returncode})")

    build_dir = os.environ.get("PLATFORMIO_BUILD_DIR", os.path.join(FW_DIR, ".pio", "build"))
    src = os.path.join(build_dir, args.env, "firmware.bin")
    os.makedirs(args.out, exist_ok=True)
    dst = os.path.join(args.out, "firmware.bin")
    shutil.copy(src, dst)

    data = open(dst, "rb").read()
    result = {"bin": dst, "size": len(data),
              "sha256": hashlib.sha256(data).hexdigest(),
              "version": cfg.get("fwVersion", "0.0.0")}
    print("[build] " + json.dumps(result))
    json.dump(result, open(os.path.join(args.out, "build.json"), "w"))


if __name__ == "__main__":
    main()
