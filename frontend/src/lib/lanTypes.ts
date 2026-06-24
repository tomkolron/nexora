// Shared LAN device types for the web build. The native LAN plugin
// (UDP discovery + local command transport) lives in the Tauri app (app/);
// on web the local-device map is always empty, but these types keep the
// transport/hook signatures intact.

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
