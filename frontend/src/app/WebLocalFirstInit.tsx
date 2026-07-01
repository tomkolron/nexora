'use client';

import { useEffect } from 'react';
import { setupIndexedDbMutations, syncIndexedDbNow } from '@/lib/indexedDbMutations';

const SYNC_INTERVAL_MS = 15_000;

setupIndexedDbMutations();

export default function WebLocalFirstInit() {
  useEffect(() => {
    let syncing = false;

    const runSync = async () => {
      if (syncing) return;
      syncing = true;
      try {
        await syncIndexedDbNow();
      } catch (e) {
        console.warn('[web-sync] sync failed:', e);
      } finally {
        syncing = false;
      }
    };

    const runSyncWhenVisible = () => {
      if (document.visibilityState === 'visible') runSync();
    };

    runSync();
    const timer = window.setInterval(runSync, SYNC_INTERVAL_MS);
    window.addEventListener('online', runSync);
    document.addEventListener('visibilitychange', runSyncWhenVisible);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', runSync);
      document.removeEventListener('visibilitychange', runSyncWhenVisible);
    };
  }, []);

  return null;
}
