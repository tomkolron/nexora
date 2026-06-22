import { invoke } from '@tauri-apps/api/core';
import type { MqttPublish } from '@/hooks/useMqtt';
import type { LanDevice } from '@/hooks/useLocalDevices';

export interface TransportContext {
  localDevices: Map<string, LanDevice>;
  publish: MqttPublish;
  userId: string;
}

export async function sendDeviceCommand(
  deviceId: string,
  cmdSuffix: string,
  value: string,
  ctx: TransportContext,
): Promise<void> {
  const local = ctx.localDevices.get(deviceId);

  if (local) {
    try {
      const result = await invoke<{ ok: boolean; rttMs: number }>('lan_send_command', {
        deviceId,
        ip: local.ip,
        port: local.port,
        key: cmdSuffix,
        payload: value,
      });
      if (result.ok) return;
    } catch (e) {
      console.warn('[transport] LAN command failed, falling back to MQTT:', e);
    }
  }

  const topic = `home/${ctx.userId}/devices/${deviceId}/${cmdSuffix}`;
  ctx.publish(topic, value);
}

export async function sendLocalPing(
  deviceId: string,
  ctx: TransportContext,
): Promise<{ rttMs: number; fw: string; uptime: number } | null> {
  const local = ctx.localDevices.get(deviceId);
  if (!local) return null;

  try {
    return await invoke('lan_ping', {
      deviceId,
      ip: local.ip,
      port: local.port,
    });
  } catch (e) {
    console.warn('[transport] local ping failed:', e);
    return null;
  }
}
