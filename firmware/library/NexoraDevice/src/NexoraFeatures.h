#pragma once
// NexoraFeatures — which optional modules this image is built with.
//
// The core (Wi-Fi, MQTT, components, OTA, device logins) is always in. Each
// optional module sits behind a NEXORA_WITH_* flag, so a one-relay socket does
// not carry the code for features it never uses:
//
//   NEXORA_WITH_BRIDGE    HTTP-over-MQTT bridge (pulls in HTTPClient, 8 KB MQTT buffer)
//   NEXORA_WITH_LAN       local-first LAN control (mDNS + UDP commands)
//   NEXORA_WITH_PRESENCE  ARP presence scanner (presence/cfg, presence/now)
//   NEXORA_WITH_SCHEDULE  baked-in startup states (setTimezone, addStartupRule, …)
//
// Every flag defaults to 1, so a build that sets none of them gets everything,
// as before. Turn one off with -DNEXORA_WITH_<NAME>=0; the firmware tiers in
// platformio.ini ([tier_minimal], [tier_standard], [tier_full]) set them all.
//
// A module that is off keeps its NexoraDevice API: enableBridge(), enableLan()
// and the startup-state calls still compile and log that the module is not in
// this image, so a sketch written for the full tier builds against any tier.
// BLE provisioning has its own, older flag (NEXORA_BLE_PROV).

#ifndef NEXORA_WITH_BRIDGE
#define NEXORA_WITH_BRIDGE 1
#endif
#ifndef NEXORA_WITH_LAN
#define NEXORA_WITH_LAN 1
#endif
#ifndef NEXORA_WITH_PRESENCE
#define NEXORA_WITH_PRESENCE 1
#endif
#ifndef NEXORA_WITH_SCHEDULE
#define NEXORA_WITH_SCHEDULE 1
#endif

// Name of the tier this image was built as, reported in the system info log.
// Set by the tier envs; otherwise "full" with every module, "custom" without.
#ifndef NEXORA_TIER
#if NEXORA_WITH_BRIDGE && NEXORA_WITH_LAN && NEXORA_WITH_PRESENCE && NEXORA_WITH_SCHEDULE
#define NEXORA_TIER "full"
#else
#define NEXORA_TIER "custom"
#endif
#endif
