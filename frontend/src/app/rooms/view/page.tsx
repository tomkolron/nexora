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
  ComponentType, ManagedDevice, TemplateComponent, TemplateWithComponents,
  User, buildFirmware, createComponent, createDevice, deleteComponent,
  getDeviceDashboard, getTemplate, listDevices, triggerOta, updateComponent, updateTemplate,
  uploadFirmware, useGetUser,
} from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';
import { AC_CMD_SUFFIX, acCommandPayload, acStateEntries, readAcState } from '@/lib/ac';
import { FORCE_CONNECTED, PING_INTERVAL_MS, PONG_TIMEOUT_MS, STATUS_TICK_MS } from '@/lib/deviceConstants';

function slugify(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'component';
}

type GaugePreset = 'percentage' | 'temperature' | 'range';

// Accent palette from the edit-layout handoff.
const ACCENT_PALETTE = ['#a78bfa', '#7aa2f7', '#5ed0c5', '#6bd089', '#e3b341', '#ef7a6e', '#e08bb8'];
const CONTROLLABLE: ComponentType[] = ['toggle', 'ac', 'tv'];

function rgba16(hex: string): string {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return 'rgba(167,139,250,0.16)';
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.16)`;
}

type SensorKind = 'analog' | 'dht11' | 'dht22' | 'ds18b20';

const defaultForm = {
  component_type: 'toggle' as ComponentType,
  label: '',
  pin: '' as string,            // GPIO pin the firmware drives/reads
  activeLow: false,             // toggle: ON drives the pin LOW (e.g. C3 onboard LED)
  sensorType: 'analog' as SensorKind,
  gaugePreset: 'percentage' as GaugePreset,
  tempScale: 'C' as 'C' | 'F',
  rangeMin: '0', rangeMax: '100', rangeUnit: '',
  color: '#a78bfa',
};

// Build the component's config JSON. Beyond display (color/preset), this now
// carries the hardware mapping the firmware build consumes: pin, activeLow,
// sensorType.
function buildConfig(form: typeof defaultForm) {
  const base: Record<string, unknown> = { color: form.color };
  if (form.pin !== '') base.pin = Number(form.pin);
  if (form.component_type === 'toggle') base.activeLow = form.activeLow;
  if (form.component_type === 'sensor' || form.component_type === 'gauge') base.sensorType = form.sensorType;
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
  const acComps  = components.filter(c => c.component_type === 'ac');
  const tvComps  = components.filter(c => c.component_type === 'tv');
  const readOnly = components.filter(c => c.component_type === 'gauge' || c.component_type === 'sensor');

  const callbackBody = [
    `  if (String(topic) == TOPIC_PING) { client.publish(TOPIC_PONG, "1", false); return; }`,
    ...toggles.map(c => {
      const v = c.topic_suffix.toUpperCase();
      return `  if (String(topic) == TOPIC_${v}_CMD) {\n    if (msg == "ON") { /* TODO: turn on */ }\n    else             { /* TODO: turn off */ }\n    client.publish(TOPIC_${v}, msg.c_str());\n  }`;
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
    ...(!toggles.length && !acComps.length && !tvComps.length ? ['  // No command topics in this room'] : []),
  ].join('\n');

  const subscribeLines = [
    ...toggles.map(c => `    client.subscribe(TOPIC_${c.topic_suffix.toUpperCase()}_CMD);`),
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

  return `// Room: ${roomName}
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
function PhoneRow({ c, color, tileOn, onGear, onRemove, onPersist }: {
  c: TemplateComponent; color: string; tileOn: boolean;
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
        <span><TypeBadge type={c.component_type} color={color} /></span>
      </div>
      <button onClick={onGear} onPointerDown={stop} aria-label="Edit component" style={smallBtnStyle(32)}><GearIcon /></button>
      <button onClick={onRemove} onPointerDown={stop} aria-label="Remove" style={{ ...smallBtnStyle(32), color: '#8a919d', fontSize: 14 }}>✕</button>
    </Reorder.Item>
  );
}

function RoomPageContent() {
  const searchParams = useSearchParams();
  const id = searchParams.get('id') ?? '';
  const router = useRouter();
  const { user } = useGetUser();
  const { connected, messages, timestamps, publish } = useMqtt(user?.id, user?.mqtt_secret);
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), STATUS_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const tabParam = searchParams.get('tab');
  const tab: 'layout' | 'code' = tabParam === 'code' ? 'code' : 'layout';
  const setTab = (t: 'layout' | 'code') =>
    router.push(`/rooms/view?id=${id}&tab=${t === 'layout' ? 'edit' : 'code'}`, { scroll: false });

  const [data, setData] = useState<TemplateWithComponents | null>(null);
  const [device, setDevice] = useState<ManagedDevice | null>(null);
  const [optimisticStates, setOptimisticStates] = useState<Record<string, string>>({});
  const [colorOverrides, setColorOverrides] = useState<Record<string, string>>({});
  const [form, setForm] = useState(defaultForm);
  const [roomName, setRoomName] = useState('');
  const [editingName, setEditingName] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    label: string; type: ComponentType; color: string;
    pin: string; activeLow: boolean; sensorType: SensorKind;
  }>({ label: '', type: 'toggle', color: '#a78bfa', pin: '', activeLow: false, sensorType: 'analog' });

  // Order = the persisted artifact (mapped onto grid_y so the dashboard renders it).
  const [order, setOrder] = useState<string[]>([]);
  const orderRef = useRef<string[]>([]);
  useEffect(() => { orderRef.current = order; }, [order]);
  const dragIdRef = useRef<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const dragChanged = useRef(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const [isWide, setIsWide] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 560 : true));
  useEffect(() => {
    const update = () => setIsWide(window.innerWidth >= 560);
    const obs = new ResizeObserver(update);
    const el = containerRef.current;
    if (el) obs.observe(el);
    update();
    return () => obs.disconnect();
  }, []);

  const { isOpen: isCompOpen, onOpen: onCompOpen, onClose: onCompClose } = useDisclosure();
  const { isOpen: isOtaOpen, onOpen: onOtaOpen, onClose: onOtaClose } = useDisclosure();
  const [otaForm, setOtaForm] = useState({ wifiSsid: '', wifiPass: '', version: '' });
  const [otaBusy, setOtaBusy] = useState<'' | 'building' | 'deploying'>('');
  const [otaError, setOtaError] = useState('');

  const uploadInputRef = useRef<HTMLInputElement>(null);

  const handleUploadDeploy = async (file: File) => {
    if (!device) return;
    setOtaError('');
    try {
      setOtaBusy('building');
      const build = await uploadFirmware(device.id, file);
      setOtaBusy('deploying');
      await triggerOta(device.id, build.build_id);
      setOtaBusy('');
    } catch (e) {
      setOtaBusy('');
      const err = e as { response?: { data?: { error?: string } }; message?: string };
      setOtaError(err.response?.data?.error || err.message || 'Upload / deploy failed');
    }
  };

  const handleBuildDeploy = async () => {
    if (!device) return;
    setOtaError('');
    try {
      setOtaBusy('building');
      const build = await buildFirmware(device.id, {
        wifi_ssid: otaForm.wifiSsid,
        wifi_pass: otaForm.wifiPass,
        version: otaForm.version || undefined,
      });
      setOtaBusy('deploying');
      await triggerOta(device.id, build.build_id);
      setOtaBusy('');
      onOtaClose();
    } catch (e) {
      setOtaBusy('');
      const err = e as { response?: { data?: { error?: string } }; message?: string };
      setOtaError(err.response?.data?.error || err.message || 'Build / deploy failed');
    }
  };

  useEffect(() => {
    if (!id) { router.replace('/rooms'); return; }
    getTemplate(id).then(async d => {
      setData(d);
      setRoomName(d.template.name);
      const allDevices = await listDevices();
      const existing = allDevices.find(dev => dev.template_id === id);
      const dev = existing ?? await createDevice(d.template.name, id);
      setDevice(dev);
      const dashboard = await getDeviceDashboard(dev.id);
      const seeded: Record<string, string> = { ...dashboard.states };
      for (const comp of d.components) {
        if (comp.cmd_suffix) {
          const cmdVal = dashboard.states[comp.cmd_suffix];
          if (cmdVal !== undefined && seeded[comp.topic_suffix] === undefined) {
            seeded[comp.topic_suffix] = cmdVal;
          }
        }
      }
      setOptimisticStates(seeded);
    });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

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
    const c = data?.components.find(x => x.id === editingId);
    if (c) {
      let cfg: Record<string, unknown> = {};
      try { cfg = JSON.parse(c.config) ?? {}; } catch { /* ignore */ }
      setEditDraft({
        label: c.label, type: c.component_type, color: parseComponentColor(c.config),
        pin: cfg.pin !== undefined ? String(cfg.pin) : '',
        activeLow: Boolean(cfg.activeLow),
        sensorType: (typeof cfg.sensorType === 'string' ? cfg.sensorType : 'analog') as SensorKind,
      });
    }
  }, [editingId]); // eslint-disable-line react-hooks/exhaustive-deps

  const reload = () => getTemplate(id).then(setData);

  const getState = (topicSuffix: string) => {
    if (!device) return undefined;
    return messages[`home/${user?.id}/devices/${device.id}/${topicSuffix}`]
      ?? optimisticStates[topicSuffix];
  };

  const handleCommand = (cmdSuffix: string, value: string) => {
    if (!user || !device) return;
    publish(`home/${user.id}/devices/${device.id}/${cmdSuffix}`, value);
    // AC sends its whole state as one JSON ac_cmd — expand it into the individual
    // state topics so the UI reflects every field immediately.
    if (cmdSuffix.endsWith(`/${AC_CMD_SUFFIX}`)) {
      const topicPrefix = cmdSuffix.slice(0, -(AC_CMD_SUFFIX.length + 1));
      setOptimisticStates(prev => ({ ...prev, ...acStateEntries(topicPrefix, value) }));
      return;
    }
    const stateSuffix = cmdSuffix.endsWith('_cmd') ? cmdSuffix.slice(0, -4) : 'state';
    setOptimisticStates(prev => ({ ...prev, [stateSuffix]: value }));
  };

  const deviceStatus: 'online' | 'offline' = (() => {
    if (FORCE_CONNECTED) return 'online';
    if (!device || !user) return 'offline';
    const pongTs = timestamps[`home/${user.id}/devices/${device.id}/pong`];
    if (!pongTs) return 'offline';
    return (Date.now() - pongTs < PONG_TIMEOUT_MS) ? 'online' : 'offline';
  })();
  const deviceOnline = deviceStatus === 'online';
  const controlEnabled = FORCE_CONNECTED || (connected && deviceOnline);

  useEffect(() => {
    if (!device || !user || !connected) return;
    publish(`home/${user.id}/devices/${device.id}/ping`, '1');
  }, [device?.id, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!device || !user) return;
    const timer = setInterval(() => {
      if (connected) publish(`home/${user.id}/devices/${device.id}/ping`, '1');
    }, PING_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [device?.id, user?.id, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveName = async () => { await updateTemplate(id, roomName); setEditingName(false); await reload(); };

  const handleAddComponent = async () => {
    if (!data) return;
    const slug = slugify(form.label);
    await createComponent(id, {
      component_type: form.component_type,
      label: form.label,
      topic_suffix: slug,
      cmd_suffix: form.component_type === 'toggle' ? `${slug}_cmd` : undefined,
      config: buildConfig(form),
      grid_x: 0,
      grid_y: data.components.length, // appended at the end of the order
      grid_w: 2, grid_h: 2,
    });
    await reload();
    setForm(defaultForm);
    onCompClose();
  };

  const handleDeleteComponent = async (cid: string) => {
    if (editingId === cid) setEditingId(null);
    await deleteComponent(cid);
    await reload();
  };

  const colorOf = (c: TemplateComponent) => colorOverrides[c.id] ?? parseComponentColor(c.config);

  // Save name / type / accent color from the edit-component modal.
  const saveComponentEdit = async (c: TemplateComponent) => {
    const label = editDraft.label.trim();
    if (!label) return;
    let currentCfg: Record<string, unknown> = {};
    try { currentCfg = JSON.parse(c.config) ?? {}; } catch { /* ignore */ }
    // topic_suffix and cmd_suffix are the device contract (the firmware
    // publishes/subscribes on these), so a rename/recolor leaves them untouched.
    // Only an actual type change reworks cmd_suffix.
    const typeChanged = editDraft.type !== c.component_type;
    const cmd_suffix = typeChanged
      ? (editDraft.type === 'toggle' ? `${c.topic_suffix}_cmd` : undefined)
      : (c.cmd_suffix ?? undefined);
    const cfg: Record<string, unknown> = { ...currentCfg, color: editDraft.color };
    if (editDraft.pin !== '') cfg.pin = Number(editDraft.pin); else delete cfg.pin;
    if (editDraft.type === 'toggle') cfg.activeLow = editDraft.activeLow; else delete cfg.activeLow;
    if (editDraft.type === 'sensor' || editDraft.type === 'gauge') cfg.sensorType = editDraft.sensorType;
    else delete cfg.sensorType;
    await updateComponent(c.id, {
      component_type: editDraft.type,
      label,
      topic_suffix: c.topic_suffix,
      cmd_suffix,
      config: JSON.stringify(cfg),
      grid_x: c.grid_x, grid_y: c.grid_y, grid_w: c.grid_w, grid_h: c.grid_h,
    });
    setColorOverrides(prev => ({ ...prev, [c.id]: editDraft.color }));
    setEditingId(null);
    await reload();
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
      ? getState(`${c.topic_suffix}/power`) === 'ON'
      : getState(c.topic_suffix) === 'ON';

  const toggleComponent = (c: TemplateComponent) => {
    if (!controlEnabled) return;
    const on = isOnOf(c);
    if (c.component_type === 'toggle') { handleCommand(c.cmd_suffix ?? 'cmd', on ? 'OFF' : 'ON'); return; }
    if (c.component_type === 'tv') { handleCommand(`${c.topic_suffix}/power_cmd`, on ? 'OFF' : 'ON'); return; }
    if (c.component_type === 'ac') {
      // Whole AC state in one ac_cmd → a single IR frame (one beep).
      const state = readAcState(s => getState(`${c.topic_suffix}/${s}`));
      state.power = on ? 'OFF' : 'ON';
      handleCommand(`${c.topic_suffix}/${AC_CMD_SUFFIX}`, acCommandPayload(state));
    }
  };

  if (!data) {
    return <div style={{ background: '#0e0f13', minHeight: '100dvh', padding: 22, color: '#6f7787' }}>Loading…</div>;
  }

  const byId = new Map(data.components.map(c => [c.id, c] as const));
  const orderedComponents = order.map(cid => byId.get(cid)).filter((c): c is TemplateComponent => Boolean(c));
  const editingComponent = editingId ? byId.get(editingId) ?? null : null;
  const generatedCode = user && device ? generateCode(user, device, orderedComponents, data.template.name) : '';

  // Live OTA state, straight from the device's MQTT topics (already subscribed).
  const fwVersion = user && device ? messages[`home/${user.id}/devices/${device.id}/fw`] : undefined;
  const otaStatusRaw = user && device ? messages[`home/${user.id}/devices/${device.id}/ota/status`] : undefined;
  let otaPhase = '';
  let otaTargetVersion = '';
  if (otaStatusRaw) {
    try {
      const o = JSON.parse(otaStatusRaw) as { phase?: string; version?: string };
      otaPhase = o.phase ?? '';
      otaTargetVersion = o.version ?? '';
    } catch { /* ignore malformed */ }
  }
  const otaInProgress = otaBusy !== '' || otaPhase === 'downloading' || otaPhase === 'applied';

  // ── Chrome pieces ─────────────────────────────────────────────────────────
  const onlinePill = (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999,
      fontSize: 11, fontWeight: 800, letterSpacing: '0.06em',
      background: deviceOnline ? 'rgba(167,139,250,0.16)' : '#1b1e26',
      color: deviceOnline ? '#c4b5fd' : '#8a919d',
    }}>
      <span style={{ width: 7, height: 7, borderRadius: '50%', background: deviceOnline ? '#a78bfa' : '#6f7787' }} />
      {isWide ? (deviceOnline ? 'DEVICE ONLINE' : 'DEVICE OFFLINE') : (deviceOnline ? 'ONLINE' : 'OFFLINE')}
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
      {([['layout', 'Edit layout'], ['code', 'ESP32 code']] as const).map(([key, label]) => {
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

  // ── Desktop grid card ───────────────────────────────────────────────────────
  const gridCard = (c: TemplateComponent) => {
    const color = colorOf(c);
    const controllable = CONTROLLABLE.includes(c.component_type);
    const on = controllable && isOnOf(c);
    const tileOn = controllable ? on : true;
    const isDragging = dragId === c.id;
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
            <span><TypeBadge type={c.component_type} color={color} /></span>
          </div>
          {controllable ? (
            <button
              onClick={() => toggleComponent(c)}
              aria-label="Toggle"
              style={{ background: 'none', border: 'none', padding: 0, cursor: controlEnabled ? 'pointer' : 'default', marginLeft: 4, opacity: controlEnabled ? 1 : 0.5 }}
            >
              <TogglePill on={on} color={color} />
            </button>
          ) : (
            <span style={{ fontSize: 14, fontWeight: 800, color, marginLeft: 4 }}>{getState(c.topic_suffix) ?? '—'}</span>
          )}
        </div>
      </div>
    );
  };

  const layoutTab = isWide ? (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
        <div>
          <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.16em', color: '#7b8290', textTransform: 'uppercase', marginBottom: 6 }}>
            COMPONENTS · {data.components.length}
          </div>
          <div style={{ fontSize: 14, color: '#8a919d' }}>Drag a card to reorder. Order flows left → right, then to the next row.</div>
        </div>
        {addButton(false)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(258px, 1fr))', gap: 12, alignItems: 'start' }}>
        {orderedComponents.map(gridCard)}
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
        values={order}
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
              onGear={() => setEditingId(c.id)}
              onRemove={() => handleDeleteComponent(c.id)}
              onPersist={() => persistOrder(orderRef.current)}
            />
          );
        })}
      </Reorder.Group>
      <button
        onClick={onCompOpen}
        style={{
          width: '100%', marginTop: 9, padding: '13px 0', borderRadius: 14, background: 'transparent',
          border: '2px dashed #3a4150', color: '#a78bfa', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
        }}
      >+ Add component</button>
    </>
  );

  const codeTab = !device ? (
    <div style={{ padding: 40, border: '2px dashed #2c313c', borderRadius: 12, textAlign: 'center', color: '#6f7787' }}>Setting up room…</div>
  ) : (
    <div>
      {/* Build & Deploy (OTA) */}
      <div style={{
        background: '#12141a', border: '2px solid #21242c', borderRadius: 12,
        padding: '14px 16px', marginBottom: 14, display: 'flex', alignItems: 'center',
        gap: 14, flexWrap: 'wrap',
      }}>
        <div style={{ flex: 1, minWidth: 180 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: '#f4f5f8' }}>Firmware</div>
          <div style={{ fontSize: 12.5, color: '#8a919d', marginTop: 2 }}>
            Running: <span style={{ color: '#c6cad4', fontWeight: 700 }}>{fwVersion ?? '—'}</span>
            {otaPhase && (
              <span style={{ marginLeft: 10, color: otaPhase === 'failed' ? '#ef7a6e' : '#5ed0c5', fontWeight: 700 }}>
                OTA: {otaPhase}{otaTargetVersion ? ` → ${otaTargetVersion}` : ''}
              </span>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            ref={uploadInputRef} type="file" accept=".bin" style={{ display: 'none' }}
            onChange={e => { const f = e.target.files?.[0]; if (f) handleUploadDeploy(f); e.target.value = ''; }}
          />
          <button
            onClick={() => { setOtaError(''); uploadInputRef.current?.click(); }}
            disabled={otaInProgress}
            title="Upload a prebuilt .bin (e.g. from `pio run`) and deploy — no server compiler needed"
            style={{
              background: '#1b1e26', border: '2px solid #2c313c', color: '#c6cad4',
              borderRadius: 10, padding: '9px 14px', fontSize: 13, fontWeight: 700,
              cursor: otaInProgress ? 'default' : 'pointer', fontFamily: 'inherit', opacity: otaInProgress ? 0.6 : 1,
            }}
          >Upload .bin</button>
          <button
            onClick={() => { setOtaError(''); onOtaOpen(); }}
            disabled={otaInProgress}
            style={{
              background: otaInProgress ? '#2a2150' : '#7c5cff', border: 'none', color: '#fff',
              borderRadius: 10, padding: '9px 16px', fontSize: 13.5, fontWeight: 800,
              cursor: otaInProgress ? 'default' : 'pointer', fontFamily: 'inherit', opacity: otaInProgress ? 0.7 : 1,
            }}
          >{otaInProgress ? 'Updating…' : 'Build & Deploy (OTA)'}</button>
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <span style={{ fontSize: 12.5, color: '#6f7787' }}>Generated sketch (reference)</span>
        <button
          onClick={() => navigator.clipboard.writeText(generatedCode)}
          style={{ background: '#1b1e26', border: '2px solid #2c313c', color: '#c6cad4', borderRadius: 10, padding: '8px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}
        >Copy</button>
      </div>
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

  return (
    <div ref={containerRef} style={{
      background: '#0e0f13', width: '100%',
      ...(isWide ? { minHeight: '100dvh' } : { height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
    }}>
      {isWide && <NavBar />}

      {/* Room context bar */}
      <div style={{
        display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 14, flexShrink: 0,
        padding: isWide ? '15px 22px' : '13px 16px', borderBottom: '2px solid #21242c',
      }}>
        {!isWide && (
          <button onClick={() => router.push('/rooms')} aria-label="Back to rooms" style={{ background: 'transparent', border: 'none', color: '#9aa1ad', fontSize: 18, cursor: 'pointer', padding: 0, flexShrink: 0 }}>←</button>
        )}
        {nameBlock}
        {onlinePill}
        <div style={{ flex: 1 }} />
        {isWide && (
          <button onClick={() => router.push('/rooms')} style={{ background: 'transparent', border: 'none', color: '#9aa1ad', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>← Rooms</button>
        )}
      </div>

      {/* Tab bar */}
      <div style={{ flexShrink: 0 }}>{tabBar}</div>

      {/* Content */}
      {isWide ? (
        <div style={{ padding: 22 }}>{tab === 'layout' ? layoutTab : codeTab}</div>
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>{tab === 'layout' ? layoutTab : codeTab}</div>
      )}

      {!isWide && <MobileTabBar />}

      {/* Edit component modal — name, type, accent color */}
      {editingComponent && (() => {
        const labelStyle: React.CSSProperties = { fontSize: 12, fontWeight: 700, letterSpacing: '0.04em', color: '#9aa1ad', margin: '0 0 9px', display: 'block' };
        const fieldStyle: React.CSSProperties = {
          width: '100%', boxSizing: 'border-box', background: '#1b1e26', border: '2px solid #2c313c',
          borderRadius: 11, padding: '11px 13px', color: '#f4f5f8', fontSize: 14, fontWeight: 600,
          fontFamily: 'inherit', outline: 'none',
        };
        const canSave = editDraft.label.trim().length > 0;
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
                onKeyDown={e => { if (e.key === 'Enter' && canSave) saveComponentEdit(editingComponent); }}
                style={{ ...fieldStyle, marginBottom: 16 }}
              />

              <label style={labelStyle}>TYPE</label>
              <select
                value={editDraft.type}
                onChange={e => setEditDraft(d => ({ ...d, type: e.target.value as ComponentType }))}
                style={{ ...fieldStyle, marginBottom: 16, cursor: 'pointer' }}
              >
                <option value="toggle">Toggle (ON / OFF)</option>
                <option value="gauge">Gauge (numeric)</option>
                <option value="sensor">Sensor (read-only text)</option>
                <option value="ac">Air Conditioner</option>
                <option value="tv">Television</option>
              </select>

              <label style={labelStyle}>GPIO PIN</label>
              <input
                value={editDraft.pin}
                onChange={e => setEditDraft(d => ({ ...d, pin: e.target.value.replace(/[^0-9]/g, '') }))}
                placeholder="e.g. 8"
                style={{ ...fieldStyle, marginBottom: 16 }}
              />

              {editDraft.type === 'toggle' && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, color: '#c6cad4', fontSize: 13, cursor: 'pointer' }}>
                  <input type="checkbox" checked={editDraft.activeLow}
                    onChange={e => setEditDraft(d => ({ ...d, activeLow: e.target.checked }))} />
                  Active-low (ON drives the pin LOW)
                </label>
              )}

              {(editDraft.type === 'sensor' || editDraft.type === 'gauge') && (
                <>
                  <label style={labelStyle}>SENSOR TYPE</label>
                  <select
                    value={editDraft.sensorType}
                    onChange={e => setEditDraft(d => ({ ...d, sensorType: e.target.value as SensorKind }))}
                    style={{ ...fieldStyle, marginBottom: 16, cursor: 'pointer' }}
                  >
                    <option value="analog">Analog</option>
                    <option value="dht11">DHT11</option>
                    <option value="dht22">DHT22</option>
                    <option value="ds18b20">DS18B20</option>
                  </select>
                </>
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

              <div style={{ display: 'flex', gap: 10, marginTop: 22 }}>
                <button onClick={() => setEditingId(null)} style={{ padding: '13px 18px', borderRadius: 13, border: '2px solid #2c313c', background: '#1b1e26', color: '#c6cad4', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>Cancel</button>
                <button
                  onClick={() => saveComponentEdit(editingComponent)}
                  disabled={!canSave}
                  style={{
                    flex: 1, padding: '13px 0', borderRadius: 13, border: 'none', fontSize: 15, fontWeight: 800, fontFamily: 'inherit',
                    background: canSave ? editDraft.color : '#2c313c', color: canSave ? '#16181f' : '#6f7787',
                    cursor: canSave ? 'pointer' : 'not-allowed',
                  }}
                >Save changes</button>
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
              <FormControl>
                <FormLabel>GPIO pin</FormLabel>
                <NumberInput min={0} max={48} value={form.pin}
                  onChange={v => setForm(f => ({ ...f, pin: v }))}>
                  <NumberInputField placeholder="e.g. 8 — ESP32-C3 onboard LED" />
                </NumberInput>
              </FormControl>
              {form.component_type === 'toggle' && (
                <FormControl>
                  <Checkbox isChecked={form.activeLow}
                    onChange={e => setForm(f => ({ ...f, activeLow: e.target.checked }))}>
                    Active-low (ON drives the pin LOW — e.g. C3 onboard LED)
                  </Checkbox>
                </FormControl>
              )}
              {(form.component_type === 'sensor' || form.component_type === 'gauge') && (
                <FormControl>
                  <FormLabel>Sensor type</FormLabel>
                  <Select value={form.sensorType}
                    onChange={e => setForm(f => ({ ...f, sensorType: e.target.value as SensorKind }))}>
                    <option value="analog">Analog (analogRead)</option>
                    <option value="dht11">DHT11 (temperature)</option>
                    <option value="dht22">DHT22 (temperature)</option>
                    <option value="ds18b20">DS18B20 (temperature)</option>
                  </Select>
                </FormControl>
              )}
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

      {/* Build & Deploy (OTA) modal */}
      <Modal isOpen={isOtaOpen} onClose={otaBusy ? () => {} : onOtaClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Build &amp; Deploy firmware</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <VStack spacing={4} align="stretch">
              <Box fontSize="sm" color="#8a919d">
                Compiles firmware from this room&apos;s components (pins &amp; types) and pushes it
                to the device over the air. Wi-Fi credentials are used only for this build.
              </Box>
              <FormControl isRequired>
                <FormLabel>Wi-Fi SSID</FormLabel>
                <Input value={otaForm.wifiSsid} onChange={e => setOtaForm(f => ({ ...f, wifiSsid: e.target.value }))} autoFocus />
              </FormControl>
              <FormControl isRequired>
                <FormLabel>Wi-Fi password</FormLabel>
                <Input type="password" value={otaForm.wifiPass} onChange={e => setOtaForm(f => ({ ...f, wifiPass: e.target.value }))} />
              </FormControl>
              <FormControl>
                <FormLabel>Version (optional)</FormLabel>
                <Input placeholder="e.g. 0.5.0 — auto if blank" value={otaForm.version}
                  onChange={e => setOtaForm(f => ({ ...f, version: e.target.value }))} />
              </FormControl>
              {otaError && <Box fontSize="sm" color="#ef7a6e">{otaError}</Box>}
            </VStack>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="purple" mr={3} onClick={handleBuildDeploy}
              isLoading={otaBusy !== ''}
              loadingText={otaBusy === 'building' ? 'Building…' : 'Deploying…'}
              isDisabled={!otaForm.wifiSsid.trim() || !otaForm.wifiPass.trim()}>
              Build &amp; Deploy
            </Button>
            <Button variant="ghost" onClick={onOtaClose} isDisabled={otaBusy !== ''}>Cancel</Button>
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
