import { useCallback, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { MqttPublish } from '@/hooks/useMqtt';
import { useLocalDevices, type LanDevice } from '@/hooks/useLocalDevices';

type DeviceTransport = 'lan' | 'mqtt';

// Re-check LAN accessibility for MQTT-fallback devices every 3 minutes.
// Allows the app to switch back to LAN when the network recovers.
const LAN_REPROBE_INTERVAL_MS = 3 * 60 * 1000;

/**
 * Manages per-device sticky transport (LAN or MQTT).
 *
 * Flow:
 *  - UDP DISCOVER response → device immediately marked 'lan' (optimistic).
 *  - 'lan' device: commands go via UDP; first failure downgrades to 'mqtt'.
 *  - 'mqtt' device: commands go via MQTT; no UDP retry on every command.
 *  - Every LAN_REPROBE_INTERVAL_MS, 'mqtt' devices still visible via DISCOVER
 *    get a LAN ping — success switches them back to 'lan'.
 */
export function useDeviceTransport(
  userId: string | undefined,
  mqttSecret: string | undefined,
  publish: MqttPublish,
) {
  const { localDevices, stateUpdates } = useLocalDevices(userId, mqttSecret);

  // Refs only — transport mode changes don't need to trigger re-renders.
  const modesRef = useRef<Map<string, DeviceTransport>>(new Map());
  const localDevicesRef = useRef<Map<string, LanDevice>>(new Map());
  // Track consecutive LAN failures per device — downgrade to MQTT only after 2+.
  const failureCountsRef = useRef<Map<string, number>>(new Map());

  useEffect(() => { localDevicesRef.current = localDevices; }, [localDevices]);

  // Reset transport state when the user changes.
  useEffect(() => {
    modesRef.current = new Map();
    failureCountsRef.current = new Map();
  }, [userId]);

  const setMode = useCallback((deviceId: string, mode: DeviceTransport) => {
    modesRef.current.set(deviceId, mode);
  }, []);

  // A DISCOVER response is sufficient evidence of LAN reachability — mark 'lan'
  // immediately and let the first real command confirm. This avoids a separate
  // ping probe that can time out if the device firmware loop isn't running at
  // the exact moment we fire it right after ANNOUNCE.
  useEffect(() => {
    localDevices.forEach((_device, deviceId) => {
      if (!modesRef.current.has(deviceId)) {
        setMode(deviceId, 'lan');
      }
    });
  }, [localDevices, setMode]);

  // Periodic re-probe: for MQTT-mode devices still visible via DISCOVER, try a
  // LAN ping. Success means the network/auth issue cleared — switch back to LAN.
  useEffect(() => {
    const id = setInterval(() => {
      modesRef.current.forEach((mode, deviceId) => {
        if (mode !== 'mqtt') return;
        const device = localDevicesRef.current.get(deviceId);
        if (!device) return;
        invoke('lan_ping', { deviceId, ip: device.ip, port: device.port })
          .then(() => setMode(deviceId, 'lan'))
          .catch(() => { /* stays mqtt */ });
      });
    }, LAN_REPROBE_INTERVAL_MS);
    return () => clearInterval(id);
  }, [setMode]); // stable dep — interval is created once

  const sendCommand = useCallback(async (
    deviceId: string,
    cmdSuffix: string,
    value: string,
  ): Promise<void> => {
    if (!userId) return;

    const mode = modesRef.current.get(deviceId) ?? 'mqtt';
    const device = localDevicesRef.current.get(deviceId);

    if (mode === 'lan' && device) {
      let lanOk = false;
      try {
        const result = await invoke<{ ok: boolean; rttMs: number }>('lan_send_command', {
          deviceId, ip: device.ip, port: device.port, key: cmdSuffix, payload: value,
        });
        lanOk = result.ok;
      } catch { /* fall through to MQTT */ }

      if (lanOk) {
        failureCountsRef.current.delete(deviceId);
        return;
      }

      // LAN didn't ACK — count consecutive failures before downgrading.
      const failures = (failureCountsRef.current.get(deviceId) ?? 0) + 1;
      failureCountsRef.current.set(deviceId, failures);
      if (failures >= 2) {
        console.warn('[transport] 2 consecutive LAN failures, downgrading to MQTT:', deviceId);
        setMode(deviceId, 'mqtt');
        failureCountsRef.current.delete(deviceId);
      }

      // MQTT fallback — ensures delivery even while LAN is flaky.
      publish(`home/${userId}/devices/${deviceId}/${cmdSuffix}`, value);

      // Background LAN retry 1.5 s later — catches cases where the device was
      // momentarily busy and the ACK was dropped but the command WAS received.
      // If it succeeds we re-promote to LAN mode.
      const capturedIp = device.ip;
      const capturedPort = device.port;
      setTimeout(() => {
        const currentDev = localDevicesRef.current.get(deviceId);
        if (!currentDev) return;
        invoke<{ ok: boolean; rttMs: number }>('lan_send_command', {
          deviceId, ip: capturedIp, port: capturedPort, key: cmdSuffix, payload: value,
        }).then(r => {
          if (r.ok) {
            failureCountsRef.current.delete(deviceId);
            setMode(deviceId, 'lan');
          }
        }).catch(() => {});
      }, 1500);

      return;
    }

    publish(`home/${userId}/devices/${deviceId}/${cmdSuffix}`, value);
  }, [userId, publish, setMode]);

  return { localDevices, stateUpdates, sendCommand };
}
