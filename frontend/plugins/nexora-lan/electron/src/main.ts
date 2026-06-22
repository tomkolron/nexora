import dgram from 'dgram';
import { createHmac, randomUUID } from 'crypto';
import { EventEmitter } from 'events';

export interface LanDevice {
  deviceId: string;
  ip: string;
  port: number;
  fw: string;
  caps: string;
  name: string;
}

export interface StateUpdate {
  deviceId: string;
  entries: Record<string, string>;
}

export interface SendCommandResult {
  ok: boolean;
  rttMs: number;
}

export interface PingResult {
  rttMs: number;
  fw: string;
  uptime: number;
}

export type PluginListenerHandle = {
  remove: () => Promise<void>;
};

// Module-level constants — MUST NOT be class-static because
// @capacitor-community/electron iterates Object.keys() on the export
// and tries to instantiate every property as a plugin sub-class.
const PORT = 51999;
const BROADCAST = '255.255.255.255';
const DISCOVER_MS = 5000;
const DEVICE_TIMEOUT_MS = 10000;
const RETRY_COUNT = 3;
const RETRY_DELAY_MS = 150;

/**
 * Electron main-process implementation of the NexoraLan plugin.
 * Uses Node.js dgram for UDP and crypto for HMAC-SHA256/HKDF.
 * This class runs in the Electron main process and is exposed to
 * the renderer via contextBridge / ipcRenderer.
 */
// Extending EventEmitter is required for @capacitor-community/electron's runtime
// to set up IPC event channels. Without it, the rt skips the event bridging path
// and addListener calls can't forward their callbacks across the IPC boundary.
export class NexoraLanElectron extends EventEmitter {
  private socket: dgram.Socket | null = null;
  private auth: HmacAuthElectron | null = null;
  private discoverTimer: NodeJS.Timeout | null = null;
  private userId: string | null = null;
  private mqttSecret: string | null = null;
  private discoveryActive = false;

  private knownDevices = new Map<string, LanDevice>();
  private lastSeen = new Map<string, number>();
  private pending = new Map<string, { resolve: (v: any) => void; type: string }>();

  // ── Discovery ─────────────────────────────────────────────────────────────

  async startDiscovery(opts: { userId: string; mqttSecret: string }): Promise<void> {
    this.userId = opts.userId;
    this.mqttSecret = opts.mqttSecret;
    this.auth = new HmacAuthElectron(opts.mqttSecret);

    if (!this.socket) {
      this.socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket.on('message', (msg, rinfo) => this.handlePacket(rinfo.address, rinfo.port, msg));
      this.socket.bind(0, () => {
        this.socket?.setBroadcast(true);
      });
    }

    this.discoveryActive = true;
    this.sendDiscoverBroadcast();
    this.discoverTimer = setInterval(() => this.tickDiscovery(), DISCOVER_MS);
  }

  async stopDiscovery(): Promise<void> {
    this.discoveryActive = false;
    if (this.discoverTimer) {
      clearInterval(this.discoverTimer);
      this.discoverTimer = null;
    }
    this.socket?.close();
    this.socket = null;
    this.auth = null;
    this.knownDevices.clear();
    this.lastSeen.clear();
  }

  private tickDiscovery() {
    if (!this.discoveryActive) return;
    this.sendDiscoverBroadcast();

    const now = Date.now();
    for (const [did, seen] of this.lastSeen) {
      if (now - seen > DEVICE_TIMEOUT_MS) {
        this.lastSeen.delete(did);
        if (this.knownDevices.delete(did)) {
          this.dispatch('deviceLost', { deviceId: did });
        }
      }
    }
  }

  private sendDiscoverBroadcast() {
    if (!this.userId) return;
    const id = randomUUID().slice(0, 12);
    const ts = Math.floor(Date.now() / 1000);
    const json = JSON.stringify({ v: 1, t: 'DISCOVER', uid: this.userId, id, ts, body: {} });
    this.socket?.send(json, PORT, BROADCAST, (err) => {
      if (err) console.warn('[NexoraLan] broadcast error:', err);
    });
  }

  // ── Commands ──────────────────────────────────────────────────────────────

  async sendCommand(opts: {
    deviceId: string;
    ip: string;
    port: number;
    key: string;
    payload: string;
  }): Promise<SendCommandResult> {
    if (!this.auth || !this.userId) throw new Error('Not initialized');

    for (let attempt = 0; attempt < RETRY_COUNT; attempt++) {
      const result = await this.doSendCommand(opts);
      if (result.ok) return result;
      if (attempt < RETRY_COUNT - 1) {
        await delay(RETRY_DELAY_MS);
      }
    }
    return { ok: false, rttMs: -1 };
  }

  private doSendCommand(opts: {
    deviceId: string; ip: string; port: number; key: string; payload: string;
  }): Promise<SendCommandResult> {
    return new Promise((resolve) => {
      if (!this.auth || !this.socket) { resolve({ ok: false, rttMs: -1 }); return; }
      const id = randomUUID().slice(0, 16);
      const ts = Math.floor(Date.now() / 1000);
      const body = { key: opts.key, payload: opts.payload };
      const msg = { v: 1, t: 'CMD', did: opts.deviceId, uid: this.userId, id, ts, body };
      const mac = this.auth.computeMac(msg);
      const signed = { ...msg, mac };
      const data = Buffer.from(JSON.stringify(signed), 'utf-8');

      const start = Date.now();
      this.pending.set(id, { resolve: (v) => resolve({ ok: !!v?.body?.ok, rttMs: Date.now() - start }), type: 'ACK' });
      this.socket.send(data, opts.port, opts.ip, (err) => {
        if (err) {
          this.pending.delete(id);
          resolve({ ok: false, rttMs: -1 });
        }
      });
      setTimeout(() => {
        if (this.pending.delete(id)) resolve({ ok: false, rttMs: -1 });
      }, 500);
    });
  }

  // ── Ping ──────────────────────────────────────────────────────────────────

  async ping(opts: {
    deviceId: string;
    ip: string;
    port: number;
  }): Promise<PingResult> {
    if (!this.auth || !this.userId) throw new Error('Not initialized');

    for (let attempt = 0; attempt < RETRY_COUNT; attempt++) {
      const result = await this.doPing(opts);
      if (result.rttMs >= 0) return result;
      if (attempt < RETRY_COUNT - 1) {
        await delay(RETRY_DELAY_MS);
      }
    }
    throw new Error('Ping failed (all retries exhausted)');
  }

  private doPing(opts: { deviceId: string; ip: string; port: number }): Promise<PingResult> {
    return new Promise((resolve) => {
      if (!this.auth || !this.socket) { resolve({ rttMs: -1, fw: '', uptime: 0 }); return; }
      const id = randomUUID().slice(0, 16);
      const ts = Math.floor(Date.now() / 1000);
      const msg = { v: 1, t: 'PING', did: opts.deviceId, uid: this.userId, id, ts, body: {} };
      const mac = this.auth.computeMac(msg);
      const signed = { ...msg, mac };
      const data = Buffer.from(JSON.stringify(signed), 'utf-8');

      const start = Date.now();
      this.pending.set(id, {
        resolve: (v) => resolve({
          rttMs: Date.now() - start,
          fw: v?.body?.fw ?? '',
          uptime: v?.body?.uptime ?? 0,
        }),
        type: 'PONG',
      });
      this.socket.send(data, opts.port, opts.ip, (err) => {
        if (err) {
          this.pending.delete(id);
          resolve({ rttMs: -1, fw: '', uptime: 0 });
        }
      });
      setTimeout(() => {
        if (this.pending.delete(id)) resolve({ rttMs: -1, fw: '', uptime: 0 });
      }, 500);
    });
  }

  // ── Packet dispatch ───────────────────────────────────────────────────────

  private handlePacket(addr: string, _port: number, data: Buffer) {
    let obj: any;
    try { obj = JSON.parse(data.toString('utf-8')); } catch { return; }
    const type = obj?.t ?? '';
    switch (type) {
      case 'ANNOUNCE': this.handleAnnounce(obj); break;
      case 'ACK':
      case 'PONG': {
        const pending = this.pending.get(obj.id);
        if (pending && (pending.type === type)) {
          this.pending.delete(obj.id);
          pending.resolve(obj);
        }
        break;
      }
      case 'STATE': this.handleState(obj); break;
    }
  }

  private handleAnnounce(obj: any) {
    const did = obj.did ?? '';
    if (!did) return;
    const b = obj.body ?? {};
    const device: LanDevice = {
      deviceId: did,
      ip: b.ip ?? '',
      port: b.port ?? PORT,
      fw: b.fw ?? '',
      caps: b.caps ?? '',
      name: b.name ?? did.slice(0, 8),
    };
    const isNew = !this.knownDevices.has(did);
    this.knownDevices.set(did, device);
    this.lastSeen.set(did, Date.now());
    if (isNew) this.dispatch('deviceFound', device);
  }

  private handleState(obj: any) {
    const did = obj.did ?? '';
    const entries = obj.body?.entries ?? {};
    this.dispatch('stateUpdate', { deviceId: did, entries });
  }

  // ── Event helpers ─────────────────────────────────────────────────────────

  // dispatch() uses EventEmitter.emit so the @capacitor-community/electron rt,
  // which detects `instanceof EventEmitter` and wires up IPC event channels,
  // can forward these events to the renderer process.
  // We do NOT override addListener() — the rt replaces it with its own IPC
  // version; overriding it here would also cause a TypeScript signature conflict
  // with EventEmitter's own addListener(event: string | symbol, ...): this.
  private dispatch(event: 'deviceFound' | 'deviceLost' | 'stateUpdate', data: any) {
    this.emit(event, data);
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

class HmacAuthElectron {
  private readonly mqttSecret: string;
  private keyCache = new Map<string, Buffer>();

  constructor(mqttSecret: string) {
    this.mqttSecret = mqttSecret;
  }

  deviceKey(deviceId: string): Buffer {
    if (this.keyCache.has(deviceId)) return this.keyCache.get(deviceId)!;
    const ikm = Buffer.from(this.mqttSecret, 'utf-8');
    const salt = Buffer.alloc(32, 0);
    const info = Buffer.from(deviceId, 'utf-8');
    const key = hkdfSha256(ikm, salt, info, 32);
    this.keyCache.set(deviceId, key);
    return key;
  }

  computeMac(msg: Record<string, any>): string {
    const { v, t, did, uid, id, ts, body } = msg;
    const bodyStr = JSON.stringify(body ?? {});
    const payload = `${v}|${t}|${did}|${uid}|${id}|${ts}|${bodyStr}`;
    const key = this.deviceKey(did as string);
    return createHmac('sha256', key).update(payload, 'utf-8').digest('base64');
  }
}

function hkdfSha256(ikm: Buffer, salt: Buffer, info: Buffer, length: number): Buffer {
  // Extract
  const prk = createHmac('sha256', salt).update(ikm).digest();
  // Expand
  let t = Buffer.alloc(0);
  let okm = Buffer.alloc(0);
  let counter = 1;
  while (okm.length < length) {
    const inp = Buffer.concat([t, info, Buffer.from([counter])]);
    t = createHmac('sha256', prk).update(inp).digest();
    okm = Buffer.concat([okm, t]);
    counter++;
  }
  return okm.slice(0, length);
}
