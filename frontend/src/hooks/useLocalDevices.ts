import { useState, useCallback } from 'react';
import type { LanDevice, StateUpdate } from '@/lib/lanTypes';
import type { LanKeys } from '@nexora/ui/lib/home';

/**
 * Discovers and tracks locally-available Nexora devices.
 *
 * Local-first discovery requires native UDP, which is provided by the Tauri
 * app (app/). On the web build there are never any local devices, so this is a
 * stub that preserves the native hook's shape (empty map, no state updates).
 */
export function useLocalDevices(_userId: string | undefined, _lan: LanKeys | undefined) {
  const [devices] = useState<Map<string, LanDevice>>(new Map());
  const [stateUpdates] = useState<StateUpdate | null>(null);

  const isLocalAvailable = useCallback(
    (deviceId: string) => devices.has(deviceId),
    [devices],
  );

  return { localDevices: devices, isLocalAvailable, stateUpdates };
}
