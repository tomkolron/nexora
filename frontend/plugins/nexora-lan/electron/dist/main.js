"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.NexoraLanElectron = void 0;
const dgram_1 = __importDefault(require("dgram"));
const crypto_1 = require("crypto");
const events_1 = require("events");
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
class NexoraLanElectron extends events_1.EventEmitter {
    constructor() {
        super(...arguments);
        this.socket = null;
        this.auth = null;
        this.discoverTimer = null;
        this.userId = null;
        this.mqttSecret = null;
        this.discoveryActive = false;
        this.knownDevices = new Map();
        this.lastSeen = new Map();
        this.pending = new Map();
    }
    // ── Discovery ─────────────────────────────────────────────────────────────
    async startDiscovery(opts) {
        this.userId = opts.userId;
        this.mqttSecret = opts.mqttSecret;
        this.auth = new HmacAuthElectron(opts.mqttSecret);
        if (!this.socket) {
            this.socket = dgram_1.default.createSocket({ type: 'udp4', reuseAddr: true });
            this.socket.on('message', (msg, rinfo) => this.handlePacket(rinfo.address, rinfo.port, msg));
            this.socket.bind(0, () => {
                this.socket?.setBroadcast(true);
            });
        }
        this.discoveryActive = true;
        this.sendDiscoverBroadcast();
        this.discoverTimer = setInterval(() => this.tickDiscovery(), DISCOVER_MS);
    }
    async stopDiscovery() {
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
    tickDiscovery() {
        if (!this.discoveryActive)
            return;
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
    sendDiscoverBroadcast() {
        if (!this.userId)
            return;
        const id = (0, crypto_1.randomUUID)().slice(0, 12);
        const ts = Math.floor(Date.now() / 1000);
        const json = JSON.stringify({ v: 1, t: 'DISCOVER', uid: this.userId, id, ts, body: {} });
        this.socket?.send(json, PORT, BROADCAST, (err) => {
            if (err)
                console.warn('[NexoraLan] broadcast error:', err);
        });
    }
    // ── Commands ──────────────────────────────────────────────────────────────
    async sendCommand(opts) {
        if (!this.auth || !this.userId)
            throw new Error('Not initialized');
        for (let attempt = 0; attempt < RETRY_COUNT; attempt++) {
            const result = await this.doSendCommand(opts);
            if (result.ok)
                return result;
            if (attempt < RETRY_COUNT - 1) {
                await delay(RETRY_DELAY_MS);
            }
        }
        return { ok: false, rttMs: -1 };
    }
    doSendCommand(opts) {
        return new Promise((resolve) => {
            if (!this.auth || !this.socket) {
                resolve({ ok: false, rttMs: -1 });
                return;
            }
            const id = (0, crypto_1.randomUUID)().slice(0, 16);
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
                if (this.pending.delete(id))
                    resolve({ ok: false, rttMs: -1 });
            }, 500);
        });
    }
    // ── Ping ──────────────────────────────────────────────────────────────────
    async ping(opts) {
        if (!this.auth || !this.userId)
            throw new Error('Not initialized');
        for (let attempt = 0; attempt < RETRY_COUNT; attempt++) {
            const result = await this.doPing(opts);
            if (result.rttMs >= 0)
                return result;
            if (attempt < RETRY_COUNT - 1) {
                await delay(RETRY_DELAY_MS);
            }
        }
        throw new Error('Ping failed (all retries exhausted)');
    }
    doPing(opts) {
        return new Promise((resolve) => {
            if (!this.auth || !this.socket) {
                resolve({ rttMs: -1, fw: '', uptime: 0 });
                return;
            }
            const id = (0, crypto_1.randomUUID)().slice(0, 16);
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
                if (this.pending.delete(id))
                    resolve({ rttMs: -1, fw: '', uptime: 0 });
            }, 500);
        });
    }
    // ── Packet dispatch ───────────────────────────────────────────────────────
    handlePacket(addr, _port, data) {
        let obj;
        try {
            obj = JSON.parse(data.toString('utf-8'));
        }
        catch {
            return;
        }
        const type = obj?.t ?? '';
        switch (type) {
            case 'ANNOUNCE':
                this.handleAnnounce(obj);
                break;
            case 'ACK':
            case 'PONG': {
                const pending = this.pending.get(obj.id);
                if (pending && (pending.type === type)) {
                    this.pending.delete(obj.id);
                    pending.resolve(obj);
                }
                break;
            }
            case 'STATE':
                this.handleState(obj);
                break;
        }
    }
    handleAnnounce(obj) {
        const did = obj.did ?? '';
        if (!did)
            return;
        const b = obj.body ?? {};
        const device = {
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
        if (isNew)
            this.dispatch('deviceFound', device);
    }
    handleState(obj) {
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
    dispatch(event, data) {
        this.emit(event, data);
    }
}
exports.NexoraLanElectron = NexoraLanElectron;
// ── Helpers ─────────────────────────────────────────────────────────────────
function delay(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
class HmacAuthElectron {
    constructor(mqttSecret) {
        this.keyCache = new Map();
        this.mqttSecret = mqttSecret;
    }
    deviceKey(deviceId) {
        if (this.keyCache.has(deviceId))
            return this.keyCache.get(deviceId);
        const ikm = Buffer.from(this.mqttSecret, 'utf-8');
        const salt = Buffer.alloc(32, 0);
        const info = Buffer.from(deviceId, 'utf-8');
        const key = hkdfSha256(ikm, salt, info, 32);
        this.keyCache.set(deviceId, key);
        return key;
    }
    computeMac(msg) {
        const { v, t, did, uid, id, ts, body } = msg;
        const bodyStr = JSON.stringify(body ?? {});
        const payload = `${v}|${t}|${did}|${uid}|${id}|${ts}|${bodyStr}`;
        const key = this.deviceKey(did);
        return (0, crypto_1.createHmac)('sha256', key).update(payload, 'utf-8').digest('base64');
    }
}
function hkdfSha256(ikm, salt, info, length) {
    // Extract
    const prk = (0, crypto_1.createHmac)('sha256', salt).update(ikm).digest();
    // Expand
    let t = Buffer.alloc(0);
    let okm = Buffer.alloc(0);
    let counter = 1;
    while (okm.length < length) {
        const inp = Buffer.concat([t, info, Buffer.from([counter])]);
        t = (0, crypto_1.createHmac)('sha256', prk).update(inp).digest();
        okm = Buffer.concat([okm, t]);
        counter++;
    }
    return okm.slice(0, length);
}
