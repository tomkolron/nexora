#pragma once
// NexoraAuxCloud — AUX Smart Cloud API client.
// Ported from the smart-home project (esp32/living_room/AuxCloud.h).
// Used by build_local.py-generated sketches for cloud-based AUX AC control.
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

struct NexoraAuxDeviceInfo {
    String endpointId;
    String devSession;
    String productId;
    String mac;
    int    devicetypeFlag;
    String cookie;
};

class NexoraAuxCloud {
public:
    NexoraAuxCloud(const char* email, const char* password, const char* region = "usa");

    // Call once after WiFi + NTP are ready
    bool begin();

    bool setPower(bool on);
    bool setTemp(float celsius);               // 16.0 – 32.0
    bool setMode(int mode);                    // NEXORA_AC_MODE_* — also turns unit on
    bool setFan(int speed);                    // NEXORA_AC_FAN_*
    bool setSwing(bool vdir, bool hdir);
    bool setState(bool power, float celsius, int mode, int fan, bool vdir, bool hdir);

    bool isReady() const { return _ready; }

private:
    bool _login();
    bool _discoverDevice();
    bool _send(std::vector<std::pair<const char*, int>> cmds);
    void _addStdHeaders(class HTTPClient& http);

    static String               _sha1Hex(const String& s);
    static void                 _md5Raw(const uint8_t* data, size_t len, uint8_t out[16]);
    static String               _toHex(const uint8_t* data, size_t len);
    static String               _b64Enc(const uint8_t* data, size_t len);
    static bool                 _b64Dec(const String& in, uint8_t* out, size_t& outLen);
    static std::vector<uint8_t> _aesEncrypt(const uint8_t key[16], const uint8_t* data, size_t len);
    static String               _urlEncode(const String& s);

    const char*          _email;
    const char*          _password;
    String               _url;
    String               _userid;
    String               _loginsession;
    NexoraAuxDeviceInfo  _device;
    bool                 _ready = false;
};
