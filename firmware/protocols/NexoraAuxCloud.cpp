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

// How long begin() waits for SNTP — login is signed with the current time.
static const uint32_t NTP_WAIT_MS = 20000;

const char* nexoraAuxResultName(NexoraAuxResult r) {
    switch (r) {
        case NexoraAuxResult::Ok:             return "ok";
        case NexoraAuxResult::NotReady:       return "not_ready";
        case NexoraAuxResult::SessionExpired: return "session_expired";
        case NexoraAuxResult::BadCredentials: return "bad_credentials";
        case NexoraAuxResult::RateLimited:    return "rate_limited";
        case NexoraAuxResult::DeviceError:    return "device_error";
        case NexoraAuxResult::NetworkError:   return "network_error";
        case NexoraAuxResult::ServerError:    return "server_error";
    }
    return "unknown";
}

NexoraAuxResult NexoraAuxCloud::classifyHttp(int code)     { return nexoraAuxClassifyHttp(code); }
NexoraAuxResult NexoraAuxCloud::classifyStatus(int status) { return nexoraAuxClassifyStatus(status); }

// A non-zero integer (or numeric string) error code, else 0.
static int _codeOf(JsonVariantConst v) {
    if (v.is<bool>()) return 0;
    if (v.is<int>())  return v.as<int>();
    if (v.is<const char*>()) {
        const char* s = v.as<const char*>();
        char* end = nullptr;
        long n = strtol(s, &end, 10);
        if (*s && end && *end == '\0') return (int)n;
    }
    return 0;
}

// The error code the cloud put in a response, wherever this endpoint keeps it:
// top level for account/appsync calls, (event.)payload for device control.
static int _errorCode(JsonVariantConst doc) {
    static const char* const TOP[]    = { "status", "code", "error", "errorCode", "errcode" };
    static const char* const NESTED[] = { "status", "code", "error" };
    for (const char* k : TOP) if (int c = _codeOf(doc[k])) return c;
    for (const char* k : NESTED) {
        if (int c = _codeOf(doc["payload"][k]))          return c;
        if (int c = _codeOf(doc["event"]["payload"][k])) return c;
    }
    return 0;
}

static bool _clockSynced() { return time(nullptr) >= 1000000000L; }

NexoraAuxCloud::NexoraAuxCloud(const char* email, const char* password, const char* region)
    : _email(email), _password(password) {
    _url = (strcmp(region, "eu") == 0) ? EU_URL : USA_URL;
}

bool NexoraAuxCloud::begin() {
    // The worker usually starts the moment Wi-Fi is up, a few seconds before
    // SNTP has answered — logging in then failed outright and, with only a few
    // tries, left the AC dead until reboot.
    uint32_t t0 = millis();
    while (!_clockSynced() && millis() - t0 < NTP_WAIT_MS) delay(250);
    // begin() is an explicit attempt, so it ignores any backoff — but it does
    // ride out a couple of transient failures itself: sketches generated before
    // ensureSession() existed give up on the AC for good if begin() keeps failing.
    for (int attempt = 0; ; attempt++) {
        NexoraAuxResult r = _connect();
        if (r == NexoraAuxResult::Ok) return true;
        bool transient = r == NexoraAuxResult::NetworkError || r == NexoraAuxResult::ServerError
                      || r == NexoraAuxResult::RateLimited;
        if (!transient || attempt >= 2) return false;
        delay(retryInMs());
    }
}

// ── Session management ────────────────────────────────────────────────────────

uint32_t NexoraAuxCloud::retryInMs() const {
    int32_t left = (int32_t)(_nextAttemptMs - millis());
    return left > 0 ? (uint32_t)left : 0;
}

void NexoraAuxCloud::resetBackoff() {
    // Rejected credentials don't get better on a reconnect; retrying them on
    // every Wi-Fi blip is exactly what gets an account locked.
    if (_connectResult == NexoraAuxResult::BadCredentials) return;
    // Retry now, but keep the counts: if it fails again the backoff carries on
    // escalating rather than starting over on every reconnect.
    _nextAttemptMs = millis();
}

NexoraAuxResult NexoraAuxCloud::_record(NexoraAuxResult r, const String& detail) {
    _result    = r;
    _lastError = (r == NexoraAuxResult::Ok) ? String() : detail;
    if (r != NexoraAuxResult::Ok) {
        Serial.printf("[AuxAC] %s: %s\n", nexoraAuxResultName(r), detail.c_str());
    }
    return r;
}

NexoraAuxResult NexoraAuxCloud::_connect() {
    NexoraAuxResult r = _login();
    if (r == NexoraAuxResult::Ok) r = _discoverDevice();

    _connectResult = r;

    if (r == NexoraAuxResult::Ok) {
        // _rejections stays: it's only cleared once a command gets through, so
        // a session that's rejected again right away keeps escalating the backoff.
        _ready = true;
        _failures = 0;
        _nextAttemptMs = millis();
        Serial.println("[AuxAC] session established");
        return _record(r, "");
    }

    // Keep _ready as it was: a failed *renewal* leaves the previous session in
    // place, and it may well still work. Callers that know it's dead clear it.
    _backOff(r);
    return r;
}

void NexoraAuxCloud::_backOff(NexoraAuxResult r) {
    if (_failures < 30) _failures++;
    uint32_t wait = nexoraAuxBackoffMs(r, _failures + _rejections);
    _nextAttemptMs = millis() + wait;
    Serial.printf("[AuxAC] login failure %u, next attempt in %lus\n",
                  (unsigned)_failures, (unsigned long)(wait / 1000));
}

void NexoraAuxCloud::_rejected(NexoraAuxResult r) {
    _ready = false;
    if (_rejections < 30) _rejections++;
    _rejectedAtMs = millis();
    uint32_t wait = nexoraAuxBackoffMs(r, _failures + _rejections);
    _nextAttemptMs = millis() + wait;
    Serial.printf("[AuxAC] session rejected %u time(s) in a row, next login in %lus\n",
                  (unsigned)_rejections, (unsigned long)(wait / 1000));
}

bool NexoraAuxCloud::ensureSession() {
    bool stale = _ready && (millis() - _sessionAtMs >= NEXORA_AUX_SESSION_REFRESH_MS);
    if (_ready && !stale) return true;
    if (retryInMs() > 0) return _ready;        // backing off — keep the old session if any
    if (!_clockSynced()) {
        _record(NexoraAuxResult::NotReady, "waiting for NTP time");
        return _ready;
    }
    if (stale) Serial.println("[AuxAC] renewing login session");
    _connect();
    return _ready;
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

// Decodes into out[0..cap); fails (instead of overrunning) when it won't fit.
bool NexoraAuxCloud::_b64Dec(const String& in, uint8_t* out, size_t cap, size_t& outLen) {
    return mbedtls_base64_decode(out, cap, &outLen,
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

// HTTP status → result, with a detail naming the call ("login HTTP 503",
// "sdkcontrol: connection refused"). An error response that carries a cloud
// status code is classified by that code instead — it's more specific.
static NexoraAuxResult _httpResult(int code, const String& resp, const char* what, String& detail,
                                   int* bodyStatus = nullptr) {
    if (bodyStatus) *bodyStatus = 0;
    NexoraAuxResult r = NexoraAuxCloud::classifyHttp(code);
    if (r == NexoraAuxResult::Ok) return r;
    if (code < 0) {
        detail = String(what) + ": " + HTTPClient::errorToString(code);
        return r;
    }
    detail = String(what) + " HTTP " + code;
    JsonDocument doc;
    if (!deserializeJson(doc, resp)) {
        if (int status = _errorCode(doc)) {
            if (bodyStatus) *bodyStatus = status;
            detail += String(" (status ") + status + ")";
            return NexoraAuxCloud::classifyStatus(status);
        }
    }
    return r;
}

// ── Login ─────────────────────────────────────────────────────────────────────
NexoraAuxResult NexoraAuxCloud::_login() {
    time_t now = time(nullptr);
    if (!_clockSynced()) return _record(NexoraAuxResult::NotReady, "waiting for NTP time");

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

    // Log in without the old (possibly rejected) session headers, but keep the
    // old session itself: if this renewal fails it may still be good.
    String prevSession = _loginsession, prevUser = _userid;
    _loginsession = ""; _userid = "";

    WiFiClientSecure client; client.setInsecure();
    HTTPClient http; http.setTimeout(10000);
    http.begin(client, String(_url) + "/account/login");
    _addStdHeaders(http);
    _loginsession = prevSession; _userid = prevUser;
    http.addHeader("timestamp", tsStr);
    http.addHeader("token",     token);
    int code = http.POST(enc.data(), enc.size());
    String resp = http.getString();
    http.end();

    String detail;
    NexoraAuxResult r = _httpResult(code, resp, "login", detail);
    if (r != NexoraAuxResult::Ok) return _record(r, detail);

    JsonDocument doc;
    if (deserializeJson(doc, resp)) return _record(NexoraAuxResult::ServerError, "login: bad response");
    if (int status = _errorCode(doc)) {
        return _record(classifyStatus(status),
                       String("login rejected (status ") + status + ")");
    }
    String session = doc["loginsession"] | "";
    String userid  = doc["userid"] | "";
    if (session.isEmpty() || userid.isEmpty()) {
        return _record(NexoraAuxResult::ServerError, "login: no session in response");
    }
    _loginsession = session;
    _userid       = userid;
    _sessionAtMs  = millis();
    Serial.println("[AuxAC] login OK");
    return NexoraAuxResult::Ok;
}

// ── Device discovery ──────────────────────────────────────────────────────────
NexoraAuxResult NexoraAuxCloud::_discoverDevice() {
    String detail;
    WiFiClientSecure c1; c1.setInsecure();
    HTTPClient h1; h1.setTimeout(10000);
    h1.begin(c1, String(_url) + "/appsync/group/member/getfamilylist");
    _addStdHeaders(h1);
    int code = h1.POST(""); String resp = h1.getString(); h1.end();
    NexoraAuxResult r = _httpResult(code, resp, "getfamilylist", detail);
    if (r != NexoraAuxResult::Ok) return _record(r, detail);
    JsonDocument fDoc;
    if (deserializeJson(fDoc, resp)) return _record(NexoraAuxResult::ServerError, "getfamilylist: bad response");
    if (int status = _errorCode(fDoc)) {
        return _record(classifyStatus(status), String("getfamilylist status ") + status);
    }
    String familyId = fDoc["data"]["familyList"][0]["familyid"] | "";
    if (familyId.isEmpty()) return _record(NexoraAuxResult::DeviceError, "no family (home) on this account");

    WiFiClientSecure c2; c2.setInsecure();
    HTTPClient h2; h2.setTimeout(10000);
    h2.begin(c2, String(_url) + "/appsync/group/dev/query?action=select");
    _addStdHeaders(h2); h2.addHeader("familyid", familyId);
    code = h2.POST("{\"pids\":[]}"); resp = h2.getString(); h2.end();
    r = _httpResult(code, resp, "dev/query", detail);
    if (r != NexoraAuxResult::Ok) return _record(r, detail);
    JsonDocument dDoc;
    if (deserializeJson(dDoc, resp)) return _record(NexoraAuxResult::ServerError, "dev/query: bad response");
    if (int status = _errorCode(dDoc)) {
        return _record(classifyStatus(status), String("dev/query status ") + status);
    }
    JsonVariant dev = dDoc["data"]["endpoints"][0];
    if (dev.isNull()) return _record(NexoraAuxResult::DeviceError, "no AC on this account");
    _device.endpointId     = dev["endpointId"].as<String>();
    _device.devSession     = dev["devSession"].as<String>();
    _device.productId      = dev["productId"].as<String>();
    _device.mac            = dev["mac"].as<String>();
    _device.devicetypeFlag = dev["devicetypeFlag"].as<int>();
    _device.cookie         = dev["cookie"].as<String>();
    Serial.printf("[AuxAC] device: %s\n", dev["friendlyName"] | "?");
    return NexoraAuxResult::Ok;
}

// ── Send command(s) ───────────────────────────────────────────────────────────
NexoraAuxResult NexoraAuxCloud::_sendOnce(const std::vector<std::pair<const char*, int>>& cmds) {
    _suspectSession = false;
    uint8_t decoded[1024]; size_t decodedLen = 0;
    if (!_b64Dec(_device.cookie, decoded, sizeof(decoded) - 1, decodedLen)) {
        return _record(NexoraAuxResult::DeviceError, "device cookie decode failed");
    }
    decoded[decodedLen] = 0;
    JsonDocument cDoc;
    if (deserializeJson(cDoc, (char*)decoded)) {
        return _record(NexoraAuxResult::DeviceError, "device cookie is not JSON");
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

    String detail;
    int bodyStatus = 0;
    NexoraAuxResult r = _httpResult(code, resp, "sdkcontrol", detail, &bodyStatus);
    if (r != NexoraAuxResult::Ok) {
        _suspectSession = nexoraAuxSuspectsSession(code, bodyStatus);
        return _record(r, detail);
    }
    JsonDocument rDoc;
    if (deserializeJson(rDoc, resp)) return _record(NexoraAuxResult::ServerError, "sdkcontrol: bad response");
    if (int status = _errorCode(rDoc)) {
        _suspectSession = nexoraAuxSuspectsSession(code, status);
        return _record(classifyStatus(status), String("sdkcontrol status ") + status);
    }
    if (!rDoc["event"]["payload"]["data"].isNull()) return _record(NexoraAuxResult::Ok, "");
    return _record(NexoraAuxResult::ServerError, String("sdkcontrol: unexpected response ") + resp.substring(0, 120));
}

bool NexoraAuxCloud::_send(std::vector<std::pair<const char*, int>> cmds) {
    if (cmds.empty()) return true;
    if (!ensureSession()) {
        Serial.printf("[AuxAC] command dropped, no session (%s)\n", _lastError.c_str());
        return false;
    }

    NexoraAuxResult r = _sendOnce(cmds);

    // Possibly a dead session (401/403, a session or unrecognised status code):
    // re-login and retry once, as far as NexoraAuxPolicy.h's table allows.
    if (_suspectSession) {
        uint32_t now = millis();
        switch (nexoraAuxOnRejection(true, _rejections, now - _sessionAtMs, retryInMs() > 0,
                                     now - _rejectedAtMs)) {
            case NexoraAuxAction::BackOff:   // a login won't cure it (yet)
                _rejected(r);
                return false;
            case NexoraAuxAction::Wait:      // a login is due once the backoff ends
                _ready = false;
                return false;
            case NexoraAuxAction::Relogin:
                Serial.println("[AuxAC] command rejected, logging in again");
                _ready = false;
                if (_connect() != NexoraAuxResult::Ok) return false;
                r = _sendOnce(cmds);
                // Rejected again straight after a fresh login: a failure, and
                // the backoff keeps escalating until a command gets through.
                if (r != NexoraAuxResult::Ok && _suspectSession) _rejected(r);
                break;
            case NexoraAuxAction::None:
                break;
        }
    } else if (r == NexoraAuxResult::DeviceError) {
        // A stale devSession/cookie looks like this too: refresh the device
        // record once. A genuinely offline unit just fails again.
        if (_discoverDevice() == NexoraAuxResult::Ok) r = _sendOnce(cmds);
    } else if (r == NexoraAuxResult::NetworkError) {
        // Usually a one-off TLS/socket hiccup.
        delay(1000);
        r = _sendOnce(cmds);
    }

    if (r == NexoraAuxResult::Ok) _rejections = 0;   // the session demonstrably works
    return r == NexoraAuxResult::Ok;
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
