'use client';

import { useEffect, useRef, type MutableRefObject } from 'react';
import { usePathname } from 'next/navigation';
import { rememberLocalFirstUserId, setupIndexedDbMutations, syncIndexedDbNow } from '@/lib/indexedDbMutations';
import { useGetUser } from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';

const SYNC_INTERVAL_MS = 15_000;

setupIndexedDbMutations();

export default function WebLocalFirstInit() {
  const pathname = usePathname();
  const { user } = useGetUser();
  const runSyncRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (user?.id) rememberLocalFirstUserId(user.id);
  }, [user?.id]);

  useEffect(() => {
    let syncing = false;
    let syncAgain = false;

    const runSync = async () => {
      if (syncing) {
        syncAgain = true;
        return;
      }
      syncing = true;
      try {
        do {
          syncAgain = false;
          await syncIndexedDbNow();
        } while (syncAgain);
      } catch (e) {
        console.warn('[web-sync] sync failed:', e);
      } finally {
        syncing = false;
      }
    };

    runSyncRef.current = runSync;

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
      runSyncRef.current = null;
    };
  }, []);

  const isPublicRoute = pathname === '/login' || pathname === '/signup' || pathname === '/download' || pathname.startsWith('/releases');
  return isPublicRoute ? null : <WebSyncEventListener runSyncRef={runSyncRef} />;
}

function WebSyncEventListener({ runSyncRef }: { runSyncRef: MutableRefObject<(() => void) | null> }) {
  const { user } = useGetUser();
  const { timestamps } = useMqtt(user?.id, user?.mqtt_secret);
  const lastSyncEventRef = useRef(0);

  useEffect(() => {
    if (!user) return;
    const eventTs = timestamps[`home/${user.id}/sync`];
    if (!eventTs || eventTs === lastSyncEventRef.current) return;
    lastSyncEventRef.current = eventTs;

    const timer = window.setTimeout(() => runSyncRef.current?.(), 300);
    return () => window.clearTimeout(timer);
  }, [timestamps, user?.id, runSyncRef]);

  return null;
}
