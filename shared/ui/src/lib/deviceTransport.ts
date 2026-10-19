/**
 * Per-device sticky transport (LAN or MQTT) for the desktop/mobile app, kept
 * free of React and Tauri so it can be tested with fake timers. The app's
 * `useDeviceTransport` hook wires it to `invoke` and the MQTT client.
 *
 * Flow:
 *  - A DISCOVER response marks a device 'lan' (optimistic).
 *  - 'lan' device: commands go via UDP; each un-ACKed one is also published
 *    over MQTT so it still lands, and two consecutive misses downgrade the
 *    device to 'mqtt'.
 *  - 'mqtt' device: commands go via MQTT only.
 *  - After an un-ACKed LAN command, one LAN retry follows RETRY_DELAY_MS later;
 *    success re-promotes the device to 'lan'.
 *  - Every REPROBE_INTERVAL_MS, 'mqtt' devices still visible via DISCOVER get
 *    a LAN ping; success switches them back to 'lan'.
 *
 * The device must end in the state of the user's *last* command. Every command
 * takes a sequence number per device and key. A command a newer one superseded
 * while its LAN send was still waiting (a slider drag sends faster than a
 * failing send gives up) skips its MQTT fallback and its retry, and a pending
 * retry is cancelled as soon as a newer command goes out by any route.
 */

export type DeviceTransportMode = 'lan' | 'mqtt';

export interface LanEndpoint {
  ip: string;
  port: number;
}

export interface TransportDeps {
  /** Send over UDP; resolves true on ACK. May reject. */
  lanSend(deviceId: string, ep: LanEndpoint, key: string, payload: string): Promise<boolean>;
  /** Resolves when the device answers a LAN ping; rejects otherwise. */
  lanPing(deviceId: string, ep: LanEndpoint): Promise<unknown>;
  publish(topic: string, payload: string): void;
  log?(msg: string, deviceId: string): void;
}

export const RETRY_DELAY_MS = 1500;
export const REPROBE_INTERVAL_MS = 3 * 60 * 1000;
export const FAILURES_BEFORE_DOWNGRADE = 2;

export class DeviceTransport {
  private modes = new Map<string, DeviceTransportMode>();
  private failures = new Map<string, number>();
  private endpoints = new Map<string, LanEndpoint>();
  /** Pending LAN retry per `${deviceId}\n${key}`. */
  private retries = new Map<string, ReturnType<typeof setTimeout>>();
  /** Sequence number of the newest command per `${deviceId}\n${key}`. */
  private latest = new Map<string, number>();
  private seq = 0;
  private reprobe: ReturnType<typeof setInterval> | null = null;

  constructor(private deps: TransportDeps, private userId?: string) {}

  setDeps(deps: TransportDeps) {
    this.deps = deps;
  }

  /** A different user starts from scratch: no modes, counts or retries carry over. */
  setUser(userId: string | undefined) {
    if (userId === this.userId) return;
    this.userId = userId;
    this.modes.clear();
    this.failures.clear();
    this.cancelAllRetries();
  }

  /** The current DISCOVER results. New devices start in 'lan'. */
  setLocalDevices(devices: Map<string, LanEndpoint>) {
    this.endpoints = new Map(devices);
    devices.forEach((_ep, id) => {
      if (!this.modes.has(id)) this.modes.set(id, 'lan');
    });
  }

  modeOf(deviceId: string): DeviceTransportMode {
    return this.modes.get(deviceId) ?? 'mqtt';
  }

  async send(deviceId: string, key: string, value: string): Promise<void> {
    if (!this.userId) return;
    const userId = this.userId;
    const slot = retryKey(deviceId, key);
    // This command supersedes any older one still in flight or waiting to be retried.
    const seq = ++this.seq;
    this.latest.set(slot, seq);
    this.cancelRetry(slot);
    const superseded = () => this.latest.get(slot) !== seq;

    const ep = this.endpoints.get(deviceId);
    if (this.modeOf(deviceId) !== 'lan' || !ep) {
      this.publishCmd(userId, deviceId, key, value);
      return;
    }

    let acked = false;
    try {
      acked = await this.deps.lanSend(deviceId, ep, key, value);
    } catch {
      /* fall through to MQTT */
    }
    if (acked) {
      this.failures.delete(deviceId);
      return;
    }

    const misses = (this.failures.get(deviceId) ?? 0) + 1;
    this.failures.set(deviceId, misses);
    if (misses >= FAILURES_BEFORE_DOWNGRADE) {
      this.deps.log?.(`${misses} consecutive LAN failures, downgrading to MQTT`, deviceId);
      this.modes.set(deviceId, 'mqtt');
      this.failures.delete(deviceId);
    }

    // A newer command for this key went out while this one waited; it does
    // its own delivery, and sending this older value now would undo it.
    if (superseded()) return;

    // MQTT fallback so the command lands even while LAN is flaky.
    this.publishCmd(userId, deviceId, key, value);

    // One LAN retry: catches a busy device whose ACK was dropped, and
    // re-promotes it to LAN if it answers.
    this.cancelRetry(slot);
    this.retries.set(
      slot,
      setTimeout(() => {
        this.retries.delete(slot);
        // Re-read the endpoint: the device may have rejoined the LAN on a new
        // address (DHCP) since the first try.
        const current = this.endpoints.get(deviceId);
        if (!current || this.userId !== userId || superseded()) return;
        this.deps
          .lanSend(deviceId, current, key, value)
          .then(ok => {
            if (ok) {
              this.failures.delete(deviceId);
              this.modes.set(deviceId, 'lan');
            }
          })
          .catch(() => {});
      }, RETRY_DELAY_MS),
    );
  }

  /** Starts the periodic LAN re-probe of MQTT-mode devices. */
  start() {
    if (this.reprobe) return;
    this.reprobe = setInterval(() => {
      this.modes.forEach((mode, deviceId) => {
        if (mode !== 'mqtt') return;
        const ep = this.endpoints.get(deviceId);
        if (!ep) return;
        this.deps
          .lanPing(deviceId, ep)
          .then(() => this.modes.set(deviceId, 'lan'))
          .catch(() => {});
      });
    }, REPROBE_INTERVAL_MS);
  }

  stop() {
    if (this.reprobe) clearInterval(this.reprobe);
    this.reprobe = null;
    this.cancelAllRetries();
  }

  private publishCmd(userId: string, deviceId: string, key: string, value: string) {
    this.deps.publish(`home/${userId}/devices/${deviceId}/${key}`, value);
  }

  private cancelRetry(slot: string) {
    const t = this.retries.get(slot);
    if (t !== undefined) clearTimeout(t);
    this.retries.delete(slot);
  }

  private cancelAllRetries() {
    this.retries.forEach(t => clearTimeout(t));
    this.retries.clear();
  }
}

function retryKey(deviceId: string, key: string) {
  return `${deviceId}\n${key}`;
}
