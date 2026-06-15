#include "NexoraBLEProv.h"

namespace nexora {

#ifdef NEXORA_HAS_BLE

// Callback that captures the last value written to a characteristic.
// Called from the BLE stack task — value is read from the main loop.
class ProvCB : public BLECharacteristicCallbacks {
public:
    String value;
    void onWrite(BLECharacteristic* c) override {
        value = String(c->getValue().c_str());
    }
};

void NexoraBLEProv::run() {
    Serial.printf("[prov] BLE provisioning: advertising as '%s'\n", _name.c_str());
    Serial.println("[prov] open Nexora app → Provision to connect");

    BLEDevice::init(_name.c_str());
    BLEServer*  server = BLEDevice::createServer();
    BLEService* svc    = server->createService(NEXORA_PROV_SVC_UUID);

    ProvCB ssidCB, passCB, cmitCB, didCB, musrCB, mpasCB, brkrCB, mprtCB;

    // PROPERTY_WRITE = write with response (writeValue in Web Bluetooth)
    // PROPERTY_WRITE_NR = write without response (writeValueWithoutResponse)
    // Support both so the browser can use whichever it prefers.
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

    cSsid->setCallbacks(&ssidCB);
    cPass->setCallbacks(&passCB);
    cCmit->setCallbacks(&cmitCB);
    cDid->setCallbacks(&didCB);
    cMusr->setCallbacks(&musrCB);
    cMpas->setCallbacks(&mpasCB);
    cBrkr->setCallbacks(&brkrCB);
    cMprt->setCallbacks(&mprtCB);

    svc->start();

    // Name goes in scan response to leave room for 128-bit service UUID in the
    // primary advertisement packet (31-byte limit; UUID alone takes 18 bytes).
    BLEAdvertising* adv = BLEDevice::getAdvertising();
    adv->addServiceUUID(NEXORA_PROV_SVC_UUID);
    adv->setScanResponse(true);
    BLEDevice::startAdvertising();

    while (true) {
        delay(200);
        if (cmitCB.value != "1") continue;
        if (ssidCB.value.length() == 0) {
            Serial.println("[prov] COMMIT received but SSID is empty — still waiting");
            cmitCB.value = "";
            continue;
        }
        Preferences prefs;
        prefs.begin(NVS_NS, false);
        prefs.putString(NVS_SSID, ssidCB.value);
        prefs.putString(NVS_PASS, passCB.value);
        if (didCB.value.length()  > 0) prefs.putString(NVS_DEVICE_ID, didCB.value);
        if (musrCB.value.length() > 0) prefs.putString(NVS_MQTT_USER, musrCB.value);
        if (mpasCB.value.length() > 0) prefs.putString(NVS_MQTT_PASS, mpasCB.value);
        if (brkrCB.value.length() > 0) prefs.putString(NVS_BROKER,    brkrCB.value);
        if (mprtCB.value.length() > 0) prefs.putString(NVS_MPORT,     mprtCB.value);
        prefs.end();
        Serial.printf("[prov] saved SSID='%s' broker='%s' device='%s' — restarting\n",
                      ssidCB.value.c_str(), brkrCB.value.c_str(), didCB.value.c_str());
        delay(500);
        ESP.restart();
    }
}

#else

void NexoraBLEProv::run() {
    Serial.println("[prov] ERROR: BLEDevice.h not found — BLE not available on this build");
    while (true) { delay(100); }
}

#endif

} // namespace nexora
