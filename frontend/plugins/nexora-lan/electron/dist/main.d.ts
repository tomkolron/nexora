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
/**
 * Electron main-process implementation of the NexoraLan plugin.
 * Uses Node.js dgram for UDP and crypto for HMAC-SHA256/HKDF.
 * This class runs in the Electron main process and is exposed to
 * the renderer via contextBridge / ipcRenderer.
 */
export declare class NexoraLanElectron extends EventEmitter {
    private socket;
    private auth;
    private discoverTimer;
    private userId;
    private mqttSecret;
    private discoveryActive;
    private knownDevices;
    private lastSeen;
    private pending;
    startDiscovery(opts: {
        userId: string;
        mqttSecret: string;
    }): Promise<void>;
    stopDiscovery(): Promise<void>;
    private tickDiscovery;
    private sendDiscoverBroadcast;
    sendCommand(opts: {
        deviceId: string;
        ip: string;
        port: number;
        key: string;
        payload: string;
    }): Promise<SendCommandResult>;
    private doSendCommand;
    ping(opts: {
        deviceId: string;
        ip: string;
        port: number;
    }): Promise<PingResult>;
    private doPing;
    private handlePacket;
    private handleAnnounce;
    private handleState;
    private dispatch;
}
