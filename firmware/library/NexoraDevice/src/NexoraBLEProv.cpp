#include "NexoraBLEProv.h"

#ifdef NEXORA_HAS_BLE
#include <WiFi.h>
#include <sdkconfig.h>
#if defined(CONFIG_ESP_WIFI_DPP_SUPPORT) && __has_include(<esp_dpp.h>)
#define NEXORA_HAS_DPP 1
#include <esp_dpp.h>
#include <esp_wifi.h>
#endif
#endif

namespace nexora {

#ifdef NEXORA_HAS_BLE

// Callback that captures the last value written to a characteristic.
// Called from the BLE host task — read from the main loop via poll().
class ProvCB : public NimBLECharacteristicCallbacks {
public:
    String value;
    void onWrite(NimBLECharacteristic* c, NimBLEConnInfo&) override {
        value = String(c->getValue().c_str());
    }
};

// Static BLE state — survives across begin()/poll()/stop() calls.
// Allocated on first begin() and kept: it's small, and NimBLE only points at
// these callbacks, it never frees them (stop() tears the stack down around it).
struct ProvState {
    ProvCB ssid, pass, cmit, did, musr, mpas, brkr, mprt, lank;
    NimBLECharacteristic* dpp = nullptr;
};
static ProvState*    s_state   = nullptr;
static NimBLEServer* s_server  = nullptr;
static bool          s_inited  = false;   // NimBLEDevice::init() called
static bool          s_running = false;   // currently advertising

// A phone connecting stops advertising (one connection at a time), and
// nothing started it again: a phone that left setup before sending Wi-Fi left
// the device invisible until it restarted. Advertise again as soon as it goes.
// (NimBLE's own advertise-on-disconnect is off: it would also re-advertise
// after stop(), when MQTT is back and the device shouldn't be in setup mode.)
class ProvServerCB : public NimBLEServerCallbacks {
public:
    void onDisconnect(NimBLEServer*, NimBLEConnInfo&, int) override {
        if (!s_running) return;
        NimBLEDevice::startAdvertising();
        Serial.println("[prov] phone disconnected — advertising again");
    }
};
static ProvServerCB s_serverCB;

static void startBle(const String& name) {
    if (!s_inited) {
        NimBLEDevice::init(name.c_str());
        s_inited = true;
    }

    if (s_state == nullptr) {
        s_state = new ProvState();
    }
    // Reset commit flag in case we're re-entering after a failed attempt.
    s_state->cmit.value = "";

    // stop() deinits NimBLE with clearAll, which deletes the server, its
    // service and the advertising object; s_server is null again then, so a
    // second begin() (Wi-Fi or MQTT down again) builds all of it afresh.
    // Only if that deinit failed is the old service still here: advertise it.
    if (s_server != nullptr) {
        NimBLEDevice::startAdvertising();
        s_running = true;
        return;
    }

    NimBLEServer* server = NimBLEDevice::createServer();
    s_server = server;
    server->setCallbacks(&s_serverCB, false);
    server->advertiseOnDisconnect(false);
    NimBLEService* svc   = server->createService(NEXORA_PROV_SVC_UUID);

    uint32_t props = NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR;

    NimBLECharacteristic* cSsid = svc->createCharacteristic(NEXORA_PROV_SSID_UUID, props);
    NimBLECharacteristic* cPass = svc->createCharacteristic(NEXORA_PROV_PASS_UUID, props);
    NimBLECharacteristic* cCmit = svc->createCharacteristic(NEXORA_PROV_CMIT_UUID, props);
    NimBLECharacteristic* cDid  = svc->createCharacteristic(NEXORA_PROV_DID_UUID,  props);
    NimBLECharacteristic* cMusr = svc->createCharacteristic(NEXORA_PROV_MUSR_UUID, props);
    NimBLECharacteristic* cMpas = svc->createCharacteristic(NEXORA_PROV_MPAS_UUID, props);
    NimBLECharacteristic* cBrkr = svc->createCharacteristic(NEXORA_PROV_BRKR_UUID, props);
    NimBLECharacteristic* cMprt = svc->createCharacteristic(NEXORA_PROV_MPRT_UUID, props);
    NimBLECharacteristic* cLank = svc->createCharacteristic(NEXORA_PROV_LANK_UUID, props);
    s_state->dpp = svc->createCharacteristic(NEXORA_PROV_DPP_UUID, NIMBLE_PROPERTY::READ);
    s_state->dpp->setValue("");

    cSsid->setCallbacks(&s_state->ssid);
    cPass->setCallbacks(&s_state->pass);
    cCmit->setCallbacks(&s_state->cmit);
    cDid->setCallbacks(&s_state->did);
    cMusr->setCallbacks(&s_state->musr);
    cMpas->setCallbacks(&s_state->mpas);
    cBrkr->setCallbacks(&s_state->brkr);
    cMprt->setCallbacks(&s_state->mprt);
    cLank->setCallbacks(&s_state->lank);
    // No svc->start(): NimBLE starts the GATT server when advertising starts.

    // As before: the service UUID in the advertisement, the full
    // "Nexora XXXXXX" name in the scan response (both don't fit in 31 bytes).
    // The app finds a unit by either.
    NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
    adv->addServiceUUID(NEXORA_PROV_SVC_UUID);
    adv->enableScanResponse(true);
    adv->setName(name.c_str());
    NimBLEDevice::startAdvertising();
    s_running = true;
}

/// Wipes the old settings and saves `ssid`/`pass` with the identity written
/// over BLE.
static void save(const String& ssid, const String& pass) {
    Preferences prefs;
    prefs.begin(NVS_NS, false);
    prefs.clear(); // wipe stale values so no leftover keys survive re-provisioning
    prefs.putString(NVS_SSID, ssid);
    prefs.putString(NVS_PASS, pass);
    if (s_state->did.value.length()  > 0) prefs.putString(NVS_DEVICE_ID, s_state->did.value);
    if (s_state->musr.value.length() > 0) prefs.putString(NVS_MQTT_USER, s_state->musr.value);
    if (s_state->mpas.value.length() > 0) prefs.putString(NVS_MQTT_PASS, s_state->mpas.value);
    if (s_state->brkr.value.length() > 0) prefs.putString(NVS_BROKER,    s_state->brkr.value);
    if (s_state->mprt.value.length() > 0) prefs.putString(NVS_MPORT,     s_state->mprt.value);
    if (s_state->lank.value.length() > 0) prefs.putString(NVS_LAN_KEY,   s_state->lank.value);
    prefs.end();
    Serial.printf("[prov] saved SSID='%s' broker='%s:%s' device='%s' — restarting\n",
                  ssid.c_str(), s_state->brkr.value.c_str(),
                  s_state->mprt.value.c_str(), s_state->did.value.c_str());
}

// ── Wi-Fi Easy Connect (DPP enrollee) ─────────────────────────────────────────

#ifdef NEXORA_HAS_DPP
// Listen on channel 6, as ESP-IDF's enrollee example does; Android's
// configurator reaches the device there whatever channel the router uses.
static constexpr const char* DPP_CHANNELS = "6";
// Give up (restart into plain BLE provisioning) if nobody shares Wi-Fi.
static constexpr uint32_t DPP_TIMEOUT_MS = 5UL * 60UL * 1000UL;

// Written by the supplicant task (dppEvent), read by the main loop.
static volatile bool s_dppActive = false;
static volatile bool s_dppUriReady = false;
static volatile bool s_dppGotConfig = false;
static volatile bool s_dppFailed = false;
static char          s_dppUri[256];
static char          s_dppSsid[33];
static char          s_dppPass[65];
static uint32_t      s_dppStartedMs = 0;

static void dppEvent(esp_supp_dpp_event_t evt, void* data) {
    switch (evt) {
    case ESP_SUPP_DPP_URI_READY:
        if (data) {
            strlcpy(s_dppUri, (const char*)data, sizeof(s_dppUri));
            s_dppUriReady = true;
        }
        break;
    case ESP_SUPP_DPP_CFG_RECVD: {
        const wifi_config_t* cfg = (const wifi_config_t*)data;
        memcpy(s_dppSsid, cfg->sta.ssid, 32);
        s_dppSsid[32] = 0;
        memcpy(s_dppPass, cfg->sta.password, 64);
        s_dppPass[64] = 0;
        s_dppGotConfig = true;
        break;
    }
    case ESP_SUPP_DPP_FAIL:
        Serial.printf("[prov] DPP failed: %s — listening again\n", esp_err_to_name((esp_err_t)(intptr_t)data));
        s_dppFailed = true;
        break;
    default:
        break;
    }
}

static void startDpp() {
    if (s_dppActive) {
        Serial.println("[prov] DPP already listening");
        return;
    }
    // A failsafe re-provision may still be retrying the old network; DPP
    // needs the radio idle in station mode.
    WiFi.setAutoReconnect(false);
    WiFi.disconnect();
    WiFi.mode(WIFI_STA);
    esp_err_t err = esp_supp_dpp_init(dppEvent);
    if (err == ESP_OK) err = esp_supp_dpp_bootstrap_gen(DPP_CHANNELS, DPP_BOOTSTRAP_QR_CODE, nullptr, nullptr);
    if (err == ESP_OK) err = esp_supp_dpp_start_listen();
    if (err != ESP_OK) {
        Serial.printf("[prov] DPP couldn't start: %s\n", esp_err_to_name(err));
        esp_supp_dpp_deinit();
        return;
    }
    s_dppActive = true;
    s_dppStartedMs = millis();
    Serial.println("[prov] DPP: listening for Wi-Fi Easy Connect");
}

/// True once DPP delivered a network and it's saved (caller restarts).
static bool pollDpp() {
    if (!s_dppActive) return false;
    if (s_dppUriReady) {
        s_dppUriReady = false;
        s_state->dpp->setValue(s_dppUri);
        Serial.printf("[prov] DPP URI: %s\n", s_dppUri);
    }
    if (s_dppGotConfig) {
        esp_supp_dpp_stop_listen();
        save(String(s_dppSsid), String(s_dppPass));
        return true;
    }
    if (s_dppFailed) {
        s_dppFailed = false;
        esp_supp_dpp_start_listen();
    }
    if (millis() - s_dppStartedMs > DPP_TIMEOUT_MS) {
        Serial.println("[prov] DPP: nobody shared Wi-Fi in time — restarting");
        delay(200);
        ESP.restart();
    }
    return false;
}
#else
static void startDpp() {
    Serial.println("[prov] COMMIT dpp, but this build has no Wi-Fi Easy Connect");
}
static bool pollDpp() { return false; }
#endif

static bool commitAndSave() {
    if (!s_state) return false;
    if (s_state->cmit.value == "dpp") {
        s_state->cmit.value = "";
        startDpp();
    }
    if (pollDpp()) return true;
    if (s_state->cmit.value != "1") return false;
    if (s_state->ssid.value.length() == 0) {
        Serial.println("[prov] COMMIT received but SSID is empty — still waiting");
        s_state->cmit.value = "";
        return false;
    }
    save(s_state->ssid.value, s_state->pass.value);
    return true;
}

// ── Blocking first-boot path ──────────────────────────────────────────────────

void NexoraBLEProv::run() {
    Serial.printf("[prov] BLE provisioning: advertising as '%s'\n", _name.c_str());
    Serial.println("[prov] open Nexora app → Provision to connect");
    startBle(_name);
    while (true) {
        delay(200);
        if (commitAndSave()) { delay(500); ESP.restart(); }
    }
}

// ── Non-blocking failsafe path ─────────────────────────────────────────────────

void NexoraBLEProv::begin() {
    if (s_running) return;
    Serial.printf("[prov] BLE fallback: advertising as '%s'\n", _name.c_str());
    startBle(_name);
}

bool NexoraBLEProv::poll() {
    return commitAndSave();
}

// Shut the BLE stack down, not just advertising: NimBLE's host task, its
// buffers and the controller's runtime memory go back to the heap for MQTT
// and TLS. The controller's memory is NOT released for good
// (esp_bt_controller_mem_release): the failsafe has to be able to start BLE
// again without a reboot when Wi-Fi or MQTT goes down later.
void NexoraBLEProv::stop() {
    if (!s_running) return;
    s_running = false; // first, so onDisconnect doesn't re-advertise mid-teardown
    const uint32_t before = ESP.getFreeHeap();
    if (!NimBLEDevice::deinit(true)) {
        // Host didn't stop: leave it initialised, just quiet.
        NimBLEDevice::stopAdvertising();
        Serial.println("[prov] BLE fallback stopped (MQTT connected), BLE deinit failed");
        return;
    }
    s_server = nullptr;   // deleted by deinit(true)
    s_inited = false;
    s_state->dpp = nullptr;
    Serial.printf("[prov] BLE fallback stopped (MQTT connected), BLE off: free heap %u -> %u bytes\n",
                  (unsigned)before, (unsigned)ESP.getFreeHeap());
}

#else // NEXORA_HAS_BLE not defined

void NexoraBLEProv::run() {
    Serial.println("[prov] ERROR: this build has no BLE setup (NEXORA_BLE_PROV is off)");
    while (true) { delay(100); }
}
void NexoraBLEProv::begin() {}
bool NexoraBLEProv::poll() { return false; }
void NexoraBLEProv::stop() {}

#endif

} // namespace nexora
