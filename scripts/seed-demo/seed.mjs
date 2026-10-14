#!/usr/bin/env node
// Seeds a demo account with a typical smart-home setup: five rooms, one board
// per room, and the widgets you'd actually find in each. Meant for demo
// recordings — no hardware involved.
//
//   node scripts/seed-demo/seed.mjs
//
// Requires the dev stack to be up (docker compose -f docker-compose.dev.yml up)
// with NEXORA_DEV_LOGIN=true, since it logs in through /auth/dev-login.
//
// Rooms/devices/widgets are created over the REST API. Widget *values* are
// published as retained MQTT messages, which the backend persists to
// device_states — that's what the dashboard and room views hydrate from, so the
// demo looks alive on a cold page load with nothing else running. Each gauge
// also gets a short history so its chart draws a curve instead of "No data yet".
//
// Re-running wipes the demo account's rooms and devices first, so the seed is
// idempotent. It only ever touches the account it logs into.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const API = process.env.NEXORA_API ?? 'http://localhost:8080';
const EMAIL = process.env.NEXORA_DEMO_EMAIL ?? 'admin@demo.com';
const MOSQUITTO_CONTAINER = process.env.NEXORA_MOSQUITTO_CONTAINER ?? 'nexora-mosquitto-1';
const MQTT_HOST = process.env.NEXORA_MQTT_HOST ?? 'localhost';
const MQTT_PORT = process.env.NEXORA_MQTT_PORT ?? '1883';

// ── Colors used by the widgets ────────────────────────────────────────────────
const WARM = '#FBBF24';
const PURPLE = '#A78BFA';
const GREEN = '#68D391';
const BLUE = '#60A5FA';
const PINK = '#F687B3';

// ── The demo home ─────────────────────────────────────────────────────────────
// `states` are the retained values published for the component. Keys are topic
// suffixes relative to the component's own topic ('' means the component topic
// itself, as used by toggle/dimmer/rgb; ac/tv use named sub-topics).
// `history` gives a gauge a plausible recent curve, newest value last.

const rooms = [
  {
    name: 'Living Room',
    device: 'Living Room Hub',
    components: [
      { type: 'toggle', label: 'Ceiling Lights', topic: 'ceiling_light', cmd: 'ceiling_light_cmd', color: WARM, states: { '': 'ON' } },
      { type: 'dimmer', label: 'Floor Lamp', topic: 'floor_lamp', cmd: 'floor_lamp_cmd', color: WARM, states: { '': '65' } },
      { type: 'rgb', label: 'Ambient Strip', topic: 'led_strip', cmd: 'led_strip_cmd', color: PURPLE, states: { '': '#7C5CFF' } },
      {
        type: 'ac', label: 'Air Conditioner', topic: 'ac', color: BLUE,
        states: { power: 'ON', temp: '22', mode: 'Cool', fan: 'Auto', swing: 'Both' },
      },
      {
        type: 'tv', label: 'Living Room TV', topic: 'tv', color: PURPLE,
        states: { power: 'ON', volume: '14', app: 'Netflix' },
      },
      { type: 'gauge', label: 'Temperature', topic: 'temperature', color: GREEN, config: { preset: 'temperature', scale: 'C' }, history: wave(22.4, 1.1) },
      { type: 'gauge', label: 'Humidity', topic: 'humidity', color: BLUE, config: { preset: 'percentage' }, history: wave(47, 4) },
    ],
  },
  {
    name: 'Kitchen',
    device: 'Kitchen Node',
    components: [
      { type: 'toggle', label: 'Counter Lights', topic: 'counter_light', cmd: 'counter_light_cmd', color: WARM, states: { '': 'ON' } },
      { type: 'toggle', label: 'Coffee Machine', topic: 'coffee_machine', cmd: 'coffee_machine_cmd', color: PINK, states: { '': 'OFF' } },
      { type: 'gauge', label: 'Temperature', topic: 'temperature', color: GREEN, config: { preset: 'temperature', scale: 'C' }, history: wave(23.1, 1.4) },
      { type: 'gauge', label: 'Humidity', topic: 'humidity', color: BLUE, config: { preset: 'percentage' }, history: wave(52, 6) },
      { type: 'gauge', label: 'Fridge', topic: 'fridge_temp', color: BLUE, config: { preset: 'range', min: -5, max: 15, unit: '°C' }, history: wave(4.2, 0.8) },
    ],
  },
  {
    name: 'Bedroom',
    device: 'Bedroom Node',
    components: [
      { type: 'toggle', label: 'Ceiling Light', topic: 'ceiling_light', cmd: 'ceiling_light_cmd', color: WARM, states: { '': 'OFF' } },
      { type: 'dimmer', label: 'Bedside Lamp', topic: 'bedside_lamp', cmd: 'bedside_lamp_cmd', color: WARM, states: { '': '25' } },
      {
        type: 'ac', label: 'Air Conditioner', topic: 'ac', color: BLUE,
        states: { power: 'OFF', temp: '24', mode: 'Heat', fan: 'Low', swing: 'Off' },
      },
      { type: 'gauge', label: 'Temperature', topic: 'temperature', color: GREEN, config: { preset: 'temperature', scale: 'C' }, history: wave(21.2, 0.9) },
      { type: 'gauge', label: 'Humidity', topic: 'humidity', color: BLUE, config: { preset: 'percentage' }, history: wave(45, 3) },
    ],
  },
  {
    name: 'Office',
    device: 'Office Node',
    components: [
      { type: 'toggle', label: 'Desk Lamp', topic: 'desk_lamp', cmd: 'desk_lamp_cmd', color: WARM, states: { '': 'ON' } },
      { type: 'dimmer', label: 'Monitor Light', topic: 'monitor_light', cmd: 'monitor_light_cmd', color: PURPLE, states: { '': '55' } },
      { type: 'gauge', label: 'Temperature', topic: 'temperature', color: GREEN, config: { preset: 'temperature', scale: 'C' }, history: wave(22.8, 1.0) },
      { type: 'gauge', label: 'CO₂', topic: 'co2', color: PINK, config: { preset: 'range', min: 400, max: 2000, unit: 'ppm' }, history: wave(640, 90) },
    ],
  },
  {
    name: 'Bathroom',
    device: 'Bathroom Node',
    components: [
      { type: 'toggle', label: 'Mirror Light', topic: 'mirror_light', cmd: 'mirror_light_cmd', color: WARM, states: { '': 'ON' } },
      { type: 'toggle', label: 'Heated Floor', topic: 'heated_floor', cmd: 'heated_floor_cmd', color: PINK, states: { '': 'OFF' } },
      { type: 'gauge', label: 'Humidity', topic: 'humidity', color: BLUE, config: { preset: 'percentage' }, history: wave(63, 8) },
      { type: 'gauge', label: 'Temperature', topic: 'temperature', color: GREEN, config: { preset: 'temperature', scale: 'C' }, history: wave(24.0, 0.7) },
    ],
  },
];

// ── One-tap commands ──────────────────────────────────────────────────────────
// `on` / `off` per controllable widget, addressed as "Room|Widget label". Only
// toggle / dimmer / ac / tv widgets can be driven by a command; anything listed
// here that doesn't resolve is skipped with a warning.

const commands = [
  {
    name: 'Good Night', icon: 'moon', color: '#7C5CFF', show_on_home: true,
    actions: {
      'Living Room|Ceiling Lights': 'off',
      'Living Room|Floor Lamp': 'off',
      'Living Room|Living Room TV': 'off',
      'Living Room|Air Conditioner': 'off',
      'Kitchen|Counter Lights': 'off',
      'Office|Desk Lamp': 'off',
      'Office|Monitor Light': 'off',
      'Bathroom|Mirror Light': 'off',
      'Bedroom|Ceiling Light': 'off',
      'Bedroom|Bedside Lamp': 'on',
      'Bedroom|Air Conditioner': 'on',
    },
  },
  {
    name: 'Movie Night', icon: 'film', color: '#F687B3', show_on_home: true,
    actions: {
      'Living Room|Ceiling Lights': 'off',
      'Living Room|Floor Lamp': 'on',
      'Living Room|Living Room TV': 'on',
      'Living Room|Air Conditioner': 'on',
      'Kitchen|Counter Lights': 'off',
    },
  },
  {
    name: 'Good Morning', icon: 'sun', color: '#FBBF24', show_on_home: true,
    actions: {
      'Bedroom|Ceiling Light': 'on',
      'Bedroom|Bedside Lamp': 'on',
      'Kitchen|Counter Lights': 'on',
      'Kitchen|Coffee Machine': 'on',
      'Bathroom|Mirror Light': 'on',
      'Bathroom|Heated Floor': 'on',
    },
  },
  {
    name: 'Focus', icon: 'bolt', color: '#68D391', show_on_home: true,
    actions: {
      'Office|Desk Lamp': 'on',
      'Office|Monitor Light': 'on',
      'Living Room|Living Room TV': 'off',
      'Kitchen|Coffee Machine': 'on',
    },
  },
  {
    name: 'Leaving Home', icon: 'power', color: '#60A5FA', show_on_home: true,
    actions: {
      'Living Room|Ceiling Lights': 'off',
      'Living Room|Floor Lamp': 'off',
      'Living Room|Living Room TV': 'off',
      'Living Room|Air Conditioner': 'off',
      'Kitchen|Counter Lights': 'off',
      'Kitchen|Coffee Machine': 'off',
      'Bedroom|Ceiling Light': 'off',
      'Bedroom|Bedside Lamp': 'off',
      'Bedroom|Air Conditioner': 'off',
      'Office|Desk Lamp': 'off',
      'Office|Monitor Light': 'off',
      'Bathroom|Mirror Light': 'off',
      'Bathroom|Heated Floor': 'off',
    },
  },
];

/**
 * A gentle sine wave around `end` with a little noise, ending exactly on `end`.
 * SensorChart spaces points evenly by index, so ~40 points read as a smooth
 * recent trend regardless of how close together they were actually recorded.
 */
function wave(end, amplitude, n = 40) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const phase = (i / n) * Math.PI * 2;
    const noise = (Math.sin(i * 12.9898) * 43758.5453) % 1; // deterministic jitter
    const v = end + Math.sin(phase) * amplitude + noise * amplitude * 0.25;
    out.push(round(v));
  }
  out.push(round(end));
  return out;
}

function round(v) {
  return Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10;
}

// ── API helpers ───────────────────────────────────────────────────────────────

let token = '';

async function api(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${options.method ?? 'GET'} ${path} → ${res.status} ${body}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// ── MQTT publishing ───────────────────────────────────────────────────────────

const exists = (cmd, args) =>
  execFileAsync(cmd, args).then(
    () => true,
    () => false
  );

/** mosquitto_pub on the host if present, otherwise inside the broker container. */
async function resolvePublisher() {
  if (await exists('sh', ['-c', 'command -v mosquitto_pub'])) {
    console.log('  publishing via host mosquitto_pub');
    return (args, stdin) =>
      run('mosquitto_pub', ['-h', MQTT_HOST, '-p', MQTT_PORT, ...args], stdin);
  }
  // Inside the container the broker is always on localhost:1883.
  const inContainer = await exists('docker', [
    'exec', MOSQUITTO_CONTAINER, 'sh', '-c', 'command -v mosquitto_pub',
  ]);
  if (!inContainer) {
    throw new Error(
      `no mosquitto_pub on PATH and container "${MOSQUITTO_CONTAINER}" is not reachable — ` +
        'is the dev stack running? Set NEXORA_MOSQUITTO_CONTAINER to override the name.'
    );
  }
  console.log(`  publishing via docker exec ${MOSQUITTO_CONTAINER}`);
  return (args, stdin) =>
    run('docker', ['exec', '-i', MOSQUITTO_CONTAINER, 'mosquitto_pub', '-h', 'localhost', '-p', '1883', ...args], stdin);
}

function run(cmd, args, stdin) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, (err, _out, stderr) =>
      err ? reject(new Error(`${cmd} failed: ${stderr || err.message}`)) : resolve()
    );
    child.stdin.end(stdin ?? '');
  });
}

// ── Seed ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`→ logging in as ${EMAIL} at ${API}`);
  const login = await api('/auth/dev-login', {
    method: 'POST',
    body: JSON.stringify({ email: EMAIL }),
  });
  token = login.token;
  const user = await api('/users/me');
  console.log(`  user ${user.id} (${user.email})`);

  const publish = await resolvePublisher();
  const creds = ['-u', user.id, '-P', user.mqtt_secret];
  const pub = (topic, values) =>
    publish([...creds, '-t', `home/${user.id}/devices/${topic}`, '-r', '-l'], values.join('\n') + '\n');

  // Clear whatever is already on the account so re-runs stay clean.
  const [oldDevices, oldRooms, oldCommands] = await Promise.all([
    api('/devices'), api('/templates'), api('/commands'),
  ]);
  if (oldDevices.length || oldRooms.length || oldCommands.length) {
    console.log(
      `→ clearing ${oldRooms.length} room(s), ${oldDevices.length} device(s), ${oldCommands.length} command(s)`
    );
    for (const c of oldCommands) await api(`/commands/${c.id}`, { method: 'DELETE' });
    for (const d of oldDevices) await api(`/devices/${d.id}`, { method: 'DELETE' });
    for (const r of oldRooms) await api(`/templates/${r.id}`, { method: 'DELETE' });
  }

  // "Room|Widget label" → component id, for wiring up commands below.
  const widgetIds = new Map();

  for (const room of rooms) {
    const template = await api('/templates', {
      method: 'POST',
      body: JSON.stringify({ name: room.name }),
    });
    const device = await api('/devices', {
      method: 'POST',
      body: JSON.stringify({ name: room.device, template_id: template.id }),
    });
    console.log(`→ ${room.name} (${room.components.length} widgets) on "${room.device}"`);

    for (const [i, c] of room.components.entries()) {
      // 6-column grid, 2×2 tiles → three widgets per row.
      const component = await api(`/templates/${template.id}/components`, {
        method: 'POST',
        body: JSON.stringify({
          component_type: c.type,
          label: c.label,
          topic_suffix: c.topic,
          cmd_suffix: c.cmd ?? null,
          config: JSON.stringify({ ...(c.config ?? {}), color: c.color }),
          grid_x: (i % 3) * 2,
          grid_y: Math.floor(i / 3) * 2,
          grid_w: 2,
          grid_h: 2,
        }),
      });
      widgetIds.set(`${room.name}|${c.label}`, component.id);

      // History first, current value last, so the retained value is the latest.
      if (c.history) {
        await pub(`${device.id}/${c.topic}`, c.history.map(String));
      }
      for (const [sub, value] of Object.entries(c.states ?? {})) {
        const topic = sub ? `${device.id}/${c.topic}/${sub}` : `${device.id}/${c.topic}`;
        await pub(topic, [value]);
      }
    }
  }

  for (const cmd of commands) {
    const actions = {};
    for (const [ref, state] of Object.entries(cmd.actions)) {
      const id = widgetIds.get(ref);
      if (id) actions[id] = state;
      else console.warn(`  ! "${cmd.name}" references unknown widget ${ref} — skipped`);
    }
    await api('/commands', {
      method: 'POST',
      body: JSON.stringify({
        name: cmd.name,
        icon: cmd.icon,
        color: cmd.color,
        actions,
        show_on_home: cmd.show_on_home,
      }),
    });
    console.log(`→ command "${cmd.name}" (${Object.keys(actions).length} widgets)`);
  }

  const total = rooms.reduce((n, r) => n + r.components.length, 0);
  console.log(`\n✓ seeded ${rooms.length} rooms, ${rooms.length} devices, ${total} widgets, ${commands.length} commands`);
  console.log('  Sign in at http://localhost:3000/login with', EMAIL);
}

main().catch((e) => {
  console.error('\n✗', e.message);
  process.exit(1);
});
