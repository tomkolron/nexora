// Generates the per-device sketch that is compiled for devices the generic
// image (firmware/sketch/generic.cpp) does not cover yet. generic.cpp does the
// same registration at runtime from the same component config: keep the two
// in step until this goes.

use serde_json::Value;

struct Parts {
    include: String,
    global: String,
    setup: String,
    reg: String,
}

fn sensor_type_enum(s: &str) -> &'static str {
    match s {
        "dht11" => "SensorType::DHT11",
        "dht22" => "SensorType::DHT22",
        "ds18b20" => "SensorType::DS18B20",
        _ => "SensorType::Analog",
    }
}

/// Escape a value for a C string literal. Startup rule payloads can be whole-AC
/// JSON, which is full of quotes — everything else in this file is a key or a
/// pin and never needed it.
fn c_str_lit(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out
}

/// `dev.addStartupRule(...)` / `dev.setStartupFallback(...)` lines for one
/// component, from its `startup` config. Empty when the component has none,
/// which is the default — a device only pays for what it was given.
///
/// Rules are emitted in the order the user arranged them, because the firmware
/// takes the first window that matches; reordering in the UI is how overlaps
/// are resolved.
fn startup_lines(key: &str, c: &Value) -> String {
    let Some(startup) = c.get("startup") else {
        return String::new();
    };
    let mut lines: Vec<String> = Vec::new();

    if let Some(rules) = startup.get("rules").and_then(|v| v.as_array()) {
        for r in rules {
            let (Some(from), Some(to), Some(value)) = (
                r.get("from").and_then(|v| v.as_str()),
                r.get("to").and_then(|v| v.as_str()),
                r.get("value").and_then(|v| v.as_str()),
            ) else {
                continue;
            };
            lines.push(format!(
                "  dev.addStartupRule(\"{key}\", \"{from}\", \"{to}\", \"{}\");",
                c_str_lit(value)
            ));
        }
    }

    if let Some(fallback) = startup.get("fallback").and_then(|v| v.as_str()) {
        if !fallback.is_empty() {
            lines.push(format!(
                "  dev.setStartupFallback(\"{key}\", \"{}\");",
                c_str_lit(fallback)
            ));
        }
    }

    lines.join("\n")
}

fn mac_bytes(mac: &str) -> String {
    let normalized = mac.replace('-', ":");
    let parts: Vec<&str> = normalized.split(':').collect();
    if parts.len() != 6 {
        return "0,0,0,0,0,0".to_string();
    }
    parts
        .iter()
        .map(|p| format!("0x{:0>2}", p.to_uppercase()))
        .collect::<Vec<_>>()
        .join(", ")
}

fn toggle_parts(c: &Value) -> Parts {
    let key = c["key"].as_str().unwrap_or("");
    let pin = c.get("pin").and_then(|v| v.as_i64()).unwrap_or(0);
    let al = if c
        .get("activeLow")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        "true"
    } else {
        "false"
    };
    Parts {
        include: String::new(),
        global: String::new(),
        setup: String::new(),
        reg: format!("  dev.addToggle(\"{key}\", {pin}, {al});"),
    }
}

fn gauge_parts(c: &Value) -> Parts {
    let key = c["key"].as_str().unwrap_or("");
    let comp_type = c["type"].as_str().unwrap_or("gauge");
    let st_raw = c
        .get("sensorType")
        .and_then(|v| v.as_str())
        .unwrap_or("analog");
    let st = st_raw.to_lowercase();

    if st == "shtc3" {
        let sda = c.get("sdaPin").and_then(|v| v.as_i64()).unwrap_or(8);
        let scl = c.get("sclPin").and_then(|v| v.as_i64()).unwrap_or(9);
        let func = if c.get("shtc3Output").and_then(|v| v.as_str()) == Some("humidity") {
            "addShtc3Humidity"
        } else {
            "addShtc3Temp"
        };
        return Parts {
            include: String::new(),
            global: String::new(),
            setup: String::new(),
            reg: format!("  dev.{func}(\"{key}\", {sda}, {scl});"),
        };
    }

    let st_enum = sensor_type_enum(&st);
    let pin = c.get("pin").and_then(|v| v.as_i64()).unwrap_or(0);
    let func = if comp_type == "sensor" {
        "addSensor"
    } else {
        "addGauge"
    };
    Parts {
        include: String::new(),
        global: String::new(),
        setup: String::new(),
        reg: format!("  dev.{func}(\"{key}\", {st_enum}, {pin});"),
    }
}

fn dimmer_parts(c: &Value) -> Parts {
    let key = c["key"].as_str().unwrap_or("");
    let pin = c.get("pin").and_then(|v| v.as_i64()).unwrap_or(0);
    Parts {
        include: String::new(),
        global: String::new(),
        setup: String::new(),
        reg: format!("  dev.addDimmer(\"{key}\", {pin});"),
    }
}

fn rgb_parts(c: &Value) -> Parts {
    let key = c["key"].as_str().unwrap_or("");
    let pin = c.get("pin").and_then(|v| v.as_i64()).unwrap_or(0);
    let pin_g = c.get("pinG").and_then(|v| v.as_i64()).unwrap_or(0);
    let pin_b = c.get("pinB").and_then(|v| v.as_i64()).unwrap_or(0);
    Parts {
        include: String::new(),
        global: String::new(),
        setup: String::new(),
        reg: format!("  dev.addRgb(\"{key}\", {pin}, {pin_g}, {pin_b});"),
    }
}

fn ir_ac_parts(c: &Value) -> Parts {
    let key = c["key"].as_str().unwrap_or("");
    let pin = c.get("pin").and_then(|v| v.as_i64()).unwrap_or(0);
    Parts {
        include: String::new(),
        global: String::new(),
        setup: String::new(),
        reg: format!(
            "  dev.addAC(\"{key}\", {pin}, [](const AcState& s) {{\n    // TODO: encode s into IR frame on pin {pin}\n  }});"
        ),
    }
}

fn ir_tv_parts(c: &Value) -> Parts {
    let key = c["key"].as_str().unwrap_or("");
    let pin = c.get("pin").and_then(|v| v.as_i64()).unwrap_or(0);
    Parts {
        include: String::new(),
        global: String::new(),
        setup: String::new(),
        reg: format!(
            "  dev.addTV(\"{key}\", {pin}, [](const TvCommand& cmd) {{\n    // TODO: encode cmd into IR frame on pin {pin}\n  }});"
        ),
    }
}

fn aux_ac_parts(c: &Value) -> Parts {
    let key = c["key"].as_str().unwrap_or("");
    let email = c.get("auxEmail").and_then(|v| v.as_str()).unwrap_or("");
    let pass = c.get("auxPassword").and_then(|v| v.as_str()).unwrap_or("");
    let region = c.get("auxRegion").and_then(|v| v.as_str()).unwrap_or("usa");

    // The worker owns the cloud client: it keeps the login fresh while idle,
    // renews it when the cloud rejects it, retries the newest command for a
    // short while if the cloud is unreachable, and reports the link state on
    // `<key>/cloud` ("ok", or "<reason>: <detail>") plus the device log.
    let global = format!(
        "// ── AUX AC: {key} ────────────────────────────────────────────────────────────────
struct _AuxAcCmd_{key} {{ int power, temp, mode, fan, vswing, hswing; }};
static NexoraAuxCloud _auxAc_{key}(\"{email}\", \"{pass}\", \"{region}\");
static QueueHandle_t  _auxAcQ_{key} = nullptr;

static void _auxAcReport_{key}() {{
  static String _last;
  NexoraAuxResult _r = _auxAc_{key}.result();
  String _s = _r == NexoraAuxResult::Ok ? String(\"ok\")
            : String(nexoraAuxResultName(_r)) + \": \" + _auxAc_{key}.lastError();
  if (_s == _last) return;
  _last = _s;
  dev.postState(\"{key}/cloud\", _s);
  dev.postLog(\"[AuxAC:{key}] cloud \" + _s);
}}

static void _auxAcWorker_{key}(void*) {{
  const uint32_t _idleMs = 30000, _retryMs = 5000, _giveUpMs = 120000;
  bool _wifi = false, _pending = false;
  uint32_t _pendingSince = 0;
  _AuxAcCmd_{key} _cmd, _next;
  for (;;) {{
    if (WiFi.status() != WL_CONNECTED) {{ _wifi = false; vTaskDelay(500 / portTICK_PERIOD_MS); continue; }}
    if (!_wifi) {{ _wifi = true; _auxAc_{key}.resetBackoff(); }} // retry at once after a reconnect
    bool _ok = _auxAc_{key}.ensureSession();                    // logs in / renews when due
    _auxAcReport_{key}();
    // Wake on a command, or periodically to keep the session fresh / retry.
    uint32_t _wait = _pending ? _retryMs : _idleMs;
    // The queue is one deep and overwritten, so this is always the newest state.
    if (xQueueReceive(_auxAcQ_{key}, &_next, _wait / portTICK_PERIOD_MS) == pdTRUE) {{
      _cmd = _next; _pending = true; _pendingSince = millis();
      _ok = _auxAc_{key}.ensureSession();
    }}
    if (!_pending || !_ok) {{
      if (_pending && millis() - _pendingSince >= _giveUpMs) {{
        _pending = false;
        dev.postLog(\"[AuxAC:{key}] command dropped, cloud unavailable: \" + _auxAc_{key}.lastError());
      }}
      continue;
    }}
    bool _vs = (_cmd.vswing == 1 || _cmd.vswing == 3);
    bool _hs = (_cmd.hswing == 2 || _cmd.hswing == 3);
    if (_auxAc_{key}.setState(_cmd.power, _cmd.temp / 10.0f, _cmd.mode, _cmd.fan, _vs, _hs)) {{
      _pending = false;
    }} else if (millis() - _pendingSince >= _giveUpMs) {{
      _pending = false;
      dev.postLog(\"[AuxAC:{key}] command failed: \" + _auxAc_{key}.lastError());
    }}
    _auxAcReport_{key}();
  }}
}}"
    );

    let setup = format!(
        "  // One slot, overwritten: each command is the whole AC state, so the newest wins.
  _auxAcQ_{key} = xQueueCreate(1, sizeof(_AuxAcCmd_{key}));
  xTaskCreate(_auxAcWorker_{key}, \"auxac_{key}\", 16384, NULL, 1, NULL);"
    );

    let reg = format!(
        "  dev.addAC(\"{key}\", 0, [](const AcState& s) {{
    if (!_auxAcQ_{key}) return;
    int _mode = s.mode == \"Cool\" ? 0 : s.mode == \"Heat\" ? 1 :
                s.mode == \"Dry\"  ? 2 : s.mode == \"Fan\"  ? 3 : 4;
    int _fan  = s.fan  == \"Low\"  ? 1 : s.fan  == \"Mid\"  ? 2 :
                s.fan  == \"High\" ? 3 : s.fan  == \"Turbo\"? 4 :
                s.fan  == \"Quiet\"? 5 : 0;
    int _sw   = (s.swing == \"Vertical\" || s.swing == \"Both\") ? 1 : 0;
    int _sh   = (s.swing == \"Horizontal\" || s.swing == \"Both\") ? 2 : 0;
    _AuxAcCmd_{key} _c = {{ s.power == \"ON\" ? 1 : 0, s.temp * 10, _mode, _fan, _sw, _sh }};
    xQueueOverwrite(_auxAcQ_{key}, &_c);
  }});"
    );

    Parts {
        include: "#include \"NexoraAuxCloud.h\"".to_string(),
        global,
        setup,
        reg,
    }
}

// Static LG WebOS helper functions — emitted once per sketch when any LG TV is present.
const LG_TV_HELPERS: &str = r#"// ── LG WebOS helpers ────────────────────────────────────────────────────────────
static String _lgExtractKey(const String& json) {
  const char* m = "\"client-key\":\"";
  int s = json.indexOf(m); if (s < 0) return "";
  s += strlen(m); int e = json.indexOf("\"", s);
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
}"#;

fn lg_tv_parts(c: &Value, emit_helpers: bool) -> Parts {
    let key = c["key"].as_str().unwrap_or("");
    let ip = c.get("lgTvIp").and_then(|v| v.as_str()).unwrap_or("");
    let port = c.get("lgTvPort").and_then(|v| v.as_i64()).unwrap_or(3001);
    let mac_str = c.get("lgTvMac").and_then(|v| v.as_str()).unwrap_or("");
    let tv_key = c.get("lgTvKey").and_then(|v| v.as_str()).unwrap_or("");
    let mac_b = mac_bytes(mac_str);

    let mut global = String::new();
    if emit_helpers {
        global.push_str(LG_TV_HELPERS);
        global.push('\n');
    }

    // Per-key static declarations
    global.push_str(&format!(
        "// ── LG TV: {key} ────────────────────────────────────────────────────────────────\n"
    ));
    global.push_str(&format!(
        "static const char*    _lgIp_{key}    = \"{ip}\";\n"
    ));
    global.push_str(&format!("static const uint16_t _lgPort_{key}  = {port};\n"));
    global.push_str(&format!(
        "static const uint8_t  _lgMac_{key}[] = {{ {mac_b} }};\n"
    ));
    global.push_str(&format!(
        "static const char*    _lgKey_{key}   = \"{tv_key}\";\n"
    ));
    global.push_str(&format!("static const char* _lgApps_{key}[]   = {{\"youtube.leanback.v4\",\"netflix\",\"spotify-beehive\"}};\n"));
    global.push('\n');
    global.push_str(&format!(
        "struct _LgCmd_{key} {{ uint8_t kind; String val; }};\n"
    ));
    global.push_str(&format!("static QueueHandle_t _lgQ_{key} = nullptr;\n"));
    global.push('\n');

    // WoL helper
    global.push_str(&format!("static void _lgWoL_{key}() {{\n"));
    global.push_str("  uint8_t pkt[102]; memset(pkt, 0xFF, 6);\n");
    global.push_str(&format!(
        "  for (int i=0;i<16;i++) memcpy(&pkt[6+i*6], _lgMac_{key}, 6);\n"
    ));
    global.push_str("  WiFiUDP udp; udp.beginPacket(\"255.255.255.255\", 9); udp.write(pkt, 102); udp.endPacket();\n");
    global.push_str(&format!("  Serial.println(\"[LgTV:{key}] WoL sent\");\n"));
    global.push_str("}\n\n");

    // Worker task
    global.push_str(&format!("static void _lgTvWorker_{key}(void*) {{\n"));
    global.push_str("  Preferences prefs;\n");
    global.push_str(&format!("  prefs.begin(\"tv_{key}\", false);\n"));
    global.push_str(&format!(
        "  if (prefs.getString(\"key\",\"\").length()==0) prefs.putString(\"key\", _lgKey_{key});\n"
    ));
    global.push_str("  prefs.end();\n");
    global.push_str(&format!("  _LgCmd_{key} cmd;\n"));
    global.push_str("  for (;;) {\n");
    global.push_str(&format!(
        "    if (xQueueReceive(_lgQ_{key}, &cmd, portMAX_DELAY) != pdTRUE) continue;\n"
    ));
    global.push_str(&format!(
        "    if (cmd.kind == 0 && cmd.val == \"ON\") {{ _lgWoL_{key}(); continue; }}\n"
    ));
    global.push_str(&format!("    prefs.begin(\"tv_{key}\", true);\n"));
    global.push_str(&format!(
        "    String k = prefs.getString(\"key\", _lgKey_{key}); prefs.end();\n"
    ));
    global.push_str("    WiFiClientSecure cl; cl.setInsecure(); cl.setTimeout(12);\n");
    global.push_str(&format!(
        "    if (!cl.connect(_lgIp_{key}, _lgPort_{key})) {{\n"
    ));
    global.push_str(&format!(
        "      Serial.println(\"[LgTV:{key}] connect failed\"); continue;\n"
    ));
    global.push_str("    }\n");
    global.push_str(&format!(
        "    cl.printf(\"GET / HTTP/1.1\\r\\nHost: %s:%d\\r\\nUpgrade: websocket\\r\\n\"\n\
         \"Connection: Upgrade\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\n\"\n\
         \"Sec-WebSocket-Version: 13\\r\\n\\r\\n\", _lgIp_{key}, _lgPort_{key});\n"
    ));
    global.push_str("    String hdr=\"\"; uint32_t dl=millis()+5000;\n");
    global.push_str("    while (!hdr.endsWith(\"\\r\\n\\r\\n\") && millis()<dl) {\n");
    global.push_str("      if (cl.available()) hdr+=(char)cl.read(); else delay(5);\n");
    global.push_str("    }\n");
    global.push_str("    if (!hdr.startsWith(\"HTTP/1.1 101\")) { cl.stop(); continue; }\n");
    // Registration message (key = runtime client key from Preferences, not the component key)
    global.push_str(
        "    String reg = String(\"{\\\"type\\\":\\\"register\\\",\\\"id\\\":\\\"r0\\\",\"\n",
    );
    global.push_str("      \"\\\"payload\\\":{\\\"forcePairing\\\":false,\\\"pairingType\\\":\\\"PROMPT\\\",\"\n");
    global.push_str("      \"\\\"client-key\\\":\\\"\") + k + \"\\\",\" +\n");
    global.push_str(
        "      \"\\\"manifest\\\":{\\\"manifestVersion\\\":1,\\\"appVersion\\\":\\\"1.1\\\",\"\n",
    );
    global.push_str("      \"\\\"signed\\\":{\\\"created\\\":\\\"20140509\\\",\\\"appId\\\":\\\"com.lge.test\\\",\"\n");
    global.push_str("      \"\\\"vendorId\\\":\\\"com.lge\\\",\"\n");
    global.push_str(
        "      \"\\\"permissions\\\":[\\\"TEST_SECURE\\\",\\\"CONTROL_INPUT_TEXT\\\",\"\n",
    );
    global.push_str("      \"\\\"CONTROL_MOUSE_AND_KEYBOARD\\\",\\\"READ_INSTALLED_APPS\\\",\"\n");
    global.push_str("      \"\\\"CONTROL_POWER\\\",\\\"READ_CURRENT_CHANNEL\\\"]},\"\n");
    global.push_str("      \"\\\"permissions\\\":[\\\"LAUNCH\\\",\\\"CONTROL_AUDIO\\\",\"\n");
    global.push_str("      \"\\\"CONTROL_POWER\\\",\\\"READ_RUNNING_APPS\\\",\"\n");
    global.push_str(
        "      \"\\\"READ_TV_CHANNEL_LIST\\\",\\\"WRITE_NOTIFICATION_TOAST\\\"]}}}}\";\n",
    );
    global.push_str("    _lgWsSend(cl, reg);\n");
    global.push_str("    bool ok = false;\n");
    global.push_str("    for (int i=0;i<6&&!ok;i++) {\n");
    global.push_str("      String msg = _lgWsRead(cl, 3000);\n");
    global.push_str("      if (msg.indexOf(\"\\\"registered\\\"\")>=0) {\n");
    global.push_str("        ok = true;\n");
    global.push_str("        String nk = _lgExtractKey(msg);\n");
    global.push_str("        if (nk.length()>0 && nk!=k) {\n");
    global.push_str(&format!(
        "          Preferences p; p.begin(\"tv_{key}\",false); p.putString(\"key\",nk); p.end();\n"
    ));
    global.push_str("        }\n");
    global.push_str("      }\n");
    global.push_str("    }\n");
    global.push_str("    if (!ok) { cl.stop(); continue; }\n");
    global.push_str("    String cmdMsg;\n");
    global.push_str("    if (cmd.kind == 0)      cmdMsg = \"{\\\"id\\\":\\\"c1\\\",\\\"type\\\":\\\"request\\\",\"\n");
    global.push_str(
        "                                       \"\\\"uri\\\":\\\"ssap://system/turnOff\\\"}\";\n",
    );
    global.push_str("    else if (cmd.kind == 1) {\n");
    global.push_str("      int idx = cmd.val==\"Netflix\"?1:cmd.val==\"Spotify\"?2:0;\n");
    global.push_str(&format!(
        "      cmdMsg = String(\"{{\\\"id\\\":\\\"c1\\\",\\\"type\\\":\\\"request\\\",\"\n\
         \"\\\"uri\\\":\\\"ssap://system.launcher/launch\\\",\"\n\
         \"\\\"payload\\\":{{\\\"id\\\":\\\"\") + _lgApps_{key}[idx] + \"\\\"}}}}\";\n"
    ));
    global.push_str("    } else if (cmd.kind == 2) {\n");
    global.push_str(
        "      cmdMsg = String(\"{\\\"id\\\":\\\"c1\\\",\\\"type\\\":\\\"request\\\",\"\n\
         \"\\\"uri\\\":\\\"ssap://audio/setVolume\\\",\"\n\
         \"\\\"payload\\\":{\\\"volume\\\":\") + cmd.val + \"}}\";\n",
    );
    global.push_str("    }\n");
    global.push_str("    if (cmdMsg.length()>0) { _lgWsSend(cl, cmdMsg); _lgWsRead(cl, 2000); }\n");
    global.push_str("    cl.stop();\n");
    global.push_str("  }\n");
    global.push_str("}");

    let setup = format!(
        "  _lgQ_{key} = xQueueCreate(4, sizeof(_LgCmd_{key}));
  xTaskCreate(_lgTvWorker_{key}, \"lgtv_{key}\", 12288, NULL, 1, NULL);"
    );

    let reg = format!(
        "  dev.addTV(\"{key}\", 0, [](const TvCommand& cmd) {{
    if (!_lgQ_{key}) return;
    uint8_t _k = cmd.kind==\"power\"?0:cmd.kind==\"app\"?1:2;
    _LgCmd_{key} _c = {{_k, cmd.value}};
    xQueueSend(_lgQ_{key}, &_c, 0);
  }});"
    );

    Parts {
        include: "#include <Preferences.h>\n#include <WiFi.h>".to_string(),
        global,
        setup,
        reg,
    }
}

fn component_parts(c: &Value, lg_helpers_emitted: &mut bool) -> Parts {
    let comp_type = c.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match comp_type {
        "toggle" => toggle_parts(c),
        "sensor" | "gauge" => gauge_parts(c),
        "dimmer" => dimmer_parts(c),
        "rgb" => rgb_parts(c),
        "ac" => {
            if c.get("acProtocol").and_then(|v| v.as_str()) == Some("aux_cloud") {
                aux_ac_parts(c)
            } else {
                ir_ac_parts(c)
            }
        }
        "tv" => {
            if c.get("tvProtocol").and_then(|v| v.as_str()) == Some("lg_webos") {
                let emit = !*lg_helpers_emitted;
                *lg_helpers_emitted = true;
                lg_tv_parts(c, emit)
            } else {
                ir_tv_parts(c)
            }
        }
        other => Parts {
            include: String::new(),
            global: String::new(),
            setup: String::new(),
            reg: format!("  // unsupported component type: {other}"),
        },
    }
}

/// Generate the managed regions for a device config.
///
/// Region ids:
/// - `includes` / `identity` / `bringup` — **structural**: regenerated wholesale
///   (mechanical or credential content the user shouldn't hand-own).
/// - `cg:<key>` — a component's file-scope globals (workers/helpers), when any.
/// - `cs:<key>` — a component's setup lines (tasks + `dev.addX(...)` registration).
///
/// Per-component ids are what make "Sync components" conflict-free: adding a
/// component only inserts its `cg:`/`cs:` regions; removing one drops just those;
/// existing components' regions (and everything between them) are left untouched.
pub fn generate_regions(cfg: &Value) -> Vec<super::regions::Region> {
    use super::regions::Region;
    let comps = cfg
        .get("components")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut lg_helpers_emitted = false;
    let mut inc_seen = std::collections::HashSet::new();
    let mut inc_lines: Vec<String> = Vec::new();
    let mut comp_regions: Vec<Region> = Vec::new();

    for c in &comps {
        let key = c.get("key").and_then(|v| v.as_str()).unwrap_or("");
        let p = component_parts(c, &mut lg_helpers_emitted);

        for line in p.include.lines() {
            if !line.is_empty() && inc_seen.insert(line.to_string()) {
                inc_lines.push(line.to_string());
            }
        }
        if !p.global.is_empty() {
            comp_regions.push(Region::new(format!("cg:{key}"), p.global));
        }
        let mut setup = String::new();
        if !p.setup.is_empty() {
            setup.push_str(&p.setup);
            setup.push('\n');
        }
        setup.push_str(&p.reg);
        comp_regions.push(Region::new(format!("cs:{key}"), setup));

        // The schedule gets its own region because, unlike `cs:`, it is data the
        // app owns end to end — editing a window in the UI has to reach an
        // already-seeded sketch, which a user-editable region would never allow.
        // Emitted only when there is a schedule, so sketches without one stay clean.
        let startup = startup_lines(key, c);
        if !startup.is_empty() {
            comp_regions.push(Region::new(format!("cst:{key}"), startup));
        }
    }

    if cfg.get("pinnedRoots").and_then(|v| v.as_bool()).unwrap_or(false) {
        inc_lines.push("#include \"nexora_roots.h\"".to_string());
    }
    let mut regions = vec![
        Region::new("includes", inc_lines.join("\n")),
        Region::new("identity", identity_block(cfg)),
        Region::new("clock", clock_block(cfg)),
    ];
    regions.extend(comp_regions);
    regions.push(Region::new("bringup", "  dev.enableLan();\n  dev.begin();"));
    regions
}

/// Timezone for the startup rules. A POSIX TZ string, not an IANA name: newlib
/// on the ESP32 has no tz database, so the DST transition dates have to travel
/// with it. The app derives it from the browser's zone (see startup.ts).
fn clock_block(cfg: &Value) -> String {
    let tz = cfg.get("tz").and_then(|v| v.as_str()).unwrap_or("UTC0");
    format!("  dev.setTimezone(\"{}\");", c_str_lit(tz))
}

/// True if a region id names structural content that is safe to regenerate
/// wholesale on every sync (as opposed to per-component code the user may edit).
pub fn is_structural(id: &str) -> bool {
    matches!(id, "includes" | "identity" | "clock" | "bringup") || id.starts_with("cst:")
}

/// Build the `DeviceOptions`/`NexoraDevice` identity block from the config.
/// Wi-Fi credentials are intentionally omitted — they aren't stored in the sketch;
/// the device receives them at runtime via BLE provisioning.
pub(crate) fn identity_block(cfg: &Value) -> String {
    let broker = cfg
        .get("broker")
        .and_then(|v| v.as_str())
        .unwrap_or(crate::defaults::DEVICE_BROKER);
    let mqtt_port = cfg.get("mqttPort").and_then(|v| v.as_i64()).unwrap_or(8883);
    let user_id = cfg.get("userId").and_then(|v| v.as_str()).unwrap_or("");
    // Units we sold trust only our pinned roots (firmware/sketch/nexora_roots.h).
    let ca_cert = if cfg.get("pinnedRoots").and_then(|v| v.as_bool()).unwrap_or(false) {
        "\n  .caCert     = NEXORA_ROOT_CAS,"
    } else {
        ""
    };
    let device_id = cfg.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
    let fw_version = cfg
        .get("fwVersion")
        .and_then(|v| v.as_str())
        .unwrap_or("0.0.0");
    let mqtt_tls = if cfg.get("mqttTls").and_then(|v| v.as_bool()).unwrap_or(true) {
        "true"
    } else {
        "false"
    };
    let led_pin = cfg
        .get("statusLedPin")
        .and_then(|v| v.as_i64())
        .unwrap_or(-1);
    let led_low = if cfg
        .get("statusLedActiveLow")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        "true"
    } else {
        "false"
    };

    format!(
        "static const DeviceOptions OPTS = {{
  .broker     = \"{broker}\",
  .mqttPort   = {mqtt_port},
  .userId     = \"{user_id}\",
  .mqttSecret = \"{SECRET_MASK}\",
  .deviceId   = \"{device_id}\",
  .lanKey     = \"{SECRET_MASK}\",
  .fwVersion  = \"{fw_version}\",
  .mqttTls    = {mqtt_tls},{ca_cert}
  .otaPubKey  = NEXORA_OTA_PUBLIC_KEY,
  .statusLedPin = {led_pin},
  .statusLedActiveLow = {led_low},
}};

NexoraDevice dev(OPTS);"
    )
}

/// Sets the `.fwVersion` the device reports to `version`, touching only that
/// line of the `identity` region. Builds compile the stored sketch as saved, so
/// without this every image would report whatever version the sketch was seeded
/// with, and the backend couldn't tell an applied update from a rollback.
/// None if the sketch has no identity region with a `.fwVersion` line.
pub fn stamp_version(source: &str, version: &str) -> Option<String> {
    let mut found = false;
    let stamped = super::regions::map_body(source, "identity", |body| {
        body.split('\n')
            .map(|line| match line.trim_start().strip_prefix(".fwVersion") {
                Some(_) => {
                    found = true;
                    let indent = &line[..line.len() - line.trim_start().len()];
                    format!("{indent}.fwVersion  = \"{}\",", c_str_lit(version))
                }
                None => line.to_string(),
            })
            .collect::<Vec<_>>()
            .join("\n")
    })?;
    found.then_some(stamped)
}

/// What a sketch shows instead of the device's secrets (its MQTT secret and
/// LAN key). They are never stored in a sketch or sent to a client:
/// `with_secrets` puts the real ones in only for the copy that is compiled.
pub const SECRET_MASK: &str = "***";

/// The `identity` lines that hold a secret.
const SECRET_FIELDS: [&str; 2] = [".mqttSecret", ".lanKey"];

/// Sets the secret lines of the `identity` region (`.mqttSecret`, then
/// `.lanKey`) to `values`: the real ones for a build, `SECRET_MASK` for
/// anything stored or shown. None if the sketch has no identity region with a
/// `.mqttSecret` line; a missing `.lanKey` (older sketches) is left out.
pub fn with_secrets(source: &str, values: [&str; 2]) -> Option<String> {
    let mut found = false;
    let set = super::regions::map_body(source, "identity", |body| {
        body.split('\n')
            .map(|line| {
                let trimmed = line.trim_start();
                let field = SECRET_FIELDS.iter().position(|f| {
                    trimmed.strip_prefix(f).is_some_and(|rest| rest.trim_start().starts_with('='))
                });
                match field {
                    Some(i) => {
                        found |= i == 0;
                        let indent = &line[..line.len() - trimmed.len()];
                        format!("{indent}{:<11} = \"{}\",", SECRET_FIELDS[i], c_str_lit(values[i]))
                    }
                    None => line.to_string(),
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    })?;
    found.then_some(set)
}

/// `source` with its secrets masked, for storing and showing.
pub fn masked(source: &str) -> String {
    with_secrets(source, [SECRET_MASK; 2]).unwrap_or_else(|| source.to_string())
}

/// Render a fresh sketch that seeds a device's editable source. The generated
/// component regions are laid out with user-editable gaps between them; every
/// line is editable — `regions::sync` later inserts/removes component regions
/// without disturbing the user's code.
pub fn render(cfg: &Value) -> String {
    use super::regions::wrap;
    let regs = generate_regions(cfg);
    let body = |id: &str| {
        regs.iter()
            .find(|r| r.id == id)
            .map(|r| r.body.clone())
            .unwrap_or_default()
    };
    let wrapped = |id: &str| wrap(id, &body(id));

    let globals = regs
        .iter()
        .filter(|r| r.id.starts_with("cg:"))
        .map(|r| wrap(&r.id, &r.body))
        .collect::<Vec<_>>()
        .join("\n\n");

    let setup = {
        // The timezone has to be set before any startup rule is evaluated, and
        // evaluation happens inside begin() — so: clock, registrations, bringup.
        let mut blocks: Vec<String> = vec![wrapped("clock")];
        blocks.extend(
            regs.iter()
                .filter(|r| r.id.starts_with("cs:") || r.id.starts_with("cst:"))
                .map(|r| wrap(&r.id, &r.body)),
        );
        blocks.push(wrapped("bringup"));
        blocks.join("\n")
    };

    format!(
        "// Nexora firmware — shaded \"nexora:managed\" regions are maintained by \"Sync components\".
// You can edit anything, including generated code; adding a component won't touch your edits.
#include <NexoraDevice.h>
#include \"ota_public_key.h\"
{includes}
using namespace nexora;

{identity}

{globals}

// ─── Your code: add helpers, globals and callbacks here ───────────────────────

void setup() {{
{setup}

  // Your setup code here (runs once, after Nexora is initialised).
}}

void loop() {{
  dev.loop();

  // Your loop code here (runs continuously).
}}
",
        includes = wrapped("includes"),
        identity = wrapped("identity"),
        globals = globals,
        setup = setup,
    )
}

pub fn needs_aux_cloud(cfg: &Value) -> bool {
    cfg.get("components")
        .and_then(|v| v.as_array())
        .map(|comps| {
            comps.iter().any(|c| {
                c.get("type").and_then(|v| v.as_str()) == Some("ac")
                    && c.get("acProtocol").and_then(|v| v.as_str()) == Some("aux_cloud")
            })
        })
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::super::regions::sync;
    use super::*;
    use serde_json::json;

    fn cfg(components: Value) -> Value {
        json!({
            "wifiSsid": "net", "wifiPass": "pw", "deviceId": "dev1",
            "userId": "u1", "fwVersion": "1.0.0",
            "components": components,
        })
    }

    #[test]
    fn the_secret_goes_in_only_for_the_build() {
        let src = render(&cfg(json!([])));
        assert!(src.contains(".mqttSecret = \"***\","), "rendered masked");
        assert!(src.contains(".lanKey     = \"***\","), "rendered masked");
        let user_edit = src.replace("void loop() {", "// mine\nvoid loop() {");
        let built = with_secrets(&user_edit, ["s3cr\"t", "lk"]).unwrap();
        assert!(built.contains(".mqttSecret = \"s3cr\\\"t\","), "{built}");
        assert!(built.contains(".lanKey     = \"lk\","), "{built}");
        assert_eq!(masked(&built), user_edit, "masking undoes it, and nothing else changes");
        assert!(with_secrets("void setup() {}\nvoid loop() {}", ["x", "y"]).is_none());
    }

    #[test]
    fn stamp_version_rewrites_only_the_version_line() {
        let src = render(&cfg(json!([])));
        let user_edit = src.replace("void loop() {", "// mine\nvoid loop() {");
        let stamped = stamp_version(&user_edit, "0.0.54321").unwrap();
        assert!(stamped.contains(".fwVersion  = \"0.0.54321\","));
        assert!(!stamped.contains("\"1.0.0\""));
        assert_eq!(
            stamped.replace("0.0.54321", "1.0.0"),
            user_edit,
            "everything but the version is left as saved"
        );
        assert!(stamp_version("void setup() {}\nvoid loop() {}", "1").is_none());
    }

    #[test]
    fn rendered_sketch_is_a_fixed_point_of_sync() {
        let c = cfg(json!([
            { "type": "toggle", "key": "led", "pin": 4, "activeLow": false },
            { "type": "sensor", "key": "temp", "sensorType": "dht22", "pin": 15 },
        ]));
        let seed = render(&c);
        let synced = sync(&seed, &generate_regions(&c), is_structural);
        assert_eq!(seed, synced, "seeding then syncing must be a no-op");
    }

    #[test]
    fn adding_a_component_preserves_user_edits_including_generated_code() {
        let base = cfg(json!([{ "type": "toggle", "key": "led", "pin": 4 }]));
        // User edits their own code AND a generated component line.
        let edited = render(&base)
            .replace(
                "  // Your loop code here (runs continuously).",
                "  myCustomTick();  // user edit",
            )
            .replace(
                "dev.addToggle(\"led\", 4, false);",
                "dev.addToggle(\"led\", 4, false);  // hand-tuned",
            );
        // Now they add a second component and sync.
        let with_two = cfg(json!([
            { "type": "toggle", "key": "led", "pin": 4 },
            { "type": "dimmer", "key": "fan", "pin": 7 },
        ]));
        let out = sync(&edited, &generate_regions(&with_two), is_structural);
        assert!(out.contains("myCustomTick();"), "user code preserved");
        assert!(out.contains("// hand-tuned"), "edit to generated code preserved");
        assert!(out.contains("dev.addDimmer(\"fan\", 7);"), "new component inserted");
    }

    #[test]
    fn startup_rules_are_emitted_into_the_components_region() {
        let c = cfg(json!([{
            "type": "toggle", "key": "led", "pin": 4,
            "startup": {
                "tz": "GMT0BST,M3.5.0/1,M10.5.0",
                "fallback": "ON",
                "rules": [
                    { "from": "18:00", "to": "23:30", "value": "ON" },
                    { "from": "23:30", "to": "18:00", "value": "OFF" },
                ],
            },
        }]));
        let out = render(&c);
        assert!(out.contains("dev.addStartupRule(\"led\", \"18:00\", \"23:30\", \"ON\");"));
        assert!(out.contains("dev.addStartupRule(\"led\", \"23:30\", \"18:00\", \"OFF\");"));
        assert!(out.contains("dev.setStartupFallback(\"led\", \"ON\");"));
        // Registration must come before the rule that refers to it.
        assert!(
            out.find("dev.addToggle(\"led\"").unwrap() < out.find("dev.addStartupRule").unwrap()
        );
    }

    #[test]
    fn timezone_is_set_before_bringup() {
        let mut c = cfg(json!([{ "type": "toggle", "key": "led", "pin": 4 }]));
        c["tz"] = json!("EST5EDT,M3.2.0,M11.1.0");
        let out = render(&c);
        assert!(out.contains("dev.setTimezone(\"EST5EDT,M3.2.0,M11.1.0\");"));
        assert!(out.find("dev.setTimezone").unwrap() < out.find("dev.begin();").unwrap());
    }

    #[test]
    fn timezone_defaults_to_utc_when_absent() {
        let out = render(&cfg(json!([])));
        assert!(out.contains("dev.setTimezone(\"UTC0\");"));
    }

    #[test]
    fn ac_startup_payload_is_escaped() {
        let c = cfg(json!([{
            "type": "ac", "key": "ac", "pin": 23,
            "startup": { "rules": [
                { "from": "00:00", "to": "00:00", "value": "{\"power\":\"OFF\"}" },
            ]},
        }]));
        let out = render(&c);
        assert!(out.contains(r#"dev.addStartupRule("ac", "00:00", "00:00", "{\"power\":\"OFF\"}");"#));
    }

    #[test]
    fn components_without_startup_config_emit_no_rules() {
        let out = render(&cfg(json!([{ "type": "toggle", "key": "led", "pin": 4 }])));
        assert!(!out.contains("addStartupRule"));
        assert!(!out.contains("setStartupFallback"));
    }

    #[test]
    fn editing_a_schedule_rewrites_only_that_components_region() {
        let before = cfg(json!([
            { "type": "toggle", "key": "led", "pin": 4 },
            { "type": "dimmer", "key": "fan", "pin": 7 },
        ]));
        let edited = render(&before).replace(
            "  // Your loop code here (runs continuously).",
            "  myCustomTick();  // user edit",
        );

        let after = cfg(json!([
            { "type": "toggle", "key": "led", "pin": 4,
              "startup": { "rules": [{ "from": "18:00", "to": "23:00", "value": "ON" }] } },
            { "type": "dimmer", "key": "fan", "pin": 7 },
        ]));
        let out = sync(&edited, &generate_regions(&after), is_structural);

        assert!(out.contains("dev.addStartupRule(\"led\", \"18:00\", \"23:00\", \"ON\");"));
        assert!(out.contains("myCustomTick();"), "user code preserved");
        assert!(out.contains("dev.addDimmer(\"fan\", 7);"), "other component untouched");
    }

    /// Pins the app→codegen contract with config captured verbatim from the
    /// editor in a browser (Asia/Jerusalem, a toggle with an evening window and
    /// a wrap-midnight night window). If the UI's shape drifts, this fails.
    #[test]
    fn config_captured_from_the_editor_renders() {
        // r##"…"## because the colour literal contains `"#`, which would close a
        // plain raw string early.
        let component: Value = serde_json::from_str(
            r##"{
              "color": "#a78bfa",
              "pin": 4,
              "startup": {
                "tz": "STD-2DST-3,M3.4.4/26,M10.5.0",
                "fallback": "ON",
                "rules": [
                  { "from": "18:00", "to": "23:00", "value": "ON" },
                  { "from": "23:00", "to": "06:00", "value": "OFF" }
                ]
              }
            }"##,
        )
        .unwrap();

        // What build_config_json makes of that row.
        let mut entry = json!({ "type": "toggle", "key": "led", "pin": 4, "activeLow": false });
        entry["startup"] = component["startup"].clone();
        let mut cfg = cfg(json!([entry]));
        cfg["tz"] = component["startup"]["tz"].clone();

        let out = render(&cfg);
        assert!(out.contains(r#"dev.setTimezone("STD-2DST-3,M3.4.4/26,M10.5.0");"#));
        assert!(out.contains(r#"dev.addStartupRule("led", "18:00", "23:00", "ON");"#));
        assert!(out.contains(r#"dev.addStartupRule("led", "23:00", "06:00", "OFF");"#));
        assert!(out.contains(r#"dev.setStartupFallback("led", "ON");"#));
        // And the whole thing is still a fixed point of a sync.
        assert_eq!(out, sync(&out, &generate_regions(&cfg), is_structural));
    }

    #[test]
    fn clearing_a_schedule_removes_its_region() {
        let with = cfg(json!([{
            "type": "toggle", "key": "led", "pin": 4,
            "startup": { "rules": [{ "from": "18:00", "to": "23:00", "value": "ON" }] },
        }]));
        let seed = render(&with);
        assert!(seed.contains("addStartupRule"));

        let without = cfg(json!([{ "type": "toggle", "key": "led", "pin": 4 }]));
        let out = sync(&seed, &generate_regions(&without), is_structural);
        assert!(!out.contains("addStartupRule"), "emptied schedule is gone");
        assert!(!out.contains("id=cst:led"), "and so is its region");
        assert!(out.contains("dev.addToggle(\"led\", 4"), "component itself stays");
    }

    #[test]
    fn clock_region_is_added_to_a_sketch_that_predates_it() {
        // A sketch seeded before startup states existed: no `clock` region.
        let c = cfg(json!([{ "type": "toggle", "key": "led", "pin": 4 }]));
        let legacy = render(&c).replace(
            &crate::ota::regions::wrap("clock", "  dev.setTimezone(\"UTC0\");"),
            "",
        );
        assert!(!legacy.contains("setTimezone"), "precondition: region removed");

        let out = sync(&legacy, &generate_regions(&c), is_structural);
        assert!(out.contains("dev.setTimezone(\"UTC0\");"), "clock region inserted");
        // It must land inside setup(), before begin() — not at file scope.
        let tz = out.find("dev.setTimezone").unwrap();
        assert!(out.find("void setup(").unwrap() < tz);
        assert!(tz < out.find("dev.begin();").unwrap());
    }

    #[test]
    fn removing_a_component_drops_only_its_region() {
        let two = cfg(json!([
            { "type": "toggle", "key": "led", "pin": 4 },
            { "type": "dimmer", "key": "fan", "pin": 7 },
        ]));
        let seed = render(&two);
        let one = cfg(json!([{ "type": "toggle", "key": "led", "pin": 4 }]));
        let out = sync(&seed, &generate_regions(&one), is_structural);
        assert!(!out.contains("dev.addDimmer"), "removed component gone");
        assert!(out.contains("dev.addToggle(\"led\", 4"), "kept component stays");
    }

    #[test]
    fn aux_ac_worker_keeps_its_cloud_session_alive() {
        let c = cfg(json!([{
            "type": "ac", "key": "ac", "acProtocol": "aux_cloud",
            "auxEmail": "me@example.com", "auxPassword": "pw", "auxRegion": "eu",
        }]));
        let out = render(&c);
        assert!(out.contains("#include \"NexoraAuxCloud.h\""));
        assert!(out.contains(r#"_auxAc_ac("me@example.com", "pw", "eu")"#));
        // Not a one-shot begin(): the worker re-establishes the session itself,
        // wakes up while idle to renew it, and resets the backoff after Wi-Fi returns.
        assert!(out.contains("_auxAc_ac.ensureSession()"));
        assert!(out.contains("_auxAc_ac.resetBackoff()"));
        assert!(!out.contains("portMAX_DELAY"), "worker must not block forever on the queue");
        // Latest command wins by construction: a one-slot queue that's overwritten.
        assert!(out.contains("_auxAcQ_ac = xQueueCreate(1, "));
        assert!(out.contains("xQueueOverwrite(_auxAcQ_ac, &_c);"));
        // Failures are reported, not swallowed.
        assert!(out.contains(r#"dev.postState("ac/cloud", _s)"#));
        assert!(needs_aux_cloud(&c));
    }
}


