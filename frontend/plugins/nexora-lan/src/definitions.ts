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

export interface PingResult {
  rttMs: number;
  fw: string;
  uptime: number;
}

export interface SendCommandResult {
  ok: boolean;
  rttMs: number;
}

export type PluginListenerHandle = {
  remove: () => Promise<void>;
};

export interface NexoraLanPlugin {
  /**
   * Start device discovery (broadcast + optional mDNS).
   * Requires userId for filtering ANNOUNCE responses.
   * mqttSecret is used for per-device key derivation.
   */
  startDiscovery(opts: { userId: string; mqttSecret: string }): Promise<void>;

  /**
   * Stop discovery and release sockets / multicast locks.
   */
  stopDiscovery(): Promise<void>;

  /**
   * Send an authenticated command to a locally-discovered device.
   * Implements retry (3x, 150ms) natively for lower latency than JS timers.
   */
  sendCommand(opts: {
    deviceId: string;
    ip: string;
    port: number;
    key: string;
    payload: string;
  }): Promise<SendCommandResult>;

  /**
   * Send a PING and wait for PONG. Used for liveness checking.
   */
  ping(opts: {
    deviceId: string;
    ip: string;
    port: number;
  }): Promise<PingResult>;

  /**
   * Event: a new device was discovered on the LAN.
   */
  addListener(
    event: 'deviceFound',
    cb: (device: LanDevice) => void,
  ): Promise<PluginListenerHandle>;

  /**
   * Event: a previously-discovered device is no longer responding.
   */
  addListener(
    event: 'deviceLost',
    cb: (data: { deviceId: string }) => void,
  ): Promise<PluginListenerHandle>;

  /**
   * Event: the device sent an unsolicited STATE update.
   */
  addListener(
    event: 'stateUpdate',
    cb: (data: StateUpdate) => void,
  ): Promise<PluginListenerHandle>;
}
