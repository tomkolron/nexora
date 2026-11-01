// A device's own MQTT login and the home's LAN key, to send it during setup
// (Bluetooth or USB). Each device logs in as itself and reaches only its own
// topics, so its flash never holds the owner's password (backend
// devices/login.rs). Owners and admins only.

import { api } from './api';

export type DeviceLogin = { user: string; secret: string; lan_key: string };

export async function fetchDeviceLogin(deviceId: string): Promise<DeviceLogin> {
  return (await api.post<DeviceLogin>(`/devices/${encodeURIComponent(deviceId)}/login`)).data;
}
