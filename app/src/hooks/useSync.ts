import { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getSessionToken } from '@/lib/mobileSession';

export type SyncStatus = 'Online' | 'Offline' | 'Syncing';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080';
const SYNC_INTERVAL_MS = 60_000;

export function useSync() {
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('Offline');

  const doSync = useCallback(async () => {
    const token = await getSessionToken();
    if (!token) return;
    try {
      const status = await invoke<SyncStatus>('sync_now', {
        apiBase: API_BASE,
        token,
      });
      setSyncStatus(status);
    } catch (e) {
      console.warn('[useSync] sync failed:', e);
      setSyncStatus('Offline');
    }
  }, []);

  useEffect(() => {
    doSync();
    const id = setInterval(doSync, SYNC_INTERVAL_MS);
    return () => clearInterval(id);
  }, [doSync]);

  return { syncStatus, refetch: doSync };
}
