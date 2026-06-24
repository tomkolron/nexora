import type { MqttPublish } from '@/hooks/useMqtt';
import type { LanDevice } from '@/lib/lanTypes';

export interface TransportContext {
  /** Map of deviceId -> LanDevice for locally-discovered devices (empty on web). */
  localDevices: Map<string, LanDevice>;
  /** Fallback MQTT publish function (same signature as useMqtt.publish). */
  publish: MqttPublish;
  /** The authenticated user id — used to form MQTT topics. */
  userId: string;
}

/**
 * Send a device command. The web build has no LAN transport (local-first
 * control is native-only, in the Tauri app), so commands always go over
 * cloud MQTT.
 */
export async function sendDeviceCommand(
  deviceId: string,
  cmdSuffix: string,
  value: string,
  ctx: TransportContext,
): Promise<void> {
  const topic = `home/${ctx.userId}/devices/${deviceId}/${cmdSuffix}`;
  ctx.publish(topic, value);
}

/**
 * Local PING/PONG liveness check — native-only. On web there are no local
 * devices, so this always resolves to null (callers fall back to MQTT ping).
 */
export async function sendLocalPing(
  _deviceId: string,
  _ctx: TransportContext,
): Promise<{ rttMs: number; fw: string; uptime: number } | null> {
  return null;
}
