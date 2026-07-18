'use client';
import { Suspense, useEffect, useRef, useState } from 'react';
import {
  Box, Button, Checkbox, FormControl, FormLabel, HStack, Input,
  Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, NumberInput, NumberInputField,
  Radio, RadioGroup, Select, Stack, VStack, useDisclosure,
} from '@chakra-ui/react';
import { Reorder } from 'framer-motion';
import { useRouter, useSearchParams } from 'next/navigation';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { parseComponentColor } from '@/components/DeviceWidget';
import {
  ComponentType, IntegrationDevice, ManagedDevice, TemplateComponent, TemplateWithComponents,
  User, assignIntegrationDeviceRoom, buildFirmware, createComponent, createDevice, deleteComponent,
  getDeviceDashboard, getTemplate, listDevices, listRoomIntegrationDevices, reorderIntegrationDevices,
  resolveComponentDevice, sendIntegrationDeviceCommand, sortRoomDevices, triggerOta,
  updateComponent, updateDevice, updateTemplate, useGetUser,
} from '@/lib/api';
import { IntegrationDeviceTile, applyIntegrationCommand } from '@/components/IntegrationDeviceTile';
import SideDrawer, { HamburgerIcon } from '@/components/SideDrawer';
import { useMqtt } from '@/hooks/useMqtt';
import { useDeviceTransport } from '@/lib/transport';
import { AC_CMD_SUFFIX, acCommandPayload, acStateEntries, readAcState } from '@/lib/ac';
import { FORCE_CONNECTED, PING_INTERVAL_MS, PONG_TIMEOUT_MS, STATUS_TICK_MS } from '@/lib/deviceConstants';
import { useIsWide } from '@/hooks/useIsWide';

function slugify(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'component';
}

type GaugePreset = 'percentage' | 'temperature' | 'range';

// Accent palette from the edit-layout handoff.
const ACCENT_PALETTE = ['#a78bfa', '#7aa2f7', '#5ed0c5', '#6bd089', '#e3b341', '#ef7a6e', '#e08bb8'];
const CONTROLLABLE: ComponentType[] = ['toggle', 'ac', 'tv', 'dimmer'];
// Types whose commands go to a single `<topic_suffix>_cmd` topic (mirrors DeviceWidget).
const SIMPLE_CMD_TYPES: ComponentType[] = ['toggle', 'dimmer', 'rgb'];


function rgba16(hex: string): string {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return 'rgba(167,139,250,0.16)';
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.16)`;
}

type SensorKind   = 'analog' | 'dht11' | 'dht22' | 'ds18b20' | 'shtc3';
type AcProtocol   = 'ir' | 'aux_cloud';
type TvProtocol   = 'ir' | 'lg_webos';
type Shtc3Output  = 'temperature' | 'humidity';
type AuxRegion    = 'usa' | 'eu';
type EditDraftState = {
  label: string; type: ComponentType; color: string;
  /** Device this component builds into; '' = room default (oldest device). */
  deviceId: string;
  pin: string; activeLow: boolean; sensorType: SensorKind;
  sdaPin: string; sclPin: string; shtc3Output: Shtc3Output;
  acProtocol: AcProtocol; auxEmail: string; auxPassword: string; auxRegion: AuxRegion;
  tvProtocol: TvProtocol; lgTvIp: string; lgTvPort: string; lgTvMac: string; lgTvKey: string;
  trackHistory: boolean;
  /** Rgb only — green/blue pins (red reuses `pin` above). */
  pinG: string; pinB: string;
};

const defaultForm = {
  component_type: 'toggle' as ComponentType,
  label: '',
  deviceId: '' as string, // '' = room default device
  pin: '' as string,
  activeLow: false,
  sensorType: 'analog' as SensorKind,
  sdaPin: '' as string,
  sclPin: '' as string,
  shtc3Output: 'temperature' as Shtc3Output,
  gaugePreset: 'percentage' as GaugePreset,
  tempScale: 'C' as 'C' | 'F',
  rangeMin: '0', rangeMax: '100', rangeUnit: '',
  color: '#a78bfa',
  trackHistory: false as boolean,
  // AC
  acProtocol: 'ir' as AcProtocol,
  auxEmail: '',
  auxPassword: '',
  auxRegion: 'usa' as AuxRegion,
  // TV
  tvProtocol: 'ir' as TvProtocol,
  lgTvIp: '',
  lgTvPort: '3001',
  lgTvMac: '',
  lgTvKey: '',
  // Rgb — green/blue pins (red reuses `pin` above)
  pinG: '' as string,
  pinB: '' as string,
};

// Build the component's config JSON. Carries hardware mapping + display config.
function buildConfig(form: typeof defaultForm) {
  const base: Record<string, unknown> = { color: form.color };
  if (form.deviceId) base.deviceId = form.deviceId;

  const isShtc3     = (form.component_type === 'sensor' || form.component_type === 'gauge') && form.sensorType === 'shtc3';
  const isAuxCloud  = form.component_type === 'ac' && form.acProtocol === 'aux_cloud';
  const isLgWebos   = form.component_type === 'tv' && form.tvProtocol === 'lg_webos';

  // Standard pin — skip for cloud/network protocols and SHTC3 (uses SDA/SCL)
  if (!isShtc3 && !isAuxCloud && !isLgWebos && form.pin !== '') base.pin = Number(form.pin);

  if (form.component_type === 'toggle') base.activeLow = form.activeLow;

  if (form.component_type === 'rgb') {
    if (form.pinG !== '') base.pinG = Number(form.pinG);
    if (form.pinB !== '') base.pinB = Number(form.pinB);
  }

  if (form.component_type === 'sensor' || form.component_type === 'gauge') {
    base.sensorType = form.sensorType;
    if (isShtc3) {
      if (form.sdaPin !== '') base.sdaPin = Number(form.sdaPin);
      if (form.sclPin !== '') base.sclPin = Number(form.sclPin);
      base.shtc3Output = form.shtc3Output;
    }
    if (form.component_type === 'gauge') base.trackHistory = form.trackHistory;
  }

  if (form.component_type === 'ac') {
    base.acProtocol = form.acProtocol;
    if (isAuxCloud) {
      base.auxEmail    = form.auxEmail;
      base.auxPassword = form.auxPassword;
      base.auxRegion   = form.auxRegion;
    }
  }

  if (form.component_type === 'tv') {
    base.tvProtocol = form.tvProtocol;
    if (isLgWebos) {
      base.lgTvIp   = form.lgTvIp;
      base.lgTvPort = Number(form.lgTvPort) || 3001;
      base.lgTvMac  = form.lgTvMac;
      base.lgTvKey  = form.lgTvKey;
    }
  }

  if (form.component_type !== 'gauge') return JSON.stringify(base);
  if (form.gaugePreset === 'percentage') return JSON.stringify({ ...base, preset: 'percentage' });
  if (form.gaugePreset === 'temperature') return JSON.stringify({ ...base, preset: 'temperature', scale: form.tempScale });
  return JSON.stringify({ ...base, preset: 'range', min: Number(form.rangeMin), max: Number(form.rangeMax), unit: form.rangeUnit });
}

// ── Icons ─────────────────────────────────────────────────────────────────────
function GripIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden style={{ display: 'block' }}>
      <g fill="#565e6c">
        {[4, 8, 12].map(y => (
          <g key={y}><circle cx={6} cy={y} r={1.55} /><circle cx={10} cy={y} r={1.55} /></g>
        ))}
      </g>
    </svg>
  );
}

function GearIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="#9aa1ad" strokeWidth={2} strokeLinecap="round">
      <line x1="4" y1="9" x2="20" y2="9" /><circle cx="15" cy="9" r="2.3" fill="#1b1e26" />
      <line x1="4" y1="15" x2="20" y2="15" /><circle cx="9" cy="15" r="2.3" fill="#1b1e26" />
    </svg>
  );
}

function TypeGlyph({ type, stroke, size }: { type: ComponentType; stroke: string; size: number }) {
  const p = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke, strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  switch (type) {
    case 'ac':
      return <svg {...p}><path d="M4 8h16" /><path d="M4 12h16" /><path d="M4 16h11" /></svg>;
    case 'tv':
      return <svg {...p}><rect x="3" y="5" width="18" height="12" rx="2" /><path d="M8 21h8" /><path d="M12 17v4" /></svg>;
    case 'gauge':
      return <svg {...p}><path d="M5 18a7 7 0 1 1 14 0" /><path d="M12 13.5l3.5-2.5" /></svg>;
    case 'sensor':
      return <svg {...p}><path d="M4.5 11a8 8 0 0 1 15 0" /><path d="M8 13a4 4 0 0 1 8 0" /><circle cx="12" cy="15" r="1" fill={stroke} stroke="none" /></svg>;
    case 'dimmer':
      return <svg {...p}><circle cx="12" cy="12" r="4" /><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" /></svg>;
    case 'rgb':
      return <svg {...p}><circle cx="8" cy="9" r="2.4" fill={stroke} stroke="none" /><circle cx="16" cy="9" r="2.4" fill={stroke} stroke="none" /><circle cx="12" cy="16" r="2.4" fill={stroke} stroke="none" /></svg>;
    default: // toggle → light bulb
      return <svg {...p}><path d="M9.5 18h5" /><path d="M10 21h4" /><path d="M12 3a6 6 0 0 0-3.8 10.7c.5.5.8 1.1.8 2.3h6c0-1.2.3-1.8.8-2.3A6 6 0 0 0 12 3z" /></svg>;
  }
}

function IconTile({ type, on, color, size }: { type: ComponentType; on: boolean; color: string; size: number }) {
  return (
    <span style={{
      width: size, height: size, borderRadius: size >= 36 ? 10 : 9, flexShrink: 0,
      background: on ? color : '#23262f', display: 'flex', alignItems: 'center', justifyContent: 'center',
      transition: 'background 0.18s ease',
    }}>
      <TypeGlyph type={type} stroke={on ? '#16181f' : '#7b8290'} size={Math.round(size * 0.56)} />
    </span>
  );
}

function DeviceChip({ name }: { name: string }) {
  return (
    <span style={{
      display: 'inline-block', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.04em',
      color: '#8a919d', background: '#22252e', borderRadius: 5, padding: '2px 7px',
      maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom',
    }}>{name}</span>
  );
}

function TypeBadge({ type, color }: { type: ComponentType; color: string }) {
  return (
    <span style={{
      display: 'inline-block', fontSize: 10.5, fontWeight: 800, letterSpacing: '0.08em',
      color, background: rgba16(color), borderRadius: 5, padding: '2px 7px',
    }}>{type.toUpperCase()}</span>
  );
}

function TogglePill({ on, color }: { on: boolean; color: string }) {
  return (
    <span style={{
      width: 46, height: 26, borderRadius: 999, flexShrink: 0, display: 'block',
      background: on ? color : '#373d49', position: 'relative', transition: 'background 0.18s ease',
    }}>
      <span style={{
        position: 'absolute', width: 20, height: 20, borderRadius: '50%', background: '#fff',
        top: 3, left: 3, transition: 'transform 0.18s ease', transform: on ? 'translateX(20px)' : 'translateX(0)',
      }} />
    </span>
  );
}

function smallBtnStyle(size: number): React.CSSProperties {
  return {
    width: size, height: size, borderRadius: 9, border: '2px solid #2c313c', background: '#1b1e26',
    display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
    flexShrink: 0, fontFamily: 'inherit', padding: 0,
  };
}

function generateCode(user: User, device: ManagedDevice, components: TemplateComponent[], roomName: string): string {
  const brokerHost = 'iot.trackbudget.app';
  const base = `home/${user.id}/devices/${device.id}`;

  const topicLines = [
    `const char* TOPIC_PING = "${base}/ping";`,
    `const char* TOPIC_PONG = "${base}/pong";`,
    ...components.flatMap(c => {
      const pfx = c.topic_suffix.toUpperCase();
      const p   = `${base}/${c.topic_suffix}`;
      if (c.component_type === 'ac') return [
        `// AC: ${c.label} — whole state arrives as one JSON message on AC_CMD`,
        `const char* TOPIC_${pfx}_AC_CMD = "${p}/ac_cmd";`,
        `const char* TOPIC_${pfx}_POWER  = "${p}/power";`,
        `const char* TOPIC_${pfx}_TEMP   = "${p}/temp";`,
        `const char* TOPIC_${pfx}_MODE   = "${p}/mode";`,
        `const char* TOPIC_${pfx}_FAN    = "${p}/fan";`,
        `const char* TOPIC_${pfx}_SWING  = "${p}/swing";`,
      ];
      if (c.component_type === 'tv') return [
        `// TV: ${c.label}`,
        `const char* TOPIC_${pfx}_POWER     = "${p}/power";`,
        `const char* TOPIC_${pfx}_POWER_CMD = "${p}/power_cmd";`,
        `const char* TOPIC_${pfx}_VOLUME    = "${p}/volume";`,
        `const char* TOPIC_${pfx}_VOLUME_CMD = "${p}/volume_cmd";`,
        `const char* TOPIC_${pfx}_APP       = "${p}/app";`,
        `const char* TOPIC_${pfx}_APP_CMD   = "${p}/app_cmd";`,
      ];
      const lines = [`const char* TOPIC_${pfx} = "${p}";`];
      if (c.cmd_suffix) lines.push(`const char* TOPIC_${pfx}_CMD = "${base}/${c.cmd_suffix}";`);
      return lines;
    }),
  ].join('\n');

  const toggles  = components.filter(c => c.component_type === 'toggle');
  const dimmers  = components.filter(c => c.component_type === 'dimmer');
  const rgbs     = components.filter(c => c.component_type === 'rgb');
  const acComps  = components.filter(c => c.component_type === 'ac');
  const tvComps  = components.filter(c => c.component_type === 'tv');
  const readOnly = components.filter(c => c.component_type === 'gauge' || c.component_type === 'sensor');

  const callbackBody = [
    `  if (String(topic) == TOPIC_PING) { client.publish(TOPIC_PONG, "1", false); return; }`,
    ...toggles.map(c => {
      const v = c.topic_suffix.toUpperCase();
      return `  if (String(topic) == TOPIC_${v}_CMD) {\n    if (msg == "ON") { /* TODO: turn on */ }\n    else             { /* TODO: turn off */ }\n    client.publish(TOPIC_${v}, msg.c_str());\n  }`;
    }),
    ...dimmers.map(c => {
      const v = c.topic_suffix.toUpperCase();
      return `  if (String(topic) == TOPIC_${v}_CMD) {\n    int pct = constrain(msg.toInt(), 0, 100);\n    // TODO: analogWrite(pin, map(pct, 0, 100, 0, 255));\n    client.publish(TOPIC_${v}, String(pct).c_str());\n  }`;
    }),
    ...rgbs.map(c => {
      const v = c.topic_suffix.toUpperCase();
      return `  if (String(topic) == TOPIC_${v}_CMD) {\n    // msg is "#RRGGBB"\n    long hex = strtol(msg.c_str() + 1, nullptr, 16);\n    // TODO: analogWrite(rPin, (hex>>16)&0xFF); analogWrite(gPin, (hex>>8)&0xFF); analogWrite(bPin, hex&0xFF);\n    client.publish(TOPIC_${v}, msg.c_str());\n  }`;
    }),
    ...acComps.flatMap(c => {
      const v = c.topic_suffix.toUpperCase();
      return [
        `  if (String(topic) == TOPIC_${v}_AC_CMD) {`,
        `    // Whole AC state in one JSON message → build & send ONE IR frame (one beep).`,
        `    StaticJsonDocument<192> doc;`,
        `    if (deserializeJson(doc, msg)) return;`,
        `    const char* power = doc["power"] | "OFF";   // "ON" / "OFF"`,
        `    int         temp  = doc["temp"]  | 22;       // 16-30`,
        `    const char* mode  = doc["mode"]  | "Cool";   // Cool/Heat/Dry/Fan/Auto`,
        `    const char* fan   = doc["fan"]   | "Auto";   // Low/Mid/High/Auto`,
        `    const char* swing = doc["swing"] | "Off";    // Off/Horizontal/Vertical/Both`,
        `    // TODO: send a single IR frame encoding the full state above`,
        `    // Echo state back so the app stays in sync:`,
        `    client.publish(TOPIC_${v}_POWER, power);`,
        `    client.publish(TOPIC_${v}_TEMP,  String(temp).c_str());`,
        `    client.publish(TOPIC_${v}_MODE,  mode);`,
        `    client.publish(TOPIC_${v}_FAN,   fan);`,
        `    client.publish(TOPIC_${v}_SWING, swing);`,
        `  }`,
      ];
    }),
    ...tvComps.flatMap(c => {
      const v = c.topic_suffix.toUpperCase();
      return [
        `  if (String(topic) == TOPIC_${v}_POWER_CMD)  { /* TODO: power on/off */ client.publish(TOPIC_${v}_POWER, msg.c_str()); }`,
        `  if (String(topic) == TOPIC_${v}_VOLUME_CMD) { /* TODO: set volume to msg.toInt() (0-30) */ client.publish(TOPIC_${v}_VOLUME, msg.c_str()); }`,
        `  if (String(topic) == TOPIC_${v}_APP_CMD)    { /* TODO: launch app (Spotify/YouTube/Netflix) */ client.publish(TOPIC_${v}_APP, msg.c_str()); }`,
      ];
    }),
    ...(!toggles.length && !dimmers.length && !rgbs.length && !acComps.length && !tvComps.length ? ['  // No command topics in this room'] : []),
  ].join('\n');

  const subscribeLines = [
    ...toggles.map(c => `    client.subscribe(TOPIC_${c.topic_suffix.toUpperCase()}_CMD);`),
    ...dimmers.map(c => `    client.subscribe(TOPIC_${c.topic_suffix.toUpperCase()}_CMD);`),
    ...rgbs.map(c => `    client.subscribe(TOPIC_${c.topic_suffix.toUpperCase()}_CMD);`),
    ...acComps.map(c => `    client.subscribe(TOPIC_${c.topic_suffix.toUpperCase()}_AC_CMD);`),
    ...tvComps.flatMap(c => {
      const v = c.topic_suffix.toUpperCase();
      return [`    client.subscribe(TOPIC_${v}_POWER_CMD);`, `    client.subscribe(TOPIC_${v}_VOLUME_CMD);`,
              `    client.subscribe(TOPIC_${v}_APP_CMD);`];
    }),
  ].join('\n') || '    // No subscriptions';

  const publishHelpers = readOnly.map(c =>
    `void publish${c.topic_suffix.replace(/_./g, m => m[1].toUpperCase())}(float v) {\n  client.publish(TOPIC_${c.topic_suffix.toUpperCase()}, String(v).c_str());\n}`
  ).join('\n\n');

  return `// Room: ${roomName} — Device: ${device.name}
// Pins assigned in layout order
// Requires: "PubSubClient" by Nick O'Leary${acComps.length ? ` and "ArduinoJson" by Benoit Blanchon` : ''} (Library Manager). WiFiClientSecure is built-in.
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
${acComps.length ? '#include <ArduinoJson.h>\n' : ''}
// WiFi
const char* WIFI_SSID = "YOUR_WIFI_SSID";
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";

// Nexora credentials — MQTTS on port 8883 (TLS, direct)
const char* MQTT_BROKER = "${brokerHost}";
const int   MQTT_PORT   = 8883;
const char* MQTT_USER   = "${user.id}";
const char* MQTT_PASS   = "${user.mqtt_secret}";
const char* DEVICE_ID   = "${device.id}";

// Suggested GPIO pins, assigned in layout order
${components.map((c, i) => `#define ${c.topic_suffix.toUpperCase()}_PIN ${4 + i * 2}   // slot ${i + 1}`).join('\n') || '// (no components yet)'}

// Topics
${topicLines}

WiFiClientSecure net;
PubSubClient     client(net);

void callback(char* topic, byte* payload, unsigned int length) {
  String msg = "";
  for (unsigned int i = 0; i < length; i++) msg += (char)payload[i];
${callbackBody}
}
${publishHelpers ? `\n// Sensor helpers\n${publishHelpers}\n` : ''}
void reconnect() {
  while (!client.connected()) {
    if (client.connect(DEVICE_ID, MQTT_USER, MQTT_PASS)) {
      client.subscribe(TOPIC_PING);
${subscribeLines}
    } else { delay(2000); }
  }
}

void setup() {
  Serial.begin(115200);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) delay(500);
  net.setInsecure(); // TLS encrypted, cert verification skipped
  client.setServer(MQTT_BROKER, MQTT_PORT);
  client.setCallback(callback);
  client.setBufferSize(512);
}

void loop() {
  if (!client.connected()) reconnect();
  client.loop();

  // TODO: read sensors and publish here
}`;
}

// ── Phone row (framer Reorder.Item — whole row draggable, touch-friendly) ───────
function PhoneRow({ c, color, tileOn, deviceName, onGear, onRemove, onPersist }: {
  c: TemplateComponent; color: string; tileOn: boolean; deviceName?: string;
  onGear: () => void; onRemove: () => void; onPersist: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  // Don't let a tap on the action buttons start a row drag.
  const stop = (e: React.PointerEvent) => e.stopPropagation();
  return (
    <Reorder.Item
      value={c.id}
      onDragStart={() => setDragging(true)}
      onDragEnd={() => { setDragging(false); onPersist(); }}
      as="div"
      style={{
        listStyle: 'none', display: 'flex', alignItems: 'center', gap: 10, padding: '10px 11px',
        borderRadius: 13, background: '#15171d', cursor: 'grab',
        border: dragging ? `2px dashed ${color}` : '2px solid #2c313c', opacity: dragging ? 0.5 : 1,
      }}
    >
      <span style={{ flexShrink: 0, display: 'flex' }} aria-hidden><GripIcon /></span>
      <IconTile type={c.component_type} on={tileOn} color={color} size={32} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ fontSize: 14, fontWeight: 800, color: '#f4f5f8', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.label}</span>
        <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <TypeBadge type={c.component_type} color={color} />
          {deviceName && <DeviceChip name={deviceName} />}
        </span>
      </div>
      <button onClick={onGear} onPointerDown={stop} aria-label="Edit component" style={smallBtnStyle(32)}><GearIcon /></button>
      <button onClick={onRemove} onPointerDown={stop} aria-label="Remove" style={{ ...smallBtnStyle(32), color: '#8a919d', fontSize: 14 }}>✕</button>
    </Reorder.Item>
  );
}

function buildComponentUpdate(draft: EditDraftState, original: TemplateComponent) {
  let currentCfg: Record<string, unknown> = {};
  try { currentCfg = JSON.parse(original.config) ?? {}; } catch { /* ignore */ }
  const typeChanged = draft.type !== original.component_type;
  const cmd_suffix = typeChanged
    ? (SIMPLE_CMD_TYPES.includes(draft.type) ? `${original.topic_suffix}_cmd` : undefined)
    : (original.cmd_suffix ?? undefined);
  const isShtc3    = (draft.type === 'sensor' || draft.type === 'gauge') && draft.sensorType === 'shtc3';
  const isAuxCloud = draft.type === 'ac' && draft.acProtocol === 'aux_cloud';
  const isLgWebos  = draft.type === 'tv' && draft.tvProtocol === 'lg_webos';
  const cfg: Record<string, unknown> = { ...currentCfg, color: draft.color };
  if (draft.deviceId) cfg.deviceId = draft.deviceId; else delete cfg.deviceId;
  if (!isShtc3 && !isAuxCloud && !isLgWebos) {
    if (draft.pin !== '') cfg.pin = Number(draft.pin); else delete cfg.pin;
  } else { delete cfg.pin; }
  if (draft.type === 'toggle') cfg.activeLow = draft.activeLow; else delete cfg.activeLow;
  if (draft.type === 'rgb') {
    if (draft.pinG !== '') cfg.pinG = Number(draft.pinG); else delete cfg.pinG;
    if (draft.pinB !== '') cfg.pinB = Number(draft.pinB); else delete cfg.pinB;
  } else { delete cfg.pinG; delete cfg.pinB; }
  if (draft.type === 'sensor' || draft.type === 'gauge') {
    cfg.sensorType = draft.sensorType;
    if (isShtc3) {
      if (draft.sdaPin !== '') cfg.sdaPin = Number(draft.sdaPin); else delete cfg.sdaPin;
      if (draft.sclPin !== '') cfg.sclPin = Number(draft.sclPin); else delete cfg.sclPin;
      cfg.shtc3Output = draft.shtc3Output;
    } else { delete cfg.sdaPin; delete cfg.sclPin; delete cfg.shtc3Output; }
    if (draft.type === 'gauge') cfg.trackHistory = draft.trackHistory; else delete cfg.trackHistory;
  } else { delete cfg.sensorType; delete cfg.trackHistory; }
  if (draft.type === 'ac') {
    cfg.acProtocol = draft.acProtocol;
    if (isAuxCloud) {
      cfg.auxEmail = draft.auxEmail; cfg.auxPassword = draft.auxPassword; cfg.auxRegion = draft.auxRegion;
    } else { delete cfg.auxEmail; delete cfg.auxPassword; delete cfg.auxRegion; }
  } else { delete cfg.acProtocol; delete cfg.auxEmail; delete cfg.auxPassword; delete cfg.auxRegion; }
  if (draft.type === 'tv') {
    cfg.tvProtocol = draft.tvProtocol;
    if (isLgWebos) {
      cfg.lgTvIp = draft.lgTvIp; cfg.lgTvPort = Number(draft.lgTvPort) || 3001;
      cfg.lgTvMac = draft.lgTvMac; cfg.lgTvKey = draft.lgTvKey;
    } else { delete cfg.lgTvIp; delete cfg.lgTvPort; delete cfg.lgTvMac; delete cfg.lgTvKey; }
  } else { delete cfg.tvProtocol; delete cfg.lgTvIp; delete cfg.lgTvPort; delete cfg.lgTvMac; delete cfg.lgTvKey; }
  return {
    component_type: draft.type, label: draft.label.trim(),
    topic_suffix: original.topic_suffix, cmd_suffix,
    config: JSON.stringify(cfg),
    grid_x: original.grid_x, grid_y: original.grid_y, grid_w: original.grid_w, grid_h: original.grid_h,
  };
}

function RoomPageContent() {
  const searchParams = useSearchParams();
  const id = searchParams.get('id') ?? '';
  const router = useRouter();
  const { user } = useGetUser();
  const { connected, messages, timestamps, publish } = useMqtt(user?.id, user?.mqtt_secret, user?.mqtt_broker, user?.mqtt_port, user?.mqtt_tls, user?.mqtt_url);
  const { localDevices, stateUpdates, sendCommand } = useDeviceTransport(user?.id, user?.mqtt_secret, publish);
  const [lanMessages, setLanMessages] = useState<Record<string, string>>({});
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), STATUS_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const tabParam = searchParams.get('tab');
  const tab: 'layout' | 'devices' | 'code' = tabParam === 'code' ? 'code' : tabParam === 'devices' ? 'devices' : 'layout';
  const setTab = (t: 'layout' | 'devices' | 'code') =>
    router.push(`/rooms/view?id=${id}&tab=${t === 'layout' ? 'edit' : t}`, { scroll: false });

  const [data, setData] = useState<TemplateWithComponents | null>(null);
  const [device, setDevice] = useState<ManagedDevice | null>(null);
  const [roomDevices, setRoomDevices] = useState<ManagedDevice[]>([]);
  const [allDevices, setAllDevices] = useState<ManagedDevice[]>([]);
  const [newDeviceName, setNewDeviceName] = useState('');
  const [existingDeviceId, setExistingDeviceId] = useState('');
  const [intDevices, setIntDevices] = useState<IntegrationDevice[]>([]);
  const [intOptimistic, setIntOptimistic] = useState<Record<string, string | null>>({});
  const [intOrder, setIntOrder] = useState<string[]>([]);
  const [intDragId, setIntDragId] = useState<string | null>(null);
  const [navDrawerOpen, setNavDrawerOpen] = useState(false);
  const intDragRef = useRef<string | null>(null);
  const intOrderRef = useRef<string[]>([]);
  const intDragChanged = useRef(false);
  useEffect(() => { intOrderRef.current = intOrder; }, [intOrder]);
  const [optimisticStates, setOptimisticStates] = useState<Record<string, string>>({});
  // commandedStates tracks what WE just sent — wins over stale MQTT retained messages.
  // Cleared when the device confirms via LAN; expires naturally when real state arrives.
  const [commandedStates, setCommandedStates] = useState<Record<string, string>>({});
  const [pendingEdits, setPendingEdits] = useState<Record<string, { draft: EditDraftState; original: TemplateComponent }>>({});
  const [pendingAdds, setPendingAdds] = useState<Array<{ tempId: string; form: typeof defaultForm }>>([]);
  const [pendingDeletes, setPendingDeletes] = useState<string[]>([]);
  const [isApplying, setIsApplying] = useState(false);
  const pendingDeletesSet = new Set(pendingDeletes);
  const hasPendingChanges = Object.keys(pendingEdits).length > 0 || pendingAdds.length > 0 || pendingDeletes.length > 0;
  const pendingCount = Object.keys(pendingEdits).length + pendingAdds.length + pendingDeletes.length;
  const [form, setForm] = useState(defaultForm);
  const [roomName, setRoomName] = useState('');
  const [editingName, setEditingName] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraftState>({
    label: '', type: 'toggle', color: '#a78bfa', deviceId: '', pin: '', activeLow: false, sensorType: 'analog',
    sdaPin: '', sclPin: '', shtc3Output: 'temperature',
    acProtocol: 'ir', auxEmail: '', auxPassword: '', auxRegion: 'usa',
    tvProtocol: 'ir', lgTvIp: '', lgTvPort: '3001', lgTvMac: '', lgTvKey: '',
    trackHistory: false,
    pinG: '', pinB: '',
  });

  // Order = the persisted artifact (mapped onto grid_y so the dashboard renders it).
  const [order, setOrder] = useState<string[]>([]);
  const orderRef = useRef<string[]>([]);
  useEffect(() => { orderRef.current = order; }, [order]);
  const dragIdRef = useRef<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const dragChanged = useRef(false);

  const isWide = useIsWide(560);

  const [debugLogs, setDebugLogs] = useState<string[]>([]);
  const [showDebug, setShowDebug] = useState(false);
  const [copied, setCopied] = useState(false);
  const { isOpen: isCompOpen, onOpen: onCompOpen, onClose: onCompClose } = useDisclosure();
  const { isOpen: isDeviceOpen, onOpen: onDeviceOpen, onClose: onDeviceClose } = useDisclosure();
  // ── OTA: one run per device, so multi-device rooms build & deploy in parallel ──
  type OtaRun = {
    // 'built' = compiled successfully but the device is offline, so deploy was
    // skipped rather than showing a misleading "updating" spinner forever.
    status: 'building' | 'deploying' | 'built' | 'done' | 'error';
    buildId?: string;
    error?: string;
    log?: string;
    deployedAt?: number;
  };
  const [otaRuns, setOtaRuns] = useState<Record<string, OtaRun>>({});
  const setRun = (devId: string, run: OtaRun | null) =>
    setOtaRuns(prev => {
      const next = { ...prev };
      if (run) next[devId] = run; else delete next[devId];
      return next;
    });
  const otaBusy = Object.values(otaRuns).some(r => r.status === 'building' || r.status === 'deploying');
  const deviceNameOf = (devId: string) => roomDevices.find(d => d.id === devId)?.name ?? devId;

  // Build & deploy firmware for every room device (or an explicit subset) —
  // each binary contains only that device's assigned components.
  const runOta = async (targets?: ManagedDevice[]) => {
    const devs = targets ?? roomDevices;
    if (devs.length === 0 || otaBusy) return;
    await Promise.all(devs.map(async dev => {
      setRun(dev.id, { status: 'building' });
      try {
        const { build_id } = await buildFirmware(dev.id, {});
        setRun(dev.id, { status: 'building', buildId: build_id });
        // Build result arrives via MQTT: home/{userId}/builds/{buildId}
      } catch (e) {
        const err = e as { response?: { data?: { error?: string } }; message?: string };
        setRun(dev.id, { status: 'error', error: err.response?.data?.error || err.message || 'Build failed' });
      }
    }));
  };

  // Listen for async build completions on MQTT and push each finished build OTA.
  useEffect(() => {
    if (!user) return;
    for (const [devId, run] of Object.entries(otaRuns)) {
      if (run.status !== 'building' || !run.buildId) continue;
      const msg = messages[`home/${user.id}/builds/${run.buildId}`];
      if (!msg) continue;
      try {
        const result = JSON.parse(msg) as { status: string; build_id?: string; error?: string; log?: string };
        if (result.status === 'success' && result.build_id) {
          // Offline devices can't receive the OTA push — showing "updating"
          // for a device that will never come back is misleading, so stop at
          // the build result instead of spinning on a deploy that can't happen.
          if (statusOf(devId) !== 'online') {
            setRun(devId, { status: 'built' });
            setTimeout(() => setOtaRuns(prev => {
              if (prev[devId]?.status !== 'built') return prev;
              const next = { ...prev };
              delete next[devId];
              return next;
            }), 6000);
          } else {
            setRun(devId, { status: 'deploying', deployedAt: Date.now() });
            triggerOta(devId, result.build_id).catch(e => {
              const err = e as { response?: { data?: { error?: string } }; message?: string };
              setRun(devId, { status: 'error', error: err.response?.data?.error || err.message || 'Deploy failed' });
            });
          }
        } else if (result.status === 'failed') {
          setRun(devId, {
            status: 'error',
            error: result.error || 'Build failed',
            log: result.log ? result.log.split('\n').slice(-50).join('\n') : undefined,
          });
        }
      } catch { /* ignore malformed */ }
    }
  }, [messages, otaRuns, user]); // eslint-disable-line react-hooks/exhaustive-deps

  // Detect each device coming back online after its OTA reboot → mark done.
  useEffect(() => {
    if (!user) return;
    for (const [devId, run] of Object.entries(otaRuns)) {
      if (run.status !== 'deploying' || !run.deployedAt) continue;
      const pongTs = timestamps[`home/${user.id}/devices/${devId}/pong`];
      if (pongTs && pongTs > run.deployedAt) {
        setRun(devId, { status: 'done' });
        setTimeout(() => setOtaRuns(prev => {
          if (prev[devId]?.status !== 'done') return prev;
          const next = { ...prev };
          delete next[devId];
          return next;
        }), 4000);
      }
    }
  }, [timestamps, otaRuns, user]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load devices for this room (oldest first — index 0 is the default firmware
  // target) and seed component states from every room device's last-known state.
  const reloadDevices = async (components: TemplateComponent[]) => {
    const devices = await listDevices();
    const assigned = sortRoomDevices(devices.filter(dev => dev.template_id === id));
    setAllDevices(devices);
    setRoomDevices(assigned);
    setDevice(assigned[0] ?? null);
    if (assigned.length === 0) { setOptimisticStates({}); return; }
    const results = await Promise.allSettled(assigned.map(dev => getDeviceDashboard(dev.id)));
    const seeded: Record<string, string> = {};
    results.forEach(r => { if (r.status === 'fulfilled') Object.assign(seeded, r.value.states); });
    for (const comp of components) {
      if (comp.cmd_suffix) {
        const cmdVal = seeded[comp.cmd_suffix];
        if (cmdVal !== undefined && seeded[comp.topic_suffix] === undefined) {
          seeded[comp.topic_suffix] = cmdVal;
        }
      }
    }
    setOptimisticStates(seeded);
  };

  useEffect(() => {
    if (!id) { router.replace('/rooms'); return; }
    getTemplate(id).then(async d => {
      setData(d);
      setRoomName(d.template.name);
      await reloadDevices(d.components);
    });
    listRoomIntegrationDevices(id).then(devs => {
      setIntDevices(devs);
      setIntOrder(devs.map(d => `${d.integration_id}:${d.external_id}`));
    }).catch(() => {});
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleDetach = async (dev: IntegrationDevice) => {
    const key = `${dev.integration_id}:${dev.external_id}`;
    await assignIntegrationDeviceRoom(dev.integration_id, dev.external_id, null);
    setIntDevices(prev => prev.filter(d => d.id !== dev.id));
    setIntOrder(prev => prev.filter(k => k !== key));
  };

  const handleCreateRoomDevice = async () => {
    const name = newDeviceName.trim();
    if (!name) return;
    await createDevice(name, id);
    setNewDeviceName('');
    setExistingDeviceId('');
    onDeviceClose();
    await reloadDevices(data?.components ?? []);
  };

  const handleAssignExistingDevice = async () => {
    const dev = allDevices.find(d => d.id === existingDeviceId);
    if (!dev) return;
    await updateDevice(dev.id, dev.name, id);
    setExistingDeviceId('');
    setNewDeviceName('');
    onDeviceClose();
    await reloadDevices(data?.components ?? []);
  };

  const persistIntOrder = (newOrder: string[]) => {
    const ids = newOrder
      .map(key => intDevices.find(d => `${d.integration_id}:${d.external_id}` === key)?.id)
      .filter((did): did is string => Boolean(did));
    if (ids.length > 0) {
      reorderIntegrationDevices(id, ids).catch(e => console.error('[int-order]', e));
    }
  };

  // Reconcile order whenever the component set changes (keeps local order, appends new, drops removed).
  useEffect(() => {
    if (!data) return;
    const sorted = [...data.components]
      .sort((a, b) => (a.grid_y !== b.grid_y ? a.grid_y - b.grid_y : a.grid_x - b.grid_x))
      .map(c => c.id);
    setOrder(prev => {
      const present = new Set(sorted);
      const kept = prev.filter(cid => present.has(cid));
      const added = sorted.filter(cid => !kept.includes(cid));
      return [...kept, ...added];
    });
  }, [data]);

  // Prefill the edit-component draft when its modal opens.
  useEffect(() => {
    if (!editingId) return;
    // If there's already a staged edit, restore that draft so the user sees their work.
    const staged = pendingEdits[editingId];
    if (staged) { setEditDraft({ ...staged.draft }); return; }
    const c = data?.components.find(x => x.id === editingId);
    if (c) {
      let cfg: Record<string, unknown> = {};
      try { cfg = JSON.parse(c.config) ?? {}; } catch { /* ignore */ }
      setEditDraft({
        label: c.label, type: c.component_type, color: parseComponentColor(c.config),
        deviceId: typeof cfg.deviceId === 'string' ? cfg.deviceId : '',
        pin: cfg.pin !== undefined ? String(cfg.pin) : '',
        activeLow: Boolean(cfg.activeLow),
        sensorType: (typeof cfg.sensorType === 'string' ? cfg.sensorType : 'analog') as SensorKind,
        sdaPin:      cfg.sdaPin !== undefined ? String(cfg.sdaPin) : '',
        sclPin:      cfg.sclPin !== undefined ? String(cfg.sclPin) : '',
        shtc3Output: (cfg.shtc3Output as Shtc3Output) || 'temperature',
        acProtocol:  (cfg.acProtocol as AcProtocol) || 'ir',
        auxEmail:    (cfg.auxEmail as string) || '',
        auxPassword: (cfg.auxPassword as string) || '',
        auxRegion:   (cfg.auxRegion as AuxRegion) || 'usa',
        tvProtocol:  (cfg.tvProtocol as TvProtocol) || 'ir',
        lgTvIp:      (cfg.lgTvIp as string) || '',
        lgTvPort:    cfg.lgTvPort !== undefined ? String(cfg.lgTvPort) : '3001',
        lgTvMac:     (cfg.lgTvMac as string) || '',
        lgTvKey:     (cfg.lgTvKey as string) || '',
        trackHistory: Boolean(cfg.trackHistory),
        pinG: cfg.pinG !== undefined ? String(cfg.pinG) : '',
        pinB: cfg.pinB !== undefined ? String(cfg.pinB) : '',
      });
    }
  }, [editingId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-stage every field change as the user types — no save button needed.
  // Skip staging when the draft is identical to the saved component (no-op open/close).
  useEffect(() => {
    if (!editingId || !editDraft.label.trim()) return;
    const original = pendingEdits[editingId]?.original
      ?? data?.components.find(c => c.id === editingId);
    if (!original) return;
    const update = buildComponentUpdate(editDraft, original);
    if (
      update.component_type === original.component_type &&
      update.label === original.label &&
      update.config === original.config
    ) {
      // Draft matches saved state — remove any stale pending edit if present.
      setPendingEdits(prev => {
        if (!prev[editingId]) return prev;
        const next = { ...prev };
        delete next[editingId];
        return next;
      });
      return;
    }
    setPendingEdits(prev => ({ ...prev, [editingId]: { draft: { ...editDraft }, original } }));
  }, [editDraft]); // eslint-disable-line react-hooks/exhaustive-deps

  const reload = () => getTemplate(id).then(setData);

  useEffect(() => {
    if (!id || hasPendingChanges) return;
    window.addEventListener('nexora:sync-complete', reload);
    return () => window.removeEventListener('nexora:sync-complete', reload);
  }, [id, hasPendingChanges]);

  // Merge LAN state updates into local message cache and clear any commanded state
  // for keys that the device just confirmed — LAN is authoritative.
  useEffect(() => {
    if (!stateUpdates || !user) return;
    const { deviceId, entries } = stateUpdates;
    const topicPrefix = `home/${user.id}/devices/${deviceId}`;
    setLanMessages(prev => ({
      ...prev,
      ...Object.fromEntries(
        Object.entries(entries).map(([k, v]) => [`${topicPrefix}/${k}`, v])
      ),
    }));
    setCommandedStates(prev => {
      const next = { ...prev };
      for (const k of Object.keys(entries)) delete next[k];
      return next;
    });
  }, [stateUpdates, user?.id]);

  // Device a component lives on: its pinned device if still in the room, else
  // the room default (oldest). Must match the backend's firmware-build rule.
  const deviceFor = (c: Pick<TemplateComponent, 'config'>) => resolveComponentDevice(c, roomDevices);

  const getState = (c: TemplateComponent, topicSuffix: string) => {
    const dev = deviceFor(c);
    if (!dev) return undefined;
    // Priority: fresh LAN state > what we just commanded > MQTT (may be stale retained) > seed
    return lanMessages[`home/${user?.id}/devices/${dev.id}/${topicSuffix}`]
      ?? commandedStates[topicSuffix]
      ?? messages[`home/${user?.id}/devices/${dev.id}/${topicSuffix}`]
      ?? optimisticStates[topicSuffix];
  };

  const handleCommand = (c: TemplateComponent, cmdSuffix: string, value: string) => {
    const dev = deviceFor(c);
    if (!user || !dev) return;
    sendCommand(dev.id, cmdSuffix, value);
    // AC sends its whole state as one JSON ac_cmd — expand it into the individual
    // state topics so the UI reflects every field immediately.
    if (cmdSuffix.endsWith(`/${AC_CMD_SUFFIX}`)) {
      const topicPrefix = cmdSuffix.slice(0, -(AC_CMD_SUFFIX.length + 1));
      const entries = acStateEntries(topicPrefix, value);
      setOptimisticStates(prev => ({ ...prev, ...entries }));
      setCommandedStates(prev => ({ ...prev, ...entries }));
      return;
    }
    const stateSuffix = cmdSuffix.endsWith('_cmd') ? cmdSuffix.slice(0, -4) : 'state';
    setOptimisticStates(prev => ({ ...prev, [stateSuffix]: value }));
    setCommandedStates(prev => ({ ...prev, [stateSuffix]: value }));
  };

  const statusOf = (devId: string): 'online' | 'offline' => {
    if (FORCE_CONNECTED) return 'online';
    if (!user) return 'offline';
    if (localDevices.has(devId)) return 'online';
    const pongTs = timestamps[`home/${user.id}/devices/${devId}/pong`];
    if (!pongTs) return 'offline';
    return (Date.now() - pongTs < PONG_TIMEOUT_MS) ? 'online' : 'offline';
  };
  const onlineCount = roomDevices.filter(d => statusOf(d.id) === 'online').length;
  const deviceOnline = onlineCount > 0;
  const controlEnabledFor = (devId: string | undefined) =>
    Boolean(devId) && (FORCE_CONNECTED || localDevices.has(devId!) || (connected && statusOf(devId!) === 'online'));

  // Which device the ESP32-code tab shows (defaults to the room default device).
  const [codeDeviceId, setCodeDeviceId] = useState('');
  const codeDevice = roomDevices.find(d => d.id === codeDeviceId) ?? device;

  // Append incoming log messages to the debug panel (keep last 100).
  const logTopic = user && codeDevice ? `home/${user.id}/devices/${codeDevice.id}/log` : '';
  useEffect(() => {
    if (!logTopic) return;
    const msg = messages[logTopic];
    if (!msg) return;
    setDebugLogs(prev => [...prev.slice(-99), msg]);
  }, [messages[logTopic]]); // eslint-disable-line react-hooks/exhaustive-deps

  const roomDeviceIds = roomDevices.map(d => d.id).join(',');
  useEffect(() => {
    if (!user || !connected || roomDevices.length === 0) return;
    roomDevices.forEach(d => publish(`home/${user.id}/devices/${d.id}/ping`, '1'));
  }, [roomDeviceIds, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!user || roomDevices.length === 0) return;
    const timer = setInterval(() => {
      if (connected) roomDevices.forEach(d => publish(`home/${user.id}/devices/${d.id}/ping`, '1'));
    }, PING_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [roomDeviceIds, user?.id, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (!hasPendingChanges) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasPendingChanges]);

  const saveName = async () => { await updateTemplate(id, roomName); setEditingName(false); await reload(); };

  const handleAddComponent = () => {
    if (!form.label.trim()) return;
    const tempId = `pending-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    setPendingAdds(prev => [...prev, { tempId, form: { ...form } }]);
    setForm(defaultForm);
    onCompClose();
  };

  const handleDeleteComponent = (cid: string) => {
    if (editingId === cid) setEditingId(null);
    // If it's a pending add, just remove it locally — no server call needed.
    if (pendingAdds.some(pa => pa.tempId === cid)) {
      setPendingAdds(prev => prev.filter(pa => pa.tempId !== cid));
      return;
    }
    // Remove any staged edit for this component, then mark as pending delete.
    setPendingEdits(prev => { const next = { ...prev }; delete next[cid]; return next; });
    setPendingDeletes(prev => [...prev.filter(id => id !== cid), cid]);
  };

  const colorOf = (c: TemplateComponent) => {
    const pe = pendingEdits[c.id];
    if (pe) return pe.draft.color;
    return parseComponentColor(c.config);
  };


  const applyChanges = async () => {
    if (!data || isApplying || otaBusy) return;
    setIsApplying(true);
    try {
      // Only devices whose assigned component set is actually touched by this
      // apply need a rebuild — otherwise every save recompiles every device in
      // the room, even ones with no changes. For edits, both the old and new
      // device matter (assignment may have moved between devices).
      const affectedDeviceIds = new Set<string>();
      const noteDevice = (cfgSource: Pick<TemplateComponent, 'config'>) => {
        const dev = deviceFor(cfgSource);
        if (dev) affectedDeviceIds.add(dev.id);
      };
      for (const cid of pendingDeletes) {
        const orig = data.components.find(c => c.id === cid);
        if (orig) noteDevice(orig);
      }
      for (const { form: f } of pendingAdds) {
        noteDevice({ config: buildConfig(f) });
      }
      for (const [cid, { draft, original }] of Object.entries(pendingEdits)) {
        if (pendingDeletesSet.has(cid)) continue;
        noteDevice(original);
        noteDevice({ config: buildComponentUpdate(draft, original).config });
      }

      for (const cid of pendingDeletes) {
        await deleteComponent(cid);
      }
      // Suffixes must be unique within the room — duplicates collide on MQTT
      // topics and produce duplicate identifiers in the generated firmware.
      const usedSuffixes = new Set(
        data.components.filter(c => !pendingDeletesSet.has(c.id)).map(c => c.topic_suffix)
      );
      for (const { form: f } of pendingAdds) {
        let slug = slugify(f.label);
        if (usedSuffixes.has(slug)) {
          let i = 2;
          while (usedSuffixes.has(`${slug}_${i}`)) i++;
          slug = `${slug}_${i}`;
        }
        usedSuffixes.add(slug);
        await createComponent(id, {
          component_type: f.component_type,
          label: f.label,
          topic_suffix: slug,
          cmd_suffix: SIMPLE_CMD_TYPES.includes(f.component_type) ? `${slug}_cmd` : undefined,
          config: buildConfig(f),
          grid_x: 0, grid_y: 999,
          grid_w: 2, grid_h: 2,
        });
      }
      for (const [cid, { draft, original }] of Object.entries(pendingEdits)) {
        if (pendingDeletesSet.has(cid)) continue;
        await updateComponent(cid, buildComponentUpdate(draft, original));
      }
      await reload();
      setPendingEdits({});
      setPendingAdds([]);
      setPendingDeletes([]);
      runOta(roomDevices.filter(d => affectedDeviceIds.has(d.id)));
    } catch (e) {
      // Keep the pending changes staged so the user can retry.
      console.error('[room] apply failed', e);
      alert('Failed to apply some changes — check your connection and try again.');
    } finally {
      setIsApplying(false);
    }
  };

  // Persist order by writing grid_y = index (grid_x = 0); the dashboard sorts by (grid_y, grid_x).
  const persistOrder = async (newOrder: string[]) => {
    if (!data) return;
    await Promise.all(newOrder.map(async (cid, idx) => {
      const c = data.components.find(x => x.id === cid);
      if (!c) return;
      if (c.grid_y !== idx || c.grid_x !== 0) {
        await updateComponent(c.id, {
          component_type: c.component_type, label: c.label,
          topic_suffix: c.topic_suffix, cmd_suffix: c.cmd_suffix ?? undefined,
          config: c.config, grid_x: 0, grid_y: idx, grid_w: c.grid_w, grid_h: c.grid_h,
        });
      }
    }));
    await reload();
  };

  // HTML5 drag (desktop grid)
  const onDragStart = (cid: string) => { dragIdRef.current = cid; setDragId(cid); dragChanged.current = false; };
  const onDragEnter = (overId: string) => {
    const cur = dragIdRef.current;
    if (!cur || cur === overId) return;
    setOrder(prev => {
      const from = prev.indexOf(cur), to = prev.indexOf(overId);
      if (from < 0 || to < 0) return prev;
      const next = [...prev];
      next.splice(from, 1);
      next.splice(to, 0, cur);
      dragChanged.current = true;
      return next;
    });
  };
  const onDragEnd = () => {
    dragIdRef.current = null;
    setDragId(null);
    if (dragChanged.current) { dragChanged.current = false; persistOrder(orderRef.current); }
  };

  // Toggle on/off — mirrors DeviceWidget control semantics.
  const isOnOf = (c: TemplateComponent) =>
    (c.component_type === 'ac' || c.component_type === 'tv')
      ? getState(c, `${c.topic_suffix}/power`) === 'ON'
      : c.component_type === 'dimmer'
      ? (parseInt(getState(c, c.topic_suffix) ?? '0', 10) || 0) > 0
      : getState(c, c.topic_suffix) === 'ON';

  const toggleComponent = (c: TemplateComponent) => {
    if (!controlEnabledFor(deviceFor(c)?.id)) return;
    const on = isOnOf(c);
    if (c.component_type === 'toggle') { handleCommand(c, c.cmd_suffix ?? 'cmd', on ? 'OFF' : 'ON'); return; }
    if (c.component_type === 'dimmer') { handleCommand(c, c.cmd_suffix ?? 'cmd', on ? '0' : '100'); return; }
    if (c.component_type === 'tv') { handleCommand(c, `${c.topic_suffix}/power_cmd`, on ? 'OFF' : 'ON'); return; }
    if (c.component_type === 'ac') {
      // Whole AC state in one ac_cmd → a single IR frame (one beep).
      const state = readAcState(s => getState(c, `${c.topic_suffix}/${s}`));
      state.power = on ? 'OFF' : 'ON';
      handleCommand(c, `${c.topic_suffix}/${AC_CMD_SUFFIX}`, acCommandPayload(state));
    }
  };

  if (!data) {
    return <div style={{ background: '#0e0f13', minHeight: '100dvh', padding: 22, color: '#6f7787' }}>Loading…</div>;
  }

  const byId = new Map(data.components.map(c => [c.id, c] as const));

  // Apply pending edits to server components for display (label, type, color).
  const displayById = new Map(data.components.map(c => {
    const pe = pendingEdits[c.id];
    if (!pe) return [c.id, c] as const;
    let cfg: Record<string, unknown> = {};
    try { cfg = JSON.parse(c.config) ?? {}; } catch { /* ignore */ }
    cfg.color = pe.draft.color;
    return [c.id, { ...c, label: pe.draft.label, component_type: pe.draft.type, config: JSON.stringify(cfg) }] as const;
  }));

  // Ordered real components: exclude pending deletes, apply pending edit display values.
  const orderedComponents = order
    .filter(cid => !pendingDeletesSet.has(cid) && !pendingAdds.some(pa => pa.tempId === cid))
    .map(cid => displayById.get(cid))
    .filter((c): c is TemplateComponent => Boolean(c));

  // Pending adds shown at the end of the list as unsaved preview cards.
  const pendingAddComponents: TemplateComponent[] = pendingAdds.map((pa, i) => ({
    id: pa.tempId,
    template_id: id,
    component_type: pa.form.component_type,
    label: pa.form.label || 'New component',
    topic_suffix: slugify(pa.form.label || 'component'),
    cmd_suffix: SIMPLE_CMD_TYPES.includes(pa.form.component_type) ? `${slugify(pa.form.label || 'component')}_cmd` : null,
    config: buildConfig(pa.form),
    grid_x: 0, grid_y: orderedComponents.length + i,
    grid_w: 2, grid_h: 2,
    created_at: new Date().toISOString(),
  }));

  const editingComponent = editingId ? byId.get(editingId) ?? null : null;

  const multiDevice = roomDevices.length > 1;
  const componentsForDevice = (devId: string) =>
    orderedComponents.filter(c => deviceFor(c)?.id === devId);
  const generatedCode = user && codeDevice
    ? generateCode(user, codeDevice, componentsForDevice(codeDevice.id), data.template.name)
    : '';

  // Live OTA state, straight from the selected device's MQTT topics (already subscribed).
  const fwVersion = user && codeDevice ? messages[`home/${user.id}/devices/${codeDevice.id}/fw`] : undefined;
  const otaStatusRaw = user && codeDevice ? messages[`home/${user.id}/devices/${codeDevice.id}/ota/status`] : undefined;
  let otaPhase = '';
  let otaTargetVersion = '';
  if (otaStatusRaw) {
    try {
      const o = JSON.parse(otaStatusRaw) as { phase?: string; version?: string };
      otaPhase = o.phase ?? '';
      otaTargetVersion = o.version ?? '';
    } catch { /* ignore malformed */ }
  }

  // ── Chrome pieces ─────────────────────────────────────────────────────────
  const isUpdating = Object.values(otaRuns).some(r => r.status === 'deploying');
  const onlineText = multiDevice
    ? `${onlineCount}/${roomDevices.length} ONLINE`
    : (deviceOnline ? 'ONLINE' : 'OFFLINE');
  const onlinePill = (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999,
      fontSize: 11, fontWeight: 800, letterSpacing: '0.06em',
      background: isUpdating ? 'rgba(234,179,8,0.12)' : (deviceOnline ? 'rgba(167,139,250,0.16)' : '#1b1e26'),
      color: isUpdating ? '#fbbf24' : (deviceOnline ? '#c4b5fd' : '#8a919d'),
    }}>
      <span style={{ width: 7, height: 7, borderRadius: '50%', background: isUpdating ? '#fbbf24' : (deviceOnline ? '#a78bfa' : '#6f7787') }} />
      {isUpdating
        ? (isWide ? 'DEVICE UPDATING' : 'UPDATING')
        : (isWide && !multiDevice ? `DEVICE ${onlineText}` : onlineText)
      }
    </span>
  );

  const nameBlock = (
    editingName ? (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <input
          value={roomName}
          onChange={e => setRoomName(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && saveName()}
          autoFocus
          style={{
            background: '#1b1e26', border: '2px solid #2c313c', borderRadius: 10, padding: '6px 10px',
            color: '#fff', fontSize: isWide ? 18 : 16, fontWeight: 800, fontFamily: 'inherit', outline: 'none', width: 200,
          }}
        />
        <button onClick={saveName} style={{ background: '#a78bfa', color: '#16181f', border: 'none', borderRadius: 9, padding: '6px 12px', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>Save</button>
        <button onClick={() => { setEditingName(false); setRoomName(data.template.name); }} style={{ background: 'transparent', border: 'none', color: '#7b8290', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>Cancel</button>
      </div>
    ) : (
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
        <span style={{ fontSize: isWide ? 20 : 19, fontWeight: 800, color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{data.template.name}</span>
        <button onClick={() => setEditingName(true)} style={{ background: 'transparent', border: 'none', color: '#7b8290', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}>Rename</button>
      </div>
    )
  );

  const tabBar = (
    <div style={{ display: 'flex', gap: 26, padding: isWide ? '0 22px' : '0 16px', borderBottom: '2px solid #21242c' }}>
      {([['layout', 'Edit layout'], ['devices', 'Devices'], ['code', 'ESP32 code']] as const).map(([key, label]) => {
        const active = tab === key;
        return (
          <button
            key={key}
            onClick={() => setTab(key)}
            style={{
              background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'inherit',
              fontSize: isWide ? 14 : 13, fontWeight: 800, padding: isWide ? '14px 0' : '11px 0',
              color: active ? '#fff' : '#6b7280',
              borderBottom: `3px solid ${active ? '#a78bfa' : 'transparent'}`, marginBottom: -2,
            }}
          >{label}</button>
        );
      })}
    </div>
  );

  const addButton = (full: boolean) => (
    <button
      onClick={onCompOpen}
      style={{
        background: '#a78bfa', color: '#16181f', border: 'none', borderRadius: 12,
        padding: '11px 18px', fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
        width: full ? '100%' : undefined, whiteSpace: 'nowrap',
      }}
    >+ Add component</button>
  );

  const addTile = (
    <button
      onClick={onCompOpen}
      style={{
        border: '2px dashed #3a4150', borderRadius: 14, background: 'transparent', cursor: 'pointer',
        minHeight: 122, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        gap: 4, color: '#a78bfa', fontFamily: 'inherit',
      }}
    >
      <span style={{ fontSize: 26, lineHeight: 1 }}>+</span>
      <span style={{ fontSize: 13, fontWeight: 800 }}>Add component</span>
    </button>
  );

  const deviceCardStyle: React.CSSProperties = {
    background: '#15171d', border: '2px solid #2c313c', borderRadius: 14,
    padding: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14,
  };

  // ── Desktop grid card ───────────────────────────────────────────────────────
  const gridCard = (c: TemplateComponent) => {
    const color = colorOf(c);
    const controllable = CONTROLLABLE.includes(c.component_type);
    const on = controllable && isOnOf(c);
    const tileOn = controllable ? on : true;
    const isDragging = dragId === c.id;
    const ctrlOk = controlEnabledFor(deviceFor(c)?.id);
    return (
      <div
        key={c.id}
        draggable
        onDragStart={() => onDragStart(c.id)}
        onDragEnd={onDragEnd}
        onDragEnter={() => onDragEnter(c.id)}
        onDragOver={e => e.preventDefault()}
        style={{
          background: '#15171d', borderRadius: 14, padding: '13px 14px', cursor: 'grab',
          border: isDragging ? `2px dashed ${color}` : '2px solid #2c313c',
          opacity: isDragging ? 0.5 : 1, display: 'flex', flexDirection: 'column',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <span style={{ display: 'flex', flexShrink: 0 }} aria-hidden><GripIcon /></span>
          <span style={{ flex: 1 }} />
          <button onClick={() => setEditingId(c.id)} onMouseDown={e => e.stopPropagation()} aria-label="Edit component" style={smallBtnStyle(30)}><GearIcon /></button>
          <button onClick={() => handleDeleteComponent(c.id)} onMouseDown={e => e.stopPropagation()} aria-label="Remove" style={{ ...smallBtnStyle(30), color: '#8a919d', fontSize: 14 }}>✕</button>
        </div>
        <div style={{
          display: 'flex', alignItems: 'center', gap: 12, marginTop: 13,
          background: '#1b1e26', border: '2px solid #2c313c', borderRadius: 11, padding: '12px 13px',
        }}>
          <IconTile type={c.component_type} on={tileOn} color={color} size={36} />
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 15, fontWeight: 800, color: '#f4f5f8', lineHeight: 1.2 }}>{c.label}</span>
            <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <TypeBadge type={c.component_type} color={color} />
              {multiDevice && deviceFor(c) && <DeviceChip name={deviceFor(c)!.name} />}
            </span>
          </div>
          {controllable ? (
            <button
              onClick={() => toggleComponent(c)}
              aria-label="Toggle"
              style={{ background: 'none', border: 'none', padding: 0, cursor: ctrlOk ? 'pointer' : 'default', marginLeft: 4, opacity: ctrlOk ? 1 : 0.5 }}
            >
              <TogglePill on={on} color={color} />
            </button>
          ) : (
            <span style={{ fontSize: 14, fontWeight: 800, color, marginLeft: 4 }}>{getState(c, c.topic_suffix) ?? '—'}</span>
          )}
        </div>
      </div>
    );
  };

  const pendingAddCard = (c: TemplateComponent) => {
    const color = parseComponentColor(c.config);
    return (
      <div
        key={c.id}
        style={{
          background: '#15171d', borderRadius: 14, padding: '13px 14px',
          border: `2px dashed ${color}`, opacity: 0.85, display: 'flex', flexDirection: 'column',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <span style={{ flex: 1 }} />
          <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.08em', color: '#e3b341', background: 'rgba(227,179,65,0.13)', borderRadius: 5, padding: '2px 7px' }}>PENDING</span>
          <button onClick={() => handleDeleteComponent(c.id)} aria-label="Remove" style={{ ...smallBtnStyle(30), color: '#8a919d', fontSize: 14 }}>✕</button>
        </div>
        <div style={{
          display: 'flex', alignItems: 'center', gap: 12, marginTop: 13,
          background: '#1b1e26', border: '2px solid #2c313c', borderRadius: 11, padding: '12px 13px',
        }}>
          <IconTile type={c.component_type} on={false} color={color} size={36} />
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 15, fontWeight: 800, color: '#f4f5f8', lineHeight: 1.2 }}>{c.label}</span>
            <span><TypeBadge type={c.component_type} color={color} /></span>
          </div>
        </div>
      </div>
    );
  };

  const pendingAddPhoneRow = (c: TemplateComponent) => {
    const color = parseComponentColor(c.config);
    return (
      <div
        key={c.id}
        style={{
          listStyle: 'none', display: 'flex', alignItems: 'center', gap: 10, padding: '10px 11px',
          borderRadius: 13, background: '#15171d', border: `2px dashed ${color}`, opacity: 0.85,
        }}
      >
        <IconTile type={c.component_type} on={false} color={color} size={32} />
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ fontSize: 14, fontWeight: 800, color: '#f4f5f8', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.label}</span>
          <span><TypeBadge type={c.component_type} color={color} /></span>
        </div>
        <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.08em', color: '#e3b341', background: 'rgba(227,179,65,0.13)', borderRadius: 5, padding: '2px 7px' }}>PENDING</span>
        <button onClick={() => handleDeleteComponent(c.id)} aria-label="Remove" style={{ ...smallBtnStyle(32), color: '#8a919d', fontSize: 14 }}>✕</button>
      </div>
    );
  };

  // Integration device command handler (shared by grid card and phone row)
  const intCmd = (dev: IntegrationDevice) => async (command: string, params?: Record<string, unknown>) => {
    const key = `${dev.integration_id}:${dev.external_id}`;
    const cur = key in intOptimistic ? intOptimistic[key] : dev.state;
    const next = applyIntegrationCommand(cur, command, params);
    setIntOptimistic(p => ({ ...p, [key]: next }));
    try {
      await sendIntegrationDeviceCommand(dev.integration_id, dev.external_id, command, params);
    } catch {
      setIntOptimistic(p => ({ ...p, [key]: cur }));
    }
  };

  // Wide layout: draggable grid card for an integration device
  const intGridCard = (key: string) => {
    const dev = intDevices.find(d => `${d.integration_id}:${d.external_id}` === key);
    if (!dev) return null;
    const effectiveState = key in intOptimistic ? intOptimistic[key] : dev.state;
    const isDragging = intDragId === key;
    return (
      <div
        key={key}
        draggable
        onDragStart={() => { intDragRef.current = key; setIntDragId(key); intDragChanged.current = false; }}
        onDragEnd={() => {
          intDragRef.current = null;
          setIntDragId(null);
          if (intDragChanged.current) { intDragChanged.current = false; persistIntOrder(intOrderRef.current); }
        }}
        onDragEnter={() => {
          const cur = intDragRef.current;
          if (!cur || cur === key) return;
          intDragChanged.current = true;
          setIntOrder(prev => {
            const from = prev.indexOf(cur), to = prev.indexOf(key);
            if (from < 0 || to < 0) return prev;
            const next = [...prev];
            next.splice(from, 1);
            next.splice(to, 0, cur);
            return next;
          });
        }}
        onDragOver={e => e.preventDefault()}
        style={{
          background: '#15171d', borderRadius: 14, padding: '13px 14px', cursor: 'grab',
          border: isDragging ? '2px dashed #7aa2f7' : '2px solid #2c313c',
          opacity: isDragging ? 0.5 : 1, display: 'flex', flexDirection: 'column',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 10 }}>
          <span style={{ display: 'flex', flexShrink: 0 }} aria-hidden><GripIcon /></span>
          <span style={{ flex: 1, fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: '#565e6c' }}>INTEGRATION</span>
          <button
            onClick={() => handleDetach(dev)}
            onMouseDown={e => e.stopPropagation()}
            aria-label="Detach from room"
            style={{ ...smallBtnStyle(30), color: '#8a919d', fontSize: 12, fontWeight: 700, padding: '0 10px', width: 'auto' }}
          >Detach</button>
        </div>
        <IntegrationDeviceTile dev={dev} effectiveState={effectiveState} onCommand={intCmd(dev)} />
      </div>
    );
  };

  // Narrow layout: Reorder.Item row for an integration device
  const intPhoneRow = (key: string) => {
    const dev = intDevices.find(d => `${d.integration_id}:${d.external_id}` === key);
    if (!dev) return null;
    const effectiveState = key in intOptimistic ? intOptimistic[key] : dev.state;
    const stop = (e: React.PointerEvent) => e.stopPropagation();
    return (
      <Reorder.Item
        value={key}
        key={key}
        as="div"
        onDragEnd={() => persistIntOrder(intOrderRef.current)}
        style={{ listStyle: 'none', borderRadius: 13, background: '#15171d', border: '2px solid #2c313c', overflow: 'hidden' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 11px', cursor: 'grab' }}>
          <span style={{ flexShrink: 0, display: 'flex' }} aria-hidden><GripIcon /></span>
          <span style={{ flex: 1, fontSize: 14, fontWeight: 800, color: '#f4f5f8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dev.name}</span>
          <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.06em', color: '#565e6c', flexShrink: 0 }}>{dev.device_type.toUpperCase()}</span>
          <button onClick={() => handleDetach(dev)} onPointerDown={stop} style={{ ...smallBtnStyle(32), color: '#8a919d', fontSize: 11, fontWeight: 700, padding: '0 8px', width: 'auto' }}>Detach</button>
        </div>
        {/* Stop pointer events on controls so slider drags don't trigger row reorder */}
        <div onPointerDown={stop} style={{ padding: '0 11px 11px' }}>
          <IntegrationDeviceTile dev={dev} effectiveState={effectiveState} onCommand={intCmd(dev)} />
        </div>
      </Reorder.Item>
    );
  };

  const totalCount = orderedComponents.length + pendingAddComponents.length + intDevices.length;

  const layoutTab = isWide ? (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
        <div>
          <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.16em', color: '#7b8290', textTransform: 'uppercase', marginBottom: 6 }}>
            COMPONENTS · {totalCount}
          </div>
          <div style={{ fontSize: 14, color: '#8a919d' }}>Drag a card to reorder. Order flows left → right, then to the next row.</div>
        </div>
        {addButton(false)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(258px, 1fr))', gap: 12, alignItems: 'start' }}>
        {orderedComponents.map(gridCard)}
        {pendingAddComponents.map(pendingAddCard)}
        {intOrder.map(intGridCard)}
        {addTile}
      </div>
    </>
  ) : (
    <>
      <div style={{ fontSize: 12, color: '#7b8290', marginBottom: 12 }}>
        Drag a row to reorder · tap the gear to edit it.
      </div>
      <Reorder.Group
        axis="y"
        as="div"
        values={order.filter(cid => !pendingDeletesSet.has(cid) && !pendingAdds.some(pa => pa.tempId === cid))}
        onReorder={setOrder}
        style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 9 }}
      >
        {orderedComponents.map(c => {
          const controllable = CONTROLLABLE.includes(c.component_type);
          const tileOn = controllable ? isOnOf(c) : true;
          return (
            <PhoneRow
              key={c.id}
              c={c}
              color={colorOf(c)}
              tileOn={tileOn}
              deviceName={multiDevice ? deviceFor(c)?.name : undefined}
              onGear={() => setEditingId(c.id)}
              onRemove={() => handleDeleteComponent(c.id)}
              onPersist={() => persistOrder(orderRef.current)}
            />
          );
        })}
      </Reorder.Group>
      {pendingAddComponents.map(pendingAddPhoneRow)}
      {intOrder.length > 0 && (
        <>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', color: '#565e6c', textTransform: 'uppercase', margin: '14px 0 8px' }}>
            Integrations
          </div>
          <Reorder.Group
            axis="y"
            as="div"
            values={intOrder}
            onReorder={setIntOrder}
            style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 9 }}
          >
            {intOrder.map(intPhoneRow)}
          </Reorder.Group>
        </>
      )}
      <button
        onClick={onCompOpen}
        style={{
          width: '100%', marginTop: 9, padding: '13px 0', borderRadius: 14, background: 'transparent',
          border: '2px dashed #3a4150', color: '#a78bfa', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
        }}
      >+ Add component</button>
    </>
  );

  const codeRun = codeDevice ? otaRuns[codeDevice.id] : undefined;
  const codeTab = !codeDevice ? (
    <div style={{ padding: 40, border: '2px dashed #2c313c', borderRadius: 12, textAlign: 'center' }}>
      <div style={{ color: '#c6cad4', fontSize: 15, fontWeight: 800, marginBottom: 6 }}>No device to build for</div>
      <div style={{ color: '#7b8290', fontSize: 13, marginBottom: 16 }}>Assign an ESP32 device to this room to generate and deploy its firmware.</div>
      <button onClick={() => setTab('devices')} style={{ background: '#a78bfa', color: '#16181f', border: 'none', borderRadius: 11, padding: '10px 16px', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>Go to devices</button>
    </div>
  ) : (
    <div>
      {/* Device selector — pick which device's firmware/sketch to inspect */}
      {multiDevice && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
          {roomDevices.map(d => {
            const active = d.id === codeDevice.id;
            const run = otaRuns[d.id];
            return (
              <button
                key={d.id}
                onClick={() => setCodeDeviceId(d.id)}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 7,
                  background: active ? 'rgba(167,139,250,0.13)' : '#1b1e26',
                  border: `2px solid ${active ? '#a78bfa' : '#2c313c'}`,
                  color: active ? '#f4f1fd' : '#c6cad4', borderRadius: 10, padding: '8px 13px',
                  fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
                }}
              >
                <span style={{
                  width: 7, height: 7, borderRadius: '50%',
                  background: statusOf(d.id) === 'online' ? '#34d27b' : '#6f7787',
                }} />
                {d.name}
                {run && (
                  <span style={{ fontSize: 10.5, fontWeight: 800, color: run.status === 'error' ? '#ef7a6e' : (run.status === 'done' || run.status === 'built') ? '#6bd089' : '#fbbf24' }}>
                    {run.status === 'building' ? 'BUILDING' : run.status === 'deploying' ? 'UPDATING' : run.status === 'built' ? 'BUILT' : run.status === 'done' ? 'DONE' : 'FAILED'}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Firmware info */}
      <div style={{
        background: '#12141a', border: '2px solid #21242c', borderRadius: 12,
        padding: '14px 16px', marginBottom: 14,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 800, color: '#f4f5f8' }}>
              Firmware{multiDevice ? ` · ${codeDevice.name}` : ''}
            </div>
            <div style={{ fontSize: 12.5, color: '#8a919d', marginTop: 2 }}>
              Running: <span style={{ color: '#c6cad4', fontWeight: 700 }}>{fwVersion ?? '—'}</span>
              {otaPhase && (
                <span style={{ marginLeft: 10, color: otaPhase === 'failed' ? '#ef7a6e' : '#5ed0c5', fontWeight: 700 }}>
                  OTA: {otaPhase}{otaTargetVersion ? ` → ${otaTargetVersion}` : ''}
                </span>
              )}
            </div>
          </div>
          <button
            onClick={() => runOta()}
            disabled={otaBusy}
            style={{
              background: otaBusy ? '#2a2e38' : '#a78bfa',
              color: otaBusy ? '#6f7787' : '#16181f',
              border: 'none', borderRadius: 10, padding: '9px 16px',
              fontSize: 13, fontWeight: 800, cursor: otaBusy ? 'not-allowed' : 'pointer',
              fontFamily: 'inherit', whiteSpace: 'nowrap', flexShrink: 0,
            }}
          >
            {otaBusy
              ? (isUpdating ? 'Updating…' : 'Building…')
              : (multiDevice ? `Build & Update all (${roomDevices.length})` : 'Build & Update')}
          </button>
        </div>
        {codeRun?.log && codeRun.status === 'error' && (
          <pre style={{
            marginTop: 8, padding: '10px 12px', borderRadius: 8,
            background: '#0b0c10', border: '1px solid #2c313c',
            fontSize: 11, lineHeight: 1.5, color: '#9aa1ad',
            maxHeight: 220, overflowY: 'auto', whiteSpace: 'pre-wrap',
            wordBreak: 'break-all', fontFamily: "ui-monospace,'SF Mono',Menlo,monospace",
          }}>{codeRun.log}</pre>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <span style={{ fontSize: 12.5, color: '#6f7787' }}>Generated sketch (reference)</span>
        <div style={{ display: 'flex', gap: 8 }}>
          {showDebug && (
            <button
              onClick={() => setDebugLogs([])}
              style={{ background: '#1b1e26', border: '2px solid #2c313c', color: '#9aa1ad', borderRadius: 10, padding: '8px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}
            >Clear</button>
          )}
          <button
            onClick={() => setShowDebug(v => !v)}
            style={{ background: showDebug ? '#1c2e2b' : '#1b1e26', border: `2px solid ${showDebug ? '#5ed0c5' : '#2c313c'}`, color: showDebug ? '#5ed0c5' : '#9aa1ad', borderRadius: 10, padding: '8px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}
          >Debug</button>
          <button
            onClick={() => {
              navigator.clipboard.writeText(generatedCode).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }).catch(() => {});
            }}
            style={{ background: copied ? '#1c2e2b' : '#1b1e26', border: `2px solid ${copied ? '#5ed0c5' : '#2c313c'}`, color: copied ? '#5ed0c5' : '#c6cad4', borderRadius: 10, padding: '8px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}
          >{copied ? 'Copied ✓' : 'Copy'}</button>
        </div>
      </div>
      {showDebug && (
        <div style={{ background: '#0b0c10', border: '2px solid #1c2e2b', borderRadius: 12, padding: '12px 16px', marginBottom: 12, maxHeight: 200, overflowY: 'auto', fontFamily: "ui-monospace,'SF Mono',Menlo,monospace", fontSize: 11, lineHeight: 1.6 }}>
          {debugLogs.length === 0
            ? <span style={{ color: '#3a4150' }}>No log messages received yet. Call dev.publishLog(&quot;hello&quot;) on the device.</span>
            : debugLogs.map((m, i) => <div key={i} style={{ color: '#5ed0c5' }}>{m}</div>)
          }
        </div>
      )}
      <div style={{
        background: '#0b0c10', border: '2px solid #21242c', borderRadius: 12, padding: '18px 20px',
        overflowX: 'auto', maxHeight: '64vh', overflowY: 'auto',
        fontFamily: "ui-monospace, 'SF Mono', Menlo, monospace", fontSize: isWide ? 13 : 12, lineHeight: 1.55,
      }}>
        {generatedCode.split('\n').map((line, i) => (
          <div key={i} style={{ whiteSpace: 'pre', color: line.trimStart().startsWith('//') ? '#5f6675' : '#b9c0cc' }}>{line || ' '}</div>
        ))}
      </div>
    </div>
  );

  const unassignedDevices = allDevices.filter(d => !d.template_id);
  const devicesTab = (
    <div style={{ maxWidth: 820 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
        <div>
          <div style={{ fontSize: isWide ? 18 : 16, fontWeight: 800, color: '#fff' }}>Assigned devices</div>
          <div style={{ fontSize: 13, color: '#7b8290', marginTop: 3 }}>ESP32 devices attached to this room.</div>
        </div>
        <button
          onClick={onDeviceOpen}
          style={{ background: '#a78bfa', color: '#16181f', border: 'none', borderRadius: 11, padding: '10px 16px', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}
        >+ Add device</button>
      </div>

      {roomDevices.length === 0 ? (
        <div style={{ border: '2px dashed #2c313c', borderRadius: 14, padding: '34px 18px', textAlign: 'center' }}>
          <div style={{ color: '#c6cad4', fontSize: 15, fontWeight: 800, marginBottom: 6 }}>No ESP32 devices assigned</div>
          <div style={{ color: '#7b8290', fontSize: 13, marginBottom: 16 }}>Add a new device or assign an existing unassigned device to generate ESP32 code for this room.</div>
          <button onClick={onDeviceOpen} style={{ background: '#a78bfa', color: '#16181f', border: 'none', borderRadius: 11, padding: '10px 16px', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>Add device</button>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 10 }}>
          {roomDevices.map((d, index) => {
            const compCount = componentsForDevice(d.id).length;
            const online = statusOf(d.id) === 'online';
            return (
              <div key={d.id} style={deviceCardStyle}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: online ? '#34d27b' : '#6f7787' }} />
                    <span style={{ color: '#fff', fontSize: 15, fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.name}</span>
                  </div>
                  <div style={{ color: '#6f7787', fontSize: 11, fontFamily: 'monospace', marginTop: 4, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.id}</div>
                  <div style={{ color: '#8a919d', fontSize: 12, marginTop: 4 }}>
                    {compCount} component{compCount === 1 ? '' : 's'} in firmware
                  </div>
                </div>
                {multiDevice && index === 0 && (
                  <span title="Components without an explicit device build into this device" style={{ color: '#a78bfa', background: 'rgba(167,139,250,0.14)', borderRadius: 999, padding: '4px 9px', fontSize: 11, fontWeight: 800, flexShrink: 0 }}>DEFAULT TARGET</span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
      <div style={{
        background: '#0e0f13', width: '100%',
        ...(isWide ? { minHeight: '100dvh' } : { height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
      }}>
        {isWide && <NavBar />}

        {/* Room context bar */}
        <div style={{
          display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 14, flexShrink: 0,
          padding: isWide
            ? '15px 22px'
            : 'calc(13px + env(safe-area-inset-top, 0px)) 16px 12px',
          borderBottom: '2px solid #21242c',
        }}>
        {!isWide && (
          <button onClick={() => {
            if (hasPendingChanges && !confirm('You have unsaved changes. Leave without applying?')) return;
            router.push('/rooms');
          }} aria-label="Back to rooms" style={{ background: 'transparent', border: 'none', color: '#9aa1ad', fontSize: 18, cursor: 'pointer', padding: 0, flexShrink: 0 }}>←</button>
        )}
        {nameBlock}
        {onlinePill}
        <div style={{ flex: 1 }} />
        {!isWide && (
          <button
            onClick={() => setNavDrawerOpen(true)}
            aria-label="More pages"
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px 6px', color: '#9aa1ad', display: 'flex', alignItems: 'center', flexShrink: 0 }}
          >
            <HamburgerIcon />
          </button>
        )}
        {isWide && (
          <button onClick={() => {
            if (hasPendingChanges && !confirm('You have unsaved changes. Leave without applying?')) return;
            router.push('/rooms');
          }} style={{ background: 'transparent', border: 'none', color: '#9aa1ad', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>← Rooms</button>
        )}
      </div>

      {/* OTA status strip — one row per device build/deploy run */}
      {Object.entries(otaRuns).map(([devId, run]) => (
        <div key={devId} style={{
          display: 'flex', alignItems: 'center', gap: 9, flexShrink: 0,
          padding: isWide ? '7px 22px' : `6px 16px`,
          background: run.status === 'error' ? 'rgba(239,122,110,0.07)' : 'rgba(94,208,197,0.06)',
          borderBottom: `1px solid ${run.status === 'error' ? '#3a1e1e' : '#1c2e2b'}`,
        }}>
          {(run.status === 'building' || run.status === 'deploying') && (
            <span style={{ width: 12, height: 12, border: '2px solid #4a5268', borderTopColor: '#a78bfa', borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite', flexShrink: 0 }} />
          )}
          <span style={{
            fontSize: 12.5, fontWeight: 700,
            color: run.status === 'error' ? '#ef7a6e' : (run.status === 'done' || run.status === 'built') ? '#6bd089' : '#c6cad4',
          }}>
            {multiDevice ? `${deviceNameOf(devId)}: ` : ''}
            {run.status === 'building'  ? 'Building firmware…' :
             run.status === 'deploying' ? 'Device updating…' :
             run.status === 'built'     ? '✓ Build success — device offline, not deployed' :
             run.status === 'done'      ? '✓ Updated' :
             `Build failed: ${run.error ?? 'unknown error'}`}
          </span>
          {run.status === 'error' && (
            <button
              onClick={() => setRun(devId, null)}
              style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#8a919d', cursor: 'pointer', fontSize: 14, padding: '0 4px' }}
            >✕</button>
          )}
        </div>
      ))}

      {/* Tab bar */}
      <div style={{ flexShrink: 0 }}>{tabBar}</div>

      {/* Content */}
      {isWide ? (
        <div style={{ padding: 22 }}>{tab === 'layout' ? layoutTab : tab === 'devices' ? devicesTab : codeTab}</div>
      ) : (
        <div style={{
          flex: 1,
          overflowY: 'auto',
          padding: 'calc(16px + env(safe-area-inset-top, 0px)) 16px calc(16px + env(safe-area-inset-bottom, 0px))',
        }}>{tab === 'layout' ? layoutTab : tab === 'devices' ? devicesTab : codeTab}</div>
      )}

      {!isWide && <MobileTabBar />}

      <SideDrawer open={navDrawerOpen} onClose={() => setNavDrawerOpen(false)} />

      <Modal isOpen={isDeviceOpen} onClose={onDeviceClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Add device</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Stack spacing={5}>
              <FormControl>
                <FormLabel>Create new device</FormLabel>
                <Input placeholder={`e.g. ${data.template.name} ESP32`} value={newDeviceName} onChange={e => setNewDeviceName(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleCreateRoomDevice()} />
              </FormControl>
              <FormControl>
                <FormLabel>Assign existing device</FormLabel>
                <Select placeholder={unassignedDevices.length ? 'Choose unassigned device' : 'No unassigned devices'} value={existingDeviceId} onChange={e => setExistingDeviceId(e.target.value)} isDisabled={unassignedDevices.length === 0}>
                  {unassignedDevices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              </FormControl>
            </Stack>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="blue" mr={3} onClick={handleCreateRoomDevice} isDisabled={!newDeviceName.trim()}>Create new</Button>
            <Button mr={3} onClick={handleAssignExistingDevice} isDisabled={!existingDeviceId}>Assign existing</Button>
            <Button variant="ghost" onClick={onDeviceClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Apply Changes floating bar */}
      {hasPendingChanges && (
        <div style={{
          position: 'fixed',
          bottom: isWide ? 24 : `calc(72px + env(safe-area-inset-bottom, 0px))`,
          left: '50%', transform: 'translateX(-50%)',
          zIndex: 50, display: 'flex', alignItems: 'center', gap: 14,
          background: '#1b1e26', border: '2px solid #3a4150', borderRadius: 16,
          padding: '13px 20px', boxShadow: '0 8px 40px rgba(0,0,0,0.55)',
          whiteSpace: 'nowrap',
        }}>
          {device && (
            <span style={{ fontSize: 13, fontWeight: 700, color: '#c6cad4' }}>
              {pendingCount} unsaved {pendingCount === 1 ? 'change' : 'changes'}
            </span>
          )}
          <button
            onClick={applyChanges}
            disabled={isApplying || otaBusy}
            style={{
              background: isApplying ? '#3a4150' : '#a78bfa',
              color: isApplying ? '#8a919d' : '#16181f',
              border: 'none', borderRadius: 11,
              padding: '10px 18px', fontSize: 14, fontWeight: 800,
              cursor: isApplying ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
            }}
          >{isApplying ? 'Saving…' : device ? 'Apply & Build Firmware' : 'Save changes'}</button>
        </div>
      )}

      {/* Edit component modal — name, type, accent color */}
      {editingComponent && (() => {
        const labelStyle: React.CSSProperties = { fontSize: 12, fontWeight: 700, letterSpacing: '0.04em', color: '#9aa1ad', margin: '0 0 9px', display: 'block' };
        const fieldStyle: React.CSSProperties = {
          width: '100%', boxSizing: 'border-box', background: '#1b1e26', border: '2px solid #2c313c',
          borderRadius: 11, padding: '11px 13px', color: '#f4f5f8', fontSize: 14, fontWeight: 600,
          fontFamily: 'inherit', outline: 'none',
        };
        return (
          <>
            <div onClick={() => setEditingId(null)} style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(8,9,12,0.64)' }} />
            <div style={{
              position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61,
              width: 344, maxWidth: 'calc(100% - 32px)', maxHeight: '92dvh', overflowY: 'auto',
              background: '#15171d', border: '2px solid #2c313c', borderRadius: 18, padding: 20,
              boxShadow: '0 26px 70px rgba(0,0,0,0.6)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18 }}>
                <span style={{ width: 44, height: 44, borderRadius: 12, background: editDraft.color, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <TypeGlyph type={editDraft.type} stroke="#16181f" size={22} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 16, fontWeight: 800, color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{editDraft.label || 'Component'}</div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#6f7787' }}>{editDraft.type.toUpperCase()} · edit component</div>
                </div>
                <button onClick={() => setEditingId(null)} aria-label="Close" style={{ ...smallBtnStyle(34), borderRadius: 10, color: '#9aa1ad', fontSize: 14 }}>✕</button>
              </div>

              <label style={labelStyle}>NAME</label>
              <input
                value={editDraft.label}
                onChange={e => setEditDraft(d => ({ ...d, label: e.target.value }))}
                placeholder="e.g. Main Light"
                spellCheck={false}
                onKeyDown={e => { if (e.key === 'Enter') setEditingId(null); }}
                style={{ ...fieldStyle, marginBottom: 16 }}
              />

              <label style={labelStyle}>TYPE</label>
              <select
                value={editDraft.type}
                onChange={e => setEditDraft(d => ({ ...d, type: e.target.value as ComponentType }))}
                style={{ ...fieldStyle, marginBottom: 16, cursor: 'pointer' }}
              >
                <option value="toggle">Toggle (ON / OFF)</option>
                <option value="dimmer">Dimmer (brightness)</option>
                <option value="rgb">RGB Color</option>
                <option value="gauge">Gauge (numeric)</option>
                <option value="sensor">Sensor (read-only text)</option>
                <option value="ac">Air Conditioner</option>
                <option value="tv">Television</option>
              </select>

              {/* Device assignment — only relevant when the room has several devices */}
              {multiDevice && (
                <>
                  <label style={labelStyle}>DEVICE</label>
                  <select
                    value={editDraft.deviceId}
                    onChange={e => setEditDraft(d => ({ ...d, deviceId: e.target.value }))}
                    style={{ ...fieldStyle, marginBottom: 16, cursor: 'pointer' }}
                  >
                    <option value="">Default ({roomDevices[0]?.name ?? 'first device'})</option>
                    {roomDevices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </>
              )}

              {/* Sensor type — above pin so protocol can hide the pin row */}
              {(editDraft.type === 'sensor' || editDraft.type === 'gauge') && (
                <>
                  <label style={labelStyle}>SENSOR TYPE</label>
                  <select value={editDraft.sensorType}
                    onChange={e => setEditDraft(d => ({ ...d, sensorType: e.target.value as SensorKind }))}
                    style={{ ...fieldStyle, marginBottom: 16, cursor: 'pointer' }}>
                    <option value="analog">Analog</option>
                    <option value="dht11">DHT11</option>
                    <option value="dht22">DHT22</option>
                    <option value="ds18b20">DS18B20</option>
                    <option value="shtc3">SHTC3 (I²C temp + humidity)</option>
                  </select>
                </>
              )}

              {/* AC protocol selector */}
              {editDraft.type === 'ac' && (
                <>
                  <label style={labelStyle}>PROTOCOL</label>
                  <select value={editDraft.acProtocol}
                    onChange={e => setEditDraft(d => ({ ...d, acProtocol: e.target.value as AcProtocol }))}
                    style={{ ...fieldStyle, marginBottom: 16, cursor: 'pointer' }}>
                    <option value="ir">IR emitter (DIY / generic)</option>
                    <option value="aux_cloud">AUX Smart Cloud (WiFi)</option>
                  </select>
                </>
              )}

              {/* TV protocol selector */}
              {editDraft.type === 'tv' && (
                <>
                  <label style={labelStyle}>PROTOCOL</label>
                  <select value={editDraft.tvProtocol}
                    onChange={e => setEditDraft(d => ({ ...d, tvProtocol: e.target.value as TvProtocol }))}
                    style={{ ...fieldStyle, marginBottom: 16, cursor: 'pointer' }}>
                    <option value="ir">IR emitter (DIY / generic)</option>
                    <option value="lg_webos">LG WebOS (WiFi)</option>
                  </select>
                </>
              )}

              {/* Standard GPIO pin — hidden when using cloud/I²C protocols */}
              {!(
                ((editDraft.type === 'sensor' || editDraft.type === 'gauge') && editDraft.sensorType === 'shtc3') ||
                (editDraft.type === 'ac' && editDraft.acProtocol === 'aux_cloud') ||
                (editDraft.type === 'tv' && editDraft.tvProtocol === 'lg_webos')
              ) && (
                <>
                  <label style={labelStyle}>{editDraft.type === 'rgb' ? 'RED PIN' : 'GPIO PIN'}</label>
                  <input value={editDraft.pin}
                    onChange={e => setEditDraft(d => ({ ...d, pin: e.target.value.replace(/[^0-9]/g, '') }))}
                    placeholder="e.g. 8" style={{ ...fieldStyle, marginBottom: editDraft.type === 'rgb' ? 10 : 16 }} />
                </>
              )}

              {editDraft.type === 'rgb' && (
                <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
                  <div style={{ flex: 1 }}>
                    <label style={labelStyle}>GREEN PIN</label>
                    <input value={editDraft.pinG}
                      onChange={e => setEditDraft(d => ({ ...d, pinG: e.target.value.replace(/[^0-9]/g, '') }))}
                      placeholder="e.g. 9" style={{ ...fieldStyle }} />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label style={labelStyle}>BLUE PIN</label>
                    <input value={editDraft.pinB}
                      onChange={e => setEditDraft(d => ({ ...d, pinB: e.target.value.replace(/[^0-9]/g, '') }))}
                      placeholder="e.g. 10" style={{ ...fieldStyle }} />
                  </div>
                </div>
              )}

              {editDraft.type === 'toggle' && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, color: '#c6cad4', fontSize: 13, cursor: 'pointer' }}>
                  <input type="checkbox" checked={editDraft.activeLow}
                    onChange={e => setEditDraft(d => ({ ...d, activeLow: e.target.checked }))} />
                  Active-low (ON drives the pin LOW)
                </label>
              )}

              {/* SHTC3 I²C config */}
              {(editDraft.type === 'sensor' || editDraft.type === 'gauge') && editDraft.sensorType === 'shtc3' && (
                <>
                  <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
                    <div style={{ flex: 1 }}>
                      <label style={labelStyle}>SDA PIN</label>
                      <input value={editDraft.sdaPin}
                        onChange={e => setEditDraft(d => ({ ...d, sdaPin: e.target.value.replace(/[^0-9]/g, '') }))}
                        placeholder="e.g. 8" style={{ ...fieldStyle }} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={labelStyle}>SCL PIN</label>
                      <input value={editDraft.sclPin}
                        onChange={e => setEditDraft(d => ({ ...d, sclPin: e.target.value.replace(/[^0-9]/g, '') }))}
                        placeholder="e.g. 9" style={{ ...fieldStyle }} />
                    </div>
                  </div>
                  <label style={labelStyle}>OUTPUT</label>
                  <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
                    {(['temperature', 'humidity'] as Shtc3Output[]).map(o => (
                      <button key={o} onClick={() => setEditDraft(d => ({ ...d, shtc3Output: o }))}
                        style={{ flex: 1, padding: '9px 0', borderRadius: 10, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
                          border: editDraft.shtc3Output === o ? '2px solid #a78bfa' : '2px solid #2c313c',
                          background: editDraft.shtc3Output === o ? 'rgba(167,139,250,0.13)' : '#1b1e26',
                          color: editDraft.shtc3Output === o ? '#f4f1fd' : '#c6cad4' }}>
                        {o === 'temperature' ? 'Temperature' : 'Humidity'}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {/* AUX Cloud credentials */}
              {editDraft.type === 'ac' && editDraft.acProtocol === 'aux_cloud' && (
                <>
                  <label style={labelStyle}>AUX ACCOUNT EMAIL</label>
                  <input value={editDraft.auxEmail}
                    onChange={e => setEditDraft(d => ({ ...d, auxEmail: e.target.value }))}
                    placeholder="user@example.com" style={{ ...fieldStyle, marginBottom: 16 }} />
                  <label style={labelStyle}>AUX ACCOUNT PASSWORD</label>
                  <input type="password" value={editDraft.auxPassword}
                    onChange={e => setEditDraft(d => ({ ...d, auxPassword: e.target.value }))}
                    style={{ ...fieldStyle, marginBottom: 16 }} />
                  <label style={labelStyle}>REGION</label>
                  <select value={editDraft.auxRegion}
                    onChange={e => setEditDraft(d => ({ ...d, auxRegion: e.target.value as AuxRegion }))}
                    style={{ ...fieldStyle, marginBottom: 16, cursor: 'pointer' }}>
                    <option value="usa">USA / Americas</option>
                    <option value="eu">Europe</option>
                  </select>
                </>
              )}

              {/* LG WebOS credentials */}
              {editDraft.type === 'tv' && editDraft.tvProtocol === 'lg_webos' && (
                <>
                  <label style={labelStyle}>TV IP ADDRESS</label>
                  <input value={editDraft.lgTvIp}
                    onChange={e => setEditDraft(d => ({ ...d, lgTvIp: e.target.value }))}
                    placeholder="192.168.1.x" style={{ ...fieldStyle, marginBottom: 16 }} />
                  <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
                    <div style={{ flex: 1 }}>
                      <label style={labelStyle}>PORT</label>
                      <input value={editDraft.lgTvPort}
                        onChange={e => setEditDraft(d => ({ ...d, lgTvPort: e.target.value.replace(/[^0-9]/g, '') }))}
                        style={{ ...fieldStyle }} />
                    </div>
                    <div style={{ flex: 2 }}>
                      <label style={labelStyle}>MAC (for Wake-on-LAN)</label>
                      <input value={editDraft.lgTvMac}
                        onChange={e => setEditDraft(d => ({ ...d, lgTvMac: e.target.value }))}
                        placeholder="AA:BB:CC:DD:EE:FF" style={{ ...fieldStyle }} />
                    </div>
                  </div>
                  <label style={labelStyle}>CLIENT KEY</label>
                  <input value={editDraft.lgTvKey}
                    onChange={e => setEditDraft(d => ({ ...d, lgTvKey: e.target.value }))}
                    placeholder="Pairing key from LG TV" style={{ ...fieldStyle, marginBottom: 16 }} />
                </>
              )}

              {editDraft.type === 'gauge' && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, color: '#c6cad4', fontSize: 13, cursor: 'pointer' }}>
                  <input type="checkbox" checked={editDraft.trackHistory} onChange={e => setEditDraft(d => ({ ...d, trackHistory: e.target.checked }))} />
                  Track values over time (history chart in dashboard)
                </label>
              )}

              <label style={labelStyle}>ACCENT COLOR</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                {ACCENT_PALETTE.map(clr => {
                  const selected = editDraft.color === clr;
                  return (
                    <button
                      key={clr}
                      onClick={() => setEditDraft(d => ({ ...d, color: clr }))}
                      aria-label={clr}
                      style={{
                        width: 44, height: 44, borderRadius: '50%', background: 'transparent', cursor: 'pointer', padding: 0,
                        border: `2px solid ${selected ? '#fff' : 'transparent'}`,
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                      }}
                    >
                      <span style={{ width: 30, height: 30, borderRadius: '50%', background: clr, display: 'block' }} />
                    </button>
                  );
                })}
              </div>

            </div>
          </>
        );
      })()}

      {/* Add component modal */}
      <Modal isOpen={isCompOpen} onClose={onCompClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Add component</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <VStack spacing={4}>
              <FormControl>
                <FormLabel>Type</FormLabel>
                <Select value={form.component_type} onChange={e => setForm(f => ({ ...f, component_type: e.target.value as ComponentType }))}>
                  <option value="toggle">Toggle (ON / OFF)</option>
                  <option value="dimmer">Dimmer (brightness)</option>
                  <option value="rgb">RGB Color</option>
                  <option value="gauge">Gauge (numeric)</option>
                  <option value="sensor">Sensor (read-only text)</option>
                  <option value="ac">Air Conditioner</option>
                  <option value="tv">Television</option>
                </Select>
              </FormControl>
              <FormControl>
                <FormLabel>Label</FormLabel>
                <Input placeholder="e.g. Main Light" value={form.label}
                  onChange={e => setForm(f => ({ ...f, label: e.target.value }))} autoFocus />
              </FormControl>

              {/* Device assignment — only relevant when the room has several devices */}
              {multiDevice && (
                <FormControl>
                  <FormLabel>Device</FormLabel>
                  <Select value={form.deviceId} onChange={e => setForm(f => ({ ...f, deviceId: e.target.value }))}>
                    <option value="">Default ({roomDevices[0]?.name ?? 'first device'})</option>
                    {roomDevices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </Select>
                </FormControl>
              )}

              {/* ── Sensor/Gauge fields ── */}
              {(form.component_type === 'sensor' || form.component_type === 'gauge') && (
                <FormControl>
                  <FormLabel>Sensor type</FormLabel>
                  <Select value={form.sensorType}
                    onChange={e => setForm(f => ({ ...f, sensorType: e.target.value as SensorKind }))}>
                    <option value="analog">Analog (analogRead)</option>
                    <option value="dht11">DHT11 (temperature)</option>
                    <option value="dht22">DHT22 (temperature)</option>
                    <option value="ds18b20">DS18B20 (temperature)</option>
                    <option value="shtc3">SHTC3 (temp + humidity, I²C)</option>
                  </Select>
                </FormControl>
              )}
              {/* Standard single pin — hidden for SHTC3 / AC cloud / TV WebOS */}
              {!(
                ((form.component_type === 'sensor' || form.component_type === 'gauge') && form.sensorType === 'shtc3') ||
                (form.component_type === 'ac' && form.acProtocol === 'aux_cloud') ||
                (form.component_type === 'tv' && form.tvProtocol === 'lg_webos')
              ) && (
                <FormControl>
                  <FormLabel>{form.component_type === 'rgb' ? 'Red pin' : 'GPIO pin'}</FormLabel>
                  <NumberInput min={0} max={48} value={form.pin}
                    onChange={v => setForm(f => ({ ...f, pin: v }))}>
                    <NumberInputField placeholder="e.g. 8" />
                  </NumberInput>
                </FormControl>
              )}
              {form.component_type === 'rgb' && (
                <HStack align="end">
                  <FormControl><FormLabel>Green pin</FormLabel>
                    <NumberInput min={0} max={48} value={form.pinG} onChange={v => setForm(f => ({ ...f, pinG: v }))}><NumberInputField placeholder="e.g. 9" /></NumberInput>
                  </FormControl>
                  <FormControl><FormLabel>Blue pin</FormLabel>
                    <NumberInput min={0} max={48} value={form.pinB} onChange={v => setForm(f => ({ ...f, pinB: v }))}><NumberInputField placeholder="e.g. 10" /></NumberInput>
                  </FormControl>
                </HStack>
              )}
              {form.component_type === 'toggle' && (
                <FormControl>
                  <Checkbox isChecked={form.activeLow}
                    onChange={e => setForm(f => ({ ...f, activeLow: e.target.checked }))}>
                    Active-low (ON drives the pin LOW — e.g. C3 onboard LED)
                  </Checkbox>
                </FormControl>
              )}
              {/* SHTC3 I²C pins + output selector */}
              {(form.component_type === 'sensor' || form.component_type === 'gauge') && form.sensorType === 'shtc3' && (
                <>
                  <HStack align="end">
                    <FormControl><FormLabel>SDA pin</FormLabel>
                      <NumberInput min={0} max={48} value={form.sdaPin} onChange={v => setForm(f => ({ ...f, sdaPin: v }))}><NumberInputField placeholder="e.g. 8" /></NumberInput>
                    </FormControl>
                    <FormControl><FormLabel>SCL pin</FormLabel>
                      <NumberInput min={0} max={48} value={form.sclPin} onChange={v => setForm(f => ({ ...f, sclPin: v }))}><NumberInputField placeholder="e.g. 9" /></NumberInput>
                    </FormControl>
                  </HStack>
                  <FormControl>
                    <FormLabel>Output</FormLabel>
                    <RadioGroup value={form.shtc3Output} onChange={v => setForm(f => ({ ...f, shtc3Output: v as Shtc3Output }))}>
                      <HStack spacing={6}><Radio value="temperature">Temperature (°C)</Radio><Radio value="humidity">Humidity (%)</Radio></HStack>
                    </RadioGroup>
                  </FormControl>
                </>
              )}

              {/* ── AC fields ── */}
              {form.component_type === 'ac' && (
                <FormControl>
                  <FormLabel>Protocol</FormLabel>
                  <Select value={form.acProtocol} onChange={e => setForm(f => ({ ...f, acProtocol: e.target.value as AcProtocol }))}>
                    <option value="ir">IR emitter (DIY / generic)</option>
                    <option value="aux_cloud">AUX Smart Cloud (WiFi)</option>
                  </Select>
                </FormControl>
              )}
              {form.component_type === 'ac' && form.acProtocol === 'aux_cloud' && (
                <>
                  <FormControl isRequired><FormLabel>AUX account email</FormLabel>
                    <Input value={form.auxEmail} onChange={e => setForm(f => ({ ...f, auxEmail: e.target.value }))} placeholder="user@example.com" />
                  </FormControl>
                  <FormControl isRequired><FormLabel>AUX account password</FormLabel>
                    <Input type="password" value={form.auxPassword} onChange={e => setForm(f => ({ ...f, auxPassword: e.target.value }))} />
                  </FormControl>
                  <FormControl>
                    <FormLabel>Region</FormLabel>
                    <Select value={form.auxRegion} onChange={e => setForm(f => ({ ...f, auxRegion: e.target.value as AuxRegion }))}>
                      <option value="usa">USA / Americas</option>
                      <option value="eu">Europe</option>
                    </Select>
                  </FormControl>
                </>
              )}

              {/* ── TV fields ── */}
              {form.component_type === 'tv' && (
                <FormControl>
                  <FormLabel>Protocol</FormLabel>
                  <Select value={form.tvProtocol} onChange={e => setForm(f => ({ ...f, tvProtocol: e.target.value as TvProtocol }))}>
                    <option value="ir">IR emitter (DIY / generic)</option>
                    <option value="lg_webos">LG WebOS (WiFi)</option>
                  </Select>
                </FormControl>
              )}
              {form.component_type === 'tv' && form.tvProtocol === 'lg_webos' && (
                <>
                  <FormControl isRequired><FormLabel>TV IP address</FormLabel>
                    <Input value={form.lgTvIp} onChange={e => setForm(f => ({ ...f, lgTvIp: e.target.value }))} placeholder="192.168.1.x" />
                  </FormControl>
                  <HStack align="end">
                    <FormControl><FormLabel>Port</FormLabel>
                      <NumberInput min={1} max={65535} value={form.lgTvPort} onChange={v => setForm(f => ({ ...f, lgTvPort: v }))}><NumberInputField /></NumberInput>
                    </FormControl>
                    <FormControl><FormLabel>TV MAC (for Wake-on-LAN)</FormLabel>
                      <Input value={form.lgTvMac} onChange={e => setForm(f => ({ ...f, lgTvMac: e.target.value }))} placeholder="AA:BB:CC:DD:EE:FF" />
                    </FormControl>
                  </HStack>
                  <FormControl isRequired><FormLabel>Client key</FormLabel>
                    <Input value={form.lgTvKey} onChange={e => setForm(f => ({ ...f, lgTvKey: e.target.value }))} placeholder="Pairing key from LG TV" />
                  </FormControl>
                </>
              )}

              {/* ── Gauge display config ── */}
              {form.component_type === 'gauge' && (
                <>
                  <FormControl>
                    <FormLabel>Display type</FormLabel>
                    <RadioGroup value={form.gaugePreset} onChange={v => setForm(f => ({ ...f, gaugePreset: v as GaugePreset }))}>
                      <Stack spacing={2}>
                        <Radio value="percentage">Percentage (0 – 100%)</Radio>
                        <Radio value="temperature">Temperature</Radio>
                        <Radio value="range">Custom range</Radio>
                      </Stack>
                    </RadioGroup>
                  </FormControl>
                  {form.gaugePreset === 'temperature' && (
                    <FormControl>
                      <FormLabel>Scale</FormLabel>
                      <RadioGroup value={form.tempScale} onChange={v => setForm(f => ({ ...f, tempScale: v as 'C' | 'F' }))}>
                        <HStack spacing={6}><Radio value="C">Celsius (°C)</Radio><Radio value="F">Fahrenheit (°F)</Radio></HStack>
                      </RadioGroup>
                    </FormControl>
                  )}
                  {form.gaugePreset === 'range' && (
                    <HStack align="end">
                      <FormControl><FormLabel>Min</FormLabel>
                        <NumberInput value={form.rangeMin} onChange={v => setForm(f => ({ ...f, rangeMin: v }))}><NumberInputField /></NumberInput>
                      </FormControl>
                      <FormControl><FormLabel>Max</FormLabel>
                        <NumberInput value={form.rangeMax} onChange={v => setForm(f => ({ ...f, rangeMax: v }))}><NumberInputField /></NumberInput>
                      </FormControl>
                      <FormControl><FormLabel>Unit</FormLabel>
                        <Input placeholder="ppm, V…" value={form.rangeUnit} onChange={e => setForm(f => ({ ...f, rangeUnit: e.target.value }))} />
                      </FormControl>
                    </HStack>
                  )}
                </>
              )}

              {form.component_type === 'gauge' && (
                <FormControl>
                  <Checkbox isChecked={form.trackHistory} onChange={e => setForm(f => ({ ...f, trackHistory: e.target.checked }))}>
                    Track values over time (show history chart in dashboard)
                  </Checkbox>
                </FormControl>
              )}

              {!['ac', 'tv'].includes(form.component_type) && (
                <FormControl>
                  <FormLabel>Color</FormLabel>
                  <HStack spacing={3} flexWrap="wrap">
                    {ACCENT_PALETTE.map(c => (
                      <Box key={c} w={7} h={7} bg={c} borderRadius="full" cursor="pointer"
                        border="2px solid" borderColor={form.color === c ? 'white' : 'transparent'}
                        onClick={() => setForm(f => ({ ...f, color: c }))} />
                    ))}
                  </HStack>
                </FormControl>
              )}
            </VStack>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="purple" mr={3} onClick={handleAddComponent} isDisabled={!form.label.trim()}>Add</Button>
            <Button variant="ghost" onClick={onCompClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>


    </div>
  );
}

export default function RoomPage() {
  return (
    <Suspense fallback={<div style={{ background: '#0e0f13', minHeight: '100dvh', padding: 22, color: '#6f7787' }}>Loading…</div>}>
      <RoomPageContent />
    </Suspense>
  );
}
