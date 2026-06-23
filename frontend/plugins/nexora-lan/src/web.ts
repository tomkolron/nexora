import type { NexoraLanPlugin, LanDevice, StateUpdate, SendCommandResult, PingResult, PluginListenerHandle } from './definitions';

export class NexoraLanWeb implements NexoraLanPlugin {
  async startDiscovery(): Promise<void> {
    // Web cannot do UDP or mDNS; no-op.
    console.warn('[NexoraLan] Discovery is not available in the browser.');
  }

  async stopDiscovery(): Promise<void> {
    // no-op
  }

  async sendCommand(): Promise<SendCommandResult> {
    throw new Error('NexoraLan.sendCommand is not available in the browser.');
  }

  async ping(): Promise<PingResult> {
    throw new Error('NexoraLan.ping is not available in the browser.');
  }

  async addListener(): Promise<PluginListenerHandle> {
    // Web cannot receive unsolicited UDP; return a no-op handle.
    return { remove: async () => { /* no-op */ } };
  }
}
