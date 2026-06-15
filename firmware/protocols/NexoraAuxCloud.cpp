#include "NexoraAuxCloud.h"
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include "mbedtls/md.h"
#include "mbedtls/aes.h"
#include "mbedtls/base64.h"
#include <time.h>

// ── Constants (reverse-engineered from AUX Android app) ──────────────────────
static const uint8_t AES_IV[16] = {
    0xEA,0xAA,0xAA,0x3A,0xBB,0x58,0x62,0xA2,
    0x19,0x18,0xB5,0x77,0x1D,0x16,0x15,0xAA
};
static const char TS_KEY[]   = "kdixkdqp54545^#*";
static const char PWD_KEY[]  = "4969fj#k23#";
static const char BODY_KEY[] = "xgx3d*fe3478$ukx";
static const char LIC_ID[]   = "3c015b249dd66ef0f11f9bef59ecd737";
static const char CO_ID[]    = "48eb1b36cf0202ab2ef07b880ecda60d";
static const char LICENSE[]  =
    "PAFbJJ3WbvDxH5vvWezXN5BujETtH/iuTtIIW5CE/SeHN7oNKqnEajgljTcL0fBQQ"
    "WM0XAAAAAAnBhJyhMi7zIQMsUcwR/PEwGA3uB5HLOnr+xRrci+FwHMkUtK7v4yo0Z"
    "Ha+jPvb6djelPP893k7SagmffZmOkLSOsbNs8CAqsu8HuIDs2mDQAAAAA=";
static const char APP_VER[]  = "2.2.10.456537160";
static const char UAGENT[]   =
    "Dalvik/2.1.0 (Linux; U; Android 12; SM-G991B Build/SP1A.210812.016)";
static const char EU_URL[]   = "https://app-service-deu-f0e9ebbb.smarthomecs.de";
static const char USA_URL[]  = "https://app-service-usa-fd7cc04c.smarthomecs.com";

NexoraAuxCloud::NexoraAuxCloud(const char* email, const char* password, const char* region)
    : _email(email), _password(password) {
    _url = (strcmp(region, "eu") == 0) ? EU_URL : USA_URL;
}

bool NexoraAuxCloud::begin() {
    if (!_login()) return false;
    delay(1000);
    if (!_discoverDevice()) return false;
    _ready = true;
    return true;
}

// ── Crypto helpers ────────────────────────────────────────────────────────────

String NexoraAuxCloud::_sha1Hex(const String& s) {
    uint8_t out[20];
    mbedtls_md_context_t ctx;
    mbedtls_md_init(&ctx);
    mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA1), 0);
    mbedtls_md_starts(&ctx);
    mbedtls_md_update(&ctx, (const uint8_t*)s.c_str(), s.length());
    mbedtls_md_finish(&ctx, out);
    mbedtls_md_free(&ctx);
    return _toHex(out, 20);
}

void NexoraAuxCloud::_md5Raw(const uint8_t* data, size_t len, uint8_t out[16]) {
    mbedtls_md_context_t ctx;
    mbedtls_md_init(&ctx);
    mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_MD5), 0);
    mbedtls_md_starts(&ctx);
    mbedtls_md_update(&ctx, data, len);
    mbedtls_md_finish(&ctx, out);
    mbedtls_md_free(&ctx);
}

String NexoraAuxCloud::_toHex(const uint8_t* data, size_t len) {
    String r; r.reserve(len * 2);
    char buf[3];
    for (size_t i = 0; i < len; i++) { snprintf(buf, sizeof(buf), "%02x", data[i]); r += buf; }
    return r;
}

String NexoraAuxCloud::_b64Enc(const uint8_t* data, size_t len) {
    size_t outLen = ((len + 2) / 3) * 4 + 4;
    uint8_t* buf = new uint8_t[outLen];
    size_t written = 0;
    mbedtls_base64_encode(buf, outLen, &written, data, len);
    String r((char*)buf, written);
    delete[] buf;
    return r;
}

bool NexoraAuxCloud::_b64Dec(const String& in, uint8_t* out, size_t& outLen) {
    size_t maxOut = ((in.length() + 3) / 4) * 3;
    return mbedtls_base64_decode(out, maxOut, &outLen,
        (const uint8_t*)in.c_str(), in.length()) == 0;
}

std::vector<uint8_t> NexoraAuxCloud::_aesEncrypt(const uint8_t key[16],
                                                   const uint8_t* data, size_t len) {
    size_t padded = ((len + 15) / 16) * 16;
    std::vector<uint8_t> buf(padded, 0);
    memcpy(buf.data(), data, len);
    uint8_t iv[16]; memcpy(iv, AES_IV, 16);
    mbedtls_aes_context aes;
    mbedtls_aes_init(&aes);
    mbedtls_aes_setkey_enc(&aes, key, 128);
    std::vector<uint8_t> result(padded);
    mbedtls_aes_crypt_cbc(&aes, MBEDTLS_AES_ENCRYPT, padded, iv, buf.data(), result.data());
    mbedtls_aes_free(&aes);
    return result;
}

String NexoraAuxCloud::_urlEncode(const String& s) {
    String r; r.reserve(s.length() * 3);
    char buf[4];
    for (size_t i = 0; i < s.length(); i++) {
        char c = s[i];
        if (isalnum((uint8_t)c) || c == '-' || c == '_' || c == '.' || c == '~') r += c;
        else { snprintf(buf, sizeof(buf), "%%%02X", (uint8_t)c); r += buf; }
    }
    return r;
}

// ── Standard HTTP headers ─────────────────────────────────────────────────────
void NexoraAuxCloud::_addStdHeaders(HTTPClient& http) {
    http.addHeader("Content-Type",  "application/x-java-serialized-object");
    http.addHeader("licenseId",     LIC_ID);
    http.addHeader("lid",           LIC_ID);
    http.addHeader("language",      "en");
    http.addHeader("appVersion",    APP_VER);
    http.addHeader("User-Agent",    UAGENT);
    http.addHeader("system",        "android");
    http.addHeader("appPlatform",   "android");
    http.addHeader("loginsession",  _loginsession);
    http.addHeader("userid",        _userid);
}

// ── Login ─────────────────────────────────────────────────────────────────────
bool NexoraAuxCloud::_login() {
    time_t now = time(nullptr);
    if (now < 1000000000L) { Serial.println("[AuxAC] NTP not ready"); return false; }

    String shaPass = _sha1Hex(String(_password) + PWD_KEY);
    String payload = String("{\"email\":\"") + _email
                   + "\",\"password\":\"" + shaPass
                   + "\",\"companyid\":\"" + CO_ID
                   + "\",\"lid\":\"" + LIC_ID + "\"}";

    String tokenInput = payload + BODY_KEY;
    uint8_t tokenMd5[16];
    _md5Raw((const uint8_t*)tokenInput.c_str(), tokenInput.length(), tokenMd5);
    String token = _toHex(tokenMd5, 16);

    String tsStr = String((long)now);
    uint8_t aesKey[16];
    _md5Raw((const uint8_t*)(tsStr + TS_KEY).c_str(), (tsStr + TS_KEY).length(), aesKey);

    auto enc = _aesEncrypt(aesKey, (const uint8_t*)payload.c_str(), payload.length());

    WiFiClientSecure client; client.setInsecure();
    HTTPClient http; http.setTimeout(10000);
    http.begin(client, String(_url) + "/account/login");
    _addStdHeaders(http);
    http.addHeader("timestamp", tsStr);
    http.addHeader("token",     token);
    int code = http.POST(enc.data(), enc.size());
    String resp = http.getString();
    http.end();

    if (code != 200) { Serial.printf("[AuxAC] login HTTP %d\n", code); return false; }
    JsonDocument doc;
    if (deserializeJson(doc, resp) || doc["status"].as<int>() != 0) {
        Serial.printf("[AuxAC] login failed: %s\n", resp.c_str()); return false;
    }
    _loginsession = doc["loginsession"].as<String>();
    _userid       = doc["userid"].as<String>();
    Serial.println("[AuxAC] login OK");
    return true;
}

// ── Device discovery ──────────────────────────────────────────────────────────
bool NexoraAuxCloud::_discoverDevice() {
    WiFiClientSecure c1; c1.setInsecure();
    HTTPClient h1; h1.setTimeout(10000);
    h1.begin(c1, String(_url) + "/appsync/group/member/getfamilylist");
    _addStdHeaders(h1);
    int code = h1.POST(""); String resp = h1.getString(); h1.end();
    if (code != 200) { Serial.printf("[AuxAC] getfamilylist HTTP %d\n", code); return false; }
    JsonDocument fDoc;
    if (deserializeJson(fDoc, resp) || fDoc["status"].as<int>() != 0) {
        Serial.println("[AuxAC] getfamilylist parse error"); return false;
    }
    String familyId = fDoc["data"]["familyList"][0]["familyid"].as<String>();

    WiFiClientSecure c2; c2.setInsecure();
    HTTPClient h2; h2.setTimeout(10000);
    h2.begin(c2, String(_url) + "/appsync/group/dev/query?action=select");
    _addStdHeaders(h2); h2.addHeader("familyid", familyId);
    code = h2.POST("{\"pids\":[]}"); resp = h2.getString(); h2.end();
    if (code != 200) { Serial.printf("[AuxAC] dev/query HTTP %d\n", code); return false; }
    JsonDocument dDoc;
    if (deserializeJson(dDoc, resp) || dDoc["status"].as<int>() != 0) {
        Serial.println("[AuxAC] dev/query parse error"); return false;
    }
    JsonVariant dev = dDoc["data"]["endpoints"][0];
    if (dev.isNull()) { Serial.println("[AuxAC] no devices"); return false; }
    _device.endpointId     = dev["endpointId"].as<String>();
    _device.devSession     = dev["devSession"].as<String>();
    _device.productId      = dev["productId"].as<String>();
    _device.mac            = dev["mac"].as<String>();
    _device.devicetypeFlag = dev["devicetypeFlag"].as<int>();
    _device.cookie         = dev["cookie"].as<String>();
    Serial.printf("[AuxAC] device: %s\n", dev["friendlyName"].as<const char*>());
    return true;
}

// ── Send command(s) ───────────────────────────────────────────────────────────
bool NexoraAuxCloud::_send(std::vector<std::pair<const char*, int>> cmds) {
    if (!_ready) { Serial.println("[AuxAC] not ready"); return false; }
    if (cmds.empty()) return true;

    uint8_t decoded[1024]; size_t decodedLen;
    if (!_b64Dec(_device.cookie, decoded, decodedLen)) {
        Serial.println("[AuxAC] cookie decode fail"); return false;
    }
    decoded[decodedLen] = 0;
    JsonDocument cDoc;
    if (deserializeJson(cDoc, (char*)decoded)) {
        Serial.println("[AuxAC] cookie JSON fail"); return false;
    }
    int    termid = cDoc["terminalid"].as<int>();
    String aeskey  = cDoc["aeskey"].as<String>();

    String mcJson = String("{\"device\":{\"id\":") + termid
                  + ",\"key\":\"" + aeskey + "\",\"devSession\":\"" + _device.devSession
                  + "\",\"aeskey\":\"" + aeskey + "\",\"did\":\"" + _device.endpointId
                  + "\",\"pid\":\"" + _device.productId + "\",\"mac\":\"" + _device.mac + "\"}}";
    String mc = _b64Enc((const uint8_t*)mcJson.c_str(), mcJson.length());

    String paramsArr = "[", valsArr = "[";
    for (size_t i = 0; i < cmds.size(); i++) {
        if (i > 0) { paramsArr += ","; valsArr += ","; }
        paramsArr += String("\"") + cmds[i].first + "\"";
        valsArr   += String("[{\"val\":") + cmds[i].second + ",\"idx\":1}]";
    }
    paramsArr += "]"; valsArr += "]";

    long ts = (long)time(nullptr);
    String body = String("{\"directive\":{\"header\":{")
        + "\"namespace\":\"DNA.KeyValueControl\","
        + "\"name\":\"KeyValueControl\","
        + "\"interfaceVersion\":\"2\","
        + "\"senderId\":\"sdk\","
        + "\"messageId\":\"" + _device.endpointId + "-" + ts + "\"},"
        + "\"endpoint\":{\"devicePairedInfo\":{"
        + "\"did\":\"" + _device.endpointId + "\","
        + "\"pid\":\"" + _device.productId + "\","
        + "\"mac\":\"" + _device.mac + "\","
        + "\"devicetypeflag\":" + _device.devicetypeFlag + ","
        + "\"cookie\":\"" + mc + "\"},"
        + "\"endpointId\":\"" + _device.endpointId + "\","
        + "\"cookie\":{},"
        + "\"devSession\":\"" + _device.devSession + "\"},"
        + "\"payload\":{\"act\":\"set\","
        + "\"params\":" + paramsArr + ","
        + "\"vals\":" + valsArr + "}}}";

    WiFiClientSecure client; client.setInsecure();
    HTTPClient http; http.setTimeout(10000);
    http.begin(client, String(_url) + "/device/control/v2/sdkcontrol?license=" + _urlEncode(LICENSE));
    _addStdHeaders(http);
    int code = http.POST(body); String resp = http.getString(); http.end();
    if (code != 200) { Serial.printf("[AuxAC] sdkcontrol HTTP %d\n", code); return false; }
    JsonDocument rDoc; deserializeJson(rDoc, resp);
    if (rDoc["event"]["payload"].containsKey("data")) return true;
    Serial.printf("[AuxAC] sdkcontrol fail: %s\n", resp.c_str());
    return false;
}

bool NexoraAuxCloud::setPower(bool on)          { return _send({{"pwr", on ? 1 : 0}}); }
bool NexoraAuxCloud::setTemp(float celsius)     {
    int t = (int)(celsius * 10);
    if (t < 160) t = 160; if (t > 320) t = 320;
    return _send({{"temp", t}});
}
bool NexoraAuxCloud::setMode(int mode)          { return _send({{"pwr", 1}, {"ac_mode", mode}}); }
bool NexoraAuxCloud::setFan(int speed)          { return _send({{"ac_mark", speed}}); }
bool NexoraAuxCloud::setSwing(bool vdir, bool hdir) {
    return _send({{"ac_vdir", vdir ? 1 : 0}, {"ac_hdir", hdir ? 1 : 0}});
}
bool NexoraAuxCloud::setState(bool power, float celsius, int mode, int fan, bool vdir, bool hdir) {
    int t = (int)(celsius * 10);
    if (t < 160) t = 160; if (t > 320) t = 320;
    return _send({{"pwr",    power ? 1 : 0},
                  {"temp",   t},
                  {"ac_mode",mode},
                  {"ac_mark",fan},
                  {"ac_vdir",vdir  ? 1 : 0},
                  {"ac_hdir",hdir  ? 1 : 0}});
}
