#pragma once
// NexoraAuxCloud — AUX Smart Cloud API client.
// Ported from the smart-home project (esp32/living_room/AuxCloud.h).
// Used by build_local.py-generated sketches for cloud-based AUX AC control.
//
// Session lifecycle. The cloud hands out a `loginsession` at login that it
// later stops accepting (it expires server-side, or another login replaces it),
// and the unit's `devSession` can change too. Neither used to be renewed, so
// the AC went dead after a while and only a reboot (fresh login) brought it
// back. Now:
//   - the session is renewed proactively once it is NEXORA_AUX_SESSION_REFRESH_MS
//     old (ensureSession(), which every command also calls);
//   - a command rejected for auth (HTTP 401 or a session-expired status code)
//     triggers a re-login + device rediscovery and is retried once — unless the
//     session is brand new, in which case it counts as a failed login;
//   - failed logins back off exponentially (much longer for bad credentials,
//     so a wrong password doesn't hammer — or lock — the account);
//   - every outcome is recorded in result()/lastError() so the sketch can
//     report it instead of failing silently.
// Not thread-safe: drive one instance from a single task.
#include <Arduino.h>
#include <vector>
#include <utility>

#define NEXORA_AC_MODE_COOL  0
#define NEXORA_AC_MODE_HEAT  1
#define NEXORA_AC_MODE_DRY   2
#define NEXORA_AC_MODE_FAN   3
#define NEXORA_AC_MODE_AUTO  4

#define NEXORA_AC_FAN_AUTO    0
#define NEXORA_AC_FAN_LOW     1
#define NEXORA_AC_FAN_MEDIUM  2
#define NEXORA_AC_FAN_HIGH    3
#define NEXORA_AC_FAN_TURBO   4
#define NEXORA_AC_FAN_SILENT  5

// Renew the login this long after it was obtained, before the cloud expires it.
// The real lifetime isn't documented; reactive re-login covers us if it's shorter.
#ifndef NEXORA_AUX_SESSION_REFRESH_MS
#define NEXORA_AUX_SESSION_REFRESH_MS (6UL * 60UL * 60UL * 1000UL)
#endif

// Login retry backoff: doubles from MIN up to MAX after consecutive failures.
#ifndef NEXORA_AUX_BACKOFF_MIN_MS
#define NEXORA_AUX_BACKOFF_MIN_MS 5000UL
#endif
#ifndef NEXORA_AUX_BACKOFF_MAX_MS
#define NEXORA_AUX_BACKOFF_MAX_MS (5UL * 60UL * 1000UL)
#endif
// Rejected credentials won't fix themselves — retry rarely.
#ifndef NEXORA_AUX_BAD_CREDS_BACKOFF_MS
#define NEXORA_AUX_BAD_CREDS_BACKOFF_MS (30UL * 60UL * 1000UL)
#endif

enum class NexoraAuxResult : uint8_t {
    Ok,
    NotReady,        // no session yet (still starting, waiting for NTP)
    SessionExpired,  // cloud rejected the login session
    BadCredentials,  // wrong email/password
    RateLimited,
    DeviceError,     // AC offline / command rejected by the unit
    NetworkError,    // no route, TLS/HTTP transport failure
    ServerError,     // anything else the cloud returned
};

// Short stable name ("ok", "session_expired", ...) for logs and status topics.
const char* nexoraAuxResultName(NexoraAuxResult r);

struct NexoraAuxDeviceInfo {
    String endpointId;
    String devSession;
    String productId;
    String mac;
    int    devicetypeFlag = 0;
    String cookie;
};

class NexoraAuxCloud {
public:
    NexoraAuxCloud(const char* email, const char* password, const char* region = "usa");

    // Log in and discover the AC. Call after WiFi is up, from a task that may
    // block: it waits briefly for NTP and retries transient failures twice.
    // A false return is not final: commands and ensureSession() keep retrying
    // the login afterwards, with backoff.
    bool begin();

    // Make sure there is a usable, fresh session: logs in when there is none
    // (unless still backing off) and renews one older than
    // NEXORA_AUX_SESSION_REFRESH_MS. Cheap when nothing is due — call it
    // periodically so the session doesn't go stale while the AC sits idle.
    bool ensureSession();

    // Forget the login backoff so the next attempt happens right away (e.g.
    // once Wi-Fi is back) — except after rejected credentials, whose long
    // backoff stands. The session itself is kept — it's server-side and
    // survives a reconnect; a dead one is caught and renewed on first use.
    void resetBackoff();

    bool setPower(bool on);
    bool setTemp(float celsius);               // 16.0 – 32.0
    bool setMode(int mode);                    // NEXORA_AC_MODE_* — also turns unit on
    bool setFan(int speed);                    // NEXORA_AC_FAN_*
    bool setSwing(bool vdir, bool hdir);
    bool setState(bool power, float celsius, int mode, int fan, bool vdir, bool hdir);

    bool isReady() const { return _ready; }

    // Outcome of the most recent login or command, and a human-readable detail
    // ("" when the last operation succeeded).
    NexoraAuxResult result()    const { return _result; }
    const String&   lastError() const { return _lastError; }
    // Milliseconds until the next login attempt is allowed (0 = now).
    uint32_t        retryInMs() const;

    // Map an HTTP status / cloud `status` code to a result. Public for diagnostics.
    static NexoraAuxResult classifyHttp(int httpCode);
    static NexoraAuxResult classifyStatus(int status);

private:
    NexoraAuxResult _login();
    NexoraAuxResult _discoverDevice();
    NexoraAuxResult _connect();                 // login + discover, updates backoff
    void _backOff(NexoraAuxResult r);           // schedule the next login attempt
    NexoraAuxResult _sendOnce(const std::vector<std::pair<const char*, int>>& cmds);
    bool _send(std::vector<std::pair<const char*, int>> cmds);
    void _addStdHeaders(class HTTPClient& http);
    NexoraAuxResult _record(NexoraAuxResult r, const String& detail);

    static String               _sha1Hex(const String& s);
    static void                 _md5Raw(const uint8_t* data, size_t len, uint8_t out[16]);
    static String               _toHex(const uint8_t* data, size_t len);
    static String               _b64Enc(const uint8_t* data, size_t len);
    static bool                 _b64Dec(const String& in, uint8_t* out, size_t cap, size_t& outLen);
    static std::vector<uint8_t> _aesEncrypt(const uint8_t key[16], const uint8_t* data, size_t len);
    static String               _urlEncode(const String& s);

    const char*          _email;
    const char*          _password;
    String               _url;
    String               _userid;
    String               _loginsession;
    NexoraAuxDeviceInfo  _device;
    bool                 _ready = false;

    uint32_t             _sessionAtMs   = 0;  // millis() of the last successful login
    uint32_t             _nextAttemptMs = 0;  // millis() before which login is not retried
    uint8_t              _failures      = 0;  // consecutive failed connects
    NexoraAuxResult      _result        = NexoraAuxResult::NotReady;
    NexoraAuxResult      _connectResult = NexoraAuxResult::NotReady; // last _connect() outcome
    String               _lastError     = "not started";
};
