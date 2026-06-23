import { NexoraLan } from '@nexora/nexora-lan';
import type { MqttPublish } from '@/hooks/useMqtt';
import type { LanDevice } from '@nexora/nexora-lan';

export interface TransportContext {
  /** Map of deviceId -> LanDevice for locally-discovered devices. */
  localDevices: Map<string, LanDevice>;
  /** Fallback MQTT publish function (same signature as useMqtt.publish). */
  publish: MqttPublish;
  /** The authenticated user id — used to form MQTT topics. */
  userId: string;
}

/**
 * Send a device command, preferring the LAN path when available,
 * falling back to cloud MQTT transparently.
 *
 * This is the core abstraction for local-first control.
 */
export async function sendDeviceCommand(
  deviceId: string,
  cmdSuffix: string,
  value: string,
  ctx: TransportContext,
): Promise<void> {
  const local = ctx.localDevices.get(deviceId);

  if (local) {
    try {
      const result = await NexoraLan.sendCommand({
        deviceId,
        ip: local.ip,
        port: local.port,
        key: cmdSuffix,
        payload: value,
      });
      if (result.ok) {
        // LAN success — no need to publish to MQTT.
        return;
      }
    } catch (e) {
      console.warn('[transport] LAN command failed, falling back to MQTT:', e);
    }
  }

  // Fallback: cloud MQTT
  const topic = `home/${ctx.userId}/devices/${deviceId}/${cmdSuffix}`;
  ctx.publish(topic, value);
}

/**
 * Send a ping to determine device liveness. Prefers local PING/PONG when
 * the device is known on the LAN; otherwise falls back to the existing
 * MQTT ping mechanism (handled externally).
 */
export async function sendLocalPing(
  deviceId: string,
  ctx: TransportContext,
): Promise<{ rttMs: number; fw: string; uptime: number } | null> {
  const local = ctx.localDevices.get(deviceId);
  if (!local) return null;

  try {
    return await NexoraLan.ping({
      deviceId,
      ip: local.ip,
      port: local.port,
    });
  } catch (e) {
    console.warn('[transport] local ping failed:', e);
    return null;
  }
}
