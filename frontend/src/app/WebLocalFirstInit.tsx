'use client';

import { useEffect, useRef, type MutableRefObject } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { rememberLocalFirstUserId, setupIndexedDbMutations, syncIndexedDbNow } from '@/lib/indexedDbMutations';
import { useGetUser } from '@/lib/api';
import { takeReturnPath } from '@nexora/ui/lib/auth';
import { useMqtt } from '@/hooks/useMqtt';
import { homeIdOf, rememberedHomeId } from '@nexora/ui/lib/home';

const SYNC_INTERVAL_MS = 15_000;

setupIndexedDbMutations();

export default function WebLocalFirstInit() {
  const pathname = usePathname();
  const { user } = useGetUser();
  const runSyncRef = useRef<(() => void) | null>(null);

  const router = useRouter();

  // The local copy is per account and home: after joining or leaving a shared
  // home, switch to (and fill) that home's copy.
  const homeId = homeIdOf(user);
  useEffect(() => {
    if (!user?.id || !homeId) return;
    const changed = rememberedHomeId(user.id) !== homeId;
    rememberLocalFirstUserId(user.id, homeId);
    if (changed) runSyncRef.current?.();
  }, [user?.id, homeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Google sign-in always lands on /dashboard; continue to wherever the
  // sign-in was started from (e.g. Profile → "Sign in again").
  useEffect(() => {
    if (!user || pathname !== '/dashboard') return;
    const next = takeReturnPath();
    if (next) router.replace(next);
  }, [user, pathname, router]);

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

  const isPublicRoute = pathname === '/login' || pathname === '/signup' || pathname === '/invite' || pathname === '/setup' || pathname === '/download' || pathname.startsWith('/releases');
  return isPublicRoute ? null : <WebSyncEventListener runSyncRef={runSyncRef} />;
}

function WebSyncEventListener({ runSyncRef }: { runSyncRef: MutableRefObject<(() => void) | null> }) {
  const { user } = useGetUser();
  const { timestamps } = useMqtt(user?.id, user?.mqtt_secret, homeIdOf(user));
  const lastSyncEventRef = useRef(0);

  useEffect(() => {
    if (!user) return;
    const eventTs = timestamps[`home/${homeIdOf(user)}/sync`];
    if (!eventTs || eventTs === lastSyncEventRef.current) return;
    lastSyncEventRef.current = eventTs;

    const timer = window.setTimeout(() => runSyncRef.current?.(), 300);
    return () => window.clearTimeout(timer);
  }, [timestamps, user?.id, runSyncRef]);

  return null;
}
