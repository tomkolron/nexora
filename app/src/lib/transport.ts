import { useCallback, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { DeviceTransport, type TransportDeps } from '@nexora/ui/lib/deviceTransport';
import type { MqttPublish } from '@/hooks/useMqtt';
import { useLocalDevices } from '@/hooks/useLocalDevices';
import type { LanKeys } from '@nexora/ui/lib/home';

/**
 * Per-device sticky transport (LAN or MQTT). The failover and retry rules live
 * in `DeviceTransport` (shared/ui/src/lib/deviceTransport.ts, unit-tested);
 * this hook wires it to Tauri's LAN commands and the MQTT client.
 */
export function useDeviceTransport(
  userId: string | undefined,
  lan: LanKeys | undefined,
  publish: MqttPublish,
) {
  const { localDevices, stateUpdates } = useLocalDevices(userId, lan);

  const deps = useCallback(
    (): TransportDeps => ({
      lanSend: (deviceId, ep, key, payload) =>
        invoke<{ ok: boolean; rttMs: number }>('lan_send_command', {
          deviceId, ip: ep.ip, port: ep.port, key, payload,
        }).then(r => r.ok),
      lanPing: (deviceId, ep) => invoke('lan_ping', { deviceId, ip: ep.ip, port: ep.port }),
      publish: (topic, payload) => publish(topic, payload),
      log: (msg, deviceId) => console.warn(`[transport] ${msg}:`, deviceId),
    }),
    [publish],
  );

  const transportRef = useRef<DeviceTransport | null>(null);
  if (!transportRef.current) transportRef.current = new DeviceTransport(deps(), userId);
  const transport = transportRef.current;

  useEffect(() => { transport.setDeps(deps()); }, [transport, deps]);
  useEffect(() => { transport.setUser(userId); }, [transport, userId]);
  useEffect(() => { transport.setLocalDevices(localDevices); }, [transport, localDevices]);
  useEffect(() => {
    transport.start();
    return () => transport.stop();
  }, [transport]);

  const sendCommand = useCallback(
    (deviceId: string, cmdSuffix: string, value: string): Promise<void> =>
      transport.send(deviceId, cmdSuffix, value),
    [transport],
  );

  return { localDevices, stateUpdates, sendCommand };
}
