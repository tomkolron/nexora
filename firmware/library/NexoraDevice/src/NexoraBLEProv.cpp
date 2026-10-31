#include "NexoraBLEProv.h"

namespace nexora {

#ifdef NEXORA_HAS_BLE

// Callback that captures the last value written to a characteristic.
// Called from the BLE stack task — read from the main loop via poll().
class ProvCB : public BLECharacteristicCallbacks {
public:
    String value;
    void onWrite(BLECharacteristic* c) override {
        value = String(c->getValue().c_str());
    }
};

// Static BLE state — survives across begin()/poll()/stop() calls.
// Allocated on first begin(); never freed (BLE stack owns it after init).
struct ProvState {
    ProvCB ssid, pass, cmit, did, musr, mpas, brkr, mprt, lank;
};
static ProvState* s_state   = nullptr;
static bool       s_inited  = false;   // BLEDevice::init() called
static bool       s_running = false;   // currently advertising

static void startBle(const String& name) {
    if (!s_inited) {
        BLEDevice::init(name.c_str());
        s_inited = true;
    }

    if (s_state == nullptr) {
        s_state = new ProvState();
    }
    // Reset commit flag in case we're re-entering after a failed attempt.
    s_state->cmit.value = "";

    BLEServer*  server = BLEDevice::createServer();
    // 8 characteristics × 2 handles each + 1 service = 17 minimum; 20 gives headroom.
    BLEService* svc    = server->createService(BLEUUID(NEXORA_PROV_SVC_UUID), 20);

    uint32_t props = BLECharacteristic::PROPERTY_WRITE
                   | BLECharacteristic::PROPERTY_WRITE_NR;

    BLECharacteristic* cSsid = svc->createCharacteristic(NEXORA_PROV_SSID_UUID, props);
    BLECharacteristic* cPass = svc->createCharacteristic(NEXORA_PROV_PASS_UUID, props);
    BLECharacteristic* cCmit = svc->createCharacteristic(NEXORA_PROV_CMIT_UUID, props);
    BLECharacteristic* cDid  = svc->createCharacteristic(NEXORA_PROV_DID_UUID,  props);
    BLECharacteristic* cMusr = svc->createCharacteristic(NEXORA_PROV_MUSR_UUID, props);
    BLECharacteristic* cMpas = svc->createCharacteristic(NEXORA_PROV_MPAS_UUID, props);
    BLECharacteristic* cBrkr = svc->createCharacteristic(NEXORA_PROV_BRKR_UUID, props);
    BLECharacteristic* cMprt = svc->createCharacteristic(NEXORA_PROV_MPRT_UUID, props);
    BLECharacteristic* cLank = svc->createCharacteristic(NEXORA_PROV_LANK_UUID, props);

    cSsid->setCallbacks(&s_state->ssid);
    cPass->setCallbacks(&s_state->pass);
    cCmit->setCallbacks(&s_state->cmit);
    cDid->setCallbacks(&s_state->did);
    cMusr->setCallbacks(&s_state->musr);
    cMpas->setCallbacks(&s_state->mpas);
    cBrkr->setCallbacks(&s_state->brkr);
    cMprt->setCallbacks(&s_state->mprt);
    cLank->setCallbacks(&s_state->lank);

    svc->start();

    BLEAdvertising* adv = BLEDevice::getAdvertising();
    adv->addServiceUUID(NEXORA_PROV_SVC_UUID);
    adv->setScanResponse(true);
    BLEDevice::startAdvertising();
    s_running = true;
}

static bool commitAndSave() {
    if (!s_state || s_state->cmit.value != "1") return false;
    if (s_state->ssid.value.length() == 0) {
        Serial.println("[prov] COMMIT received but SSID is empty — still waiting");
        s_state->cmit.value = "";
        return false;
    }
    Preferences prefs;
    prefs.begin(NVS_NS, false);
    prefs.clear(); // wipe stale values so no leftover keys survive re-provisioning
    prefs.putString(NVS_SSID, s_state->ssid.value);
    prefs.putString(NVS_PASS, s_state->pass.value);
    if (s_state->did.value.length()  > 0) prefs.putString(NVS_DEVICE_ID, s_state->did.value);
    if (s_state->musr.value.length() > 0) prefs.putString(NVS_MQTT_USER, s_state->musr.value);
    if (s_state->mpas.value.length() > 0) prefs.putString(NVS_MQTT_PASS, s_state->mpas.value);
    if (s_state->brkr.value.length() > 0) prefs.putString(NVS_BROKER,    s_state->brkr.value);
    if (s_state->mprt.value.length() > 0) prefs.putString(NVS_MPORT,     s_state->mprt.value);
    if (s_state->lank.value.length() > 0) prefs.putString(NVS_LAN_KEY,   s_state->lank.value);
    prefs.end();
    Serial.printf("[prov] saved SSID='%s' broker='%s:%s' device='%s' — restarting\n",
                  s_state->ssid.value.c_str(), s_state->brkr.value.c_str(),
                  s_state->mprt.value.c_str(), s_state->did.value.c_str());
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

void NexoraBLEProv::stop() {
    if (!s_running) return;
    BLEDevice::stopAdvertising();
    s_running = false;
    Serial.println("[prov] BLE fallback stopped (MQTT connected)");
}

#else // NEXORA_HAS_BLE not defined

void NexoraBLEProv::run() {
    Serial.println("[prov] ERROR: BLEDevice.h not found — BLE not available on this build");
    while (true) { delay(100); }
}
void NexoraBLEProv::begin() {}
bool NexoraBLEProv::poll() { return false; }
void NexoraBLEProv::stop() {}

#endif

} // namespace nexora
