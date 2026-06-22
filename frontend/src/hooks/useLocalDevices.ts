import { useState, useEffect, useCallback, useRef } from 'react';
import { NexoraLan, LanDevice, StateUpdate } from '@nexora/nexora-lan';
import { Capacitor } from '@capacitor/core';

const IS_NATIVE = Capacitor.isNativePlatform();

/**
 * Hook that discovers and tracks locally-available Nexora devices.
 *
 * - On native (Android/iOS/Electron): uses the NexoraLan Capacitor plugin.
 * - On web: returns empty maps (local-first requires native UDP).
 *
 * Devices are marked "stale" and removed after ~10s without ANNOUNCE/PONG.
 */
export function useLocalDevices(userId: string | undefined, mqttSecret: string | undefined) {
  const [devices, setDevices] = useState<Map<string, LanDevice>>(new Map());
  const [stateUpdates, setStateUpdates] = useState<{ deviceId: string; entries: Record<string, string> } | null>(null);

  // Keep refs so event handlers always see current state without re-registering
  const devicesRef = useRef(devices);
  devicesRef.current = devices;

  const isLocalAvailable = useCallback(
    (deviceId: string) => devices.has(deviceId),
    [devices]
  );

  useEffect(() => {
    if (!IS_NATIVE || !userId || !mqttSecret) return;

    let mounted = true;

    // Start discovery
    NexoraLan.startDiscovery({ userId, mqttSecret }).catch((e) => {
      console.warn('[useLocalDevices] startDiscovery failed:', e);
    });

    // Listeners
    const foundPromise = NexoraLan.addListener('deviceFound', (d: LanDevice) => {
      if (!mounted) return;
      setDevices((prev) => {
        const next = new Map(prev);
        next.set(d.deviceId, d);
        return next;
      });
    });

    const lostPromise = NexoraLan.addListener('deviceLost', ({ deviceId }: { deviceId: string }) => {
      if (!mounted) return;
      setDevices((prev) => {
        if (!prev.has(deviceId)) return prev;
        const next = new Map(prev);
        next.delete(deviceId);
        return next;
      });
    });

    const statePromise = NexoraLan.addListener('stateUpdate', (s: StateUpdate) => {
      if (!mounted) return;
      setStateUpdates(s);
    });

    return () => {
      mounted = false;
      NexoraLan.stopDiscovery().catch(() => {});
      // On mobile, addListener returns Promise<PluginListenerHandle>.
      // On Electron the @capacitor-community/electron rt returns a string ID
      // synchronously, so we normalise with Promise.resolve and guard remove.
      const cleanup = (p: unknown) => {
        Promise.resolve(p).then((h: any) => {
          if (h && typeof h.remove === 'function') h.remove();
        }).catch(() => {});
      };
      cleanup(foundPromise);
      cleanup(lostPromise);
      cleanup(statePromise);
    };
  }, [userId, mqttSecret]);

  return { localDevices: devices, isLocalAvailable, stateUpdates };
}
