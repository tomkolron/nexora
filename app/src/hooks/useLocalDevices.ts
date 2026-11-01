import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import type { LanKeys } from '@nexora/ui/lib/home';
import { setWidgetEndpoint } from '@/lib/homeWidget';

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

export function useLocalDevices(userId: string | undefined, lan: LanKeys | undefined) {
  const [devices, setDevices] = useState<Map<string, LanDevice>>(new Map());
  const [stateUpdates, setStateUpdates] = useState<StateUpdate | null>(null);

  const isLocalAvailable = useCallback(
    (deviceId: string) => devices.has(deviceId),
    [devices],
  );

  // By value: a fresh object on every render mustn't restart discovery.
  const fallback = lan?.fallback;
  const devicesKey = JSON.stringify(lan?.devices ?? {});
  useEffect(() => {
    if (!userId || !fallback) return;

    let mounted = true;
    const unlisteners: UnlistenFn[] = [];

    (async () => {
      unlisteners.push(
        await listen<LanDevice>('lan://device-found', (e) => {
          if (!mounted) return;
          setWidgetEndpoint(e.payload.deviceId, e.payload.ip, e.payload.port);
          setDevices((prev) => {
            const next = new Map(prev);
            next.set(e.payload.deviceId, e.payload);
            return next;
          });
        }),
        await listen<{ deviceId: string }>('lan://device-lost', (e) => {
          if (!mounted) return;
          setDevices((prev) => {
            if (!prev.has(e.payload.deviceId)) return prev;
            const next = new Map(prev);
            next.delete(e.payload.deviceId);
            return next;
          });
        }),
        await listen<StateUpdate>('lan://state-update', (e) => {
          if (mounted) setStateUpdates(e.payload);
        }),
      );

      try {
        await invoke('lan_start_discovery', { userId, mqttSecret: fallback, lanKeys: JSON.parse(devicesKey) });
      } catch (e) {
        console.warn('[useLocalDevices] startDiscovery failed:', e);
      }
    })();

    return () => {
      mounted = false;
      unlisteners.forEach((fn) => fn());
      invoke('lan_stop_discovery').catch(() => {});
    };
  }, [userId, fallback, devicesKey]);

  return { localDevices: devices, isLocalAvailable, stateUpdates };
}
