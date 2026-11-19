'use client';

import { useEffect, useRef, type MutableRefObject } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link';
import { parsePanelLink } from '@nexora/ui/lib/units';
import { storeSessionToken, getSessionToken } from '@/lib/mobileSession';
import { setupTauriMutations } from '@/lib/localMutations';
import { useGetUser } from '@/lib/api';
import { mutate } from 'swr';
import {
  GOOGLE_LINK_CODE_PREFIX, GOOGLE_LINK_RESULT_EVENT, SIGNED_IN_EVENT, completeGoogleLink, takeReturnPath,
} from '@nexora/ui/lib/auth';
import { useMqtt } from '@/hooks/useMqtt';
import { homeIdOf, lanKeysOf, rememberHomeId, rememberedHomeId } from '@nexora/ui/lib/home';
import { refreshWidget, setWidgetAccount, setWidgetToken } from '@/lib/homeWidget';
import { currentHomeId } from '@/lib/localMutations';

// Wire up local-first mutation adapter once at module load.
setupTauriMutations();

const SYNC_INTERVAL_MS = 15_000;
const SYNC_COMPLETE_EVENT = 'nexora:sync-complete';

/**
 * Handles Tauri OAuth callbacks (desktop local TCP + mobile deep link).
 * Extracted into its own Client Component so the root layout can be a
 * Server Component and not break Next.js static export prerendering.
 */
export default function TauriInit() {
  const router = useRouter();
  const pathname = usePathname();
  const runSyncRef = useRef<((label: string, base?: string) => void) | null>(null);

  useEffect(() => {
    const apiBase = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, '');
    let syncing = false;
    let syncAgain = false;

    const runSync = async (label: string, base = apiBase) => {
      if (!base) return;
      if (syncing) {
        syncAgain = true;
        return;
      }
      const token = await getSessionToken();
      if (!token) return;
      syncing = true;
      try {
        do {
          syncAgain = false;
          const status = await invoke<string>('sync_now', { apiBase: base, token, homeId: await currentHomeId() });
          if (status !== 'Offline') {
            window.dispatchEvent(new CustomEvent(SYNC_COMPLETE_EVENT));
          }
        } while (syncAgain);
      } catch (e) {
        console.warn(`[sync] ${label} sync failed:`, e);
      } finally {
        syncing = false;
      }
    };

    runSyncRef.current = runSync;

    // On cold start, sync if we already have a session token.
    runSync('cold-start');

    const syncTimer = window.setInterval(() => runSync('poll'), SYNC_INTERVAL_MS);

    // Email + password sign-in stores the token itself (shared LoginSignup).
    const onSignedIn = () => runSync('initial');
    window.addEventListener(SIGNED_IN_EVENT, onSignedIn);

    async function handleCode(code: string) {
      if (code.startsWith(GOOGLE_LINK_CODE_PREFIX)) {
        // Connect Google (from the profile): finished with this app's own
        // session, never by signing in.
        const result = await completeGoogleLink(code);
        router.replace(takeReturnPath() ?? '/profile');
        window.dispatchEvent(new CustomEvent(GOOGLE_LINK_RESULT_EVENT, { detail: result }));
        return;
      }
      const baseCandidates: string[] = [];
      if (apiBase) baseCandidates.push(apiBase);
      if (apiBase && apiBase.includes('localhost')) {
        try {
          const parsed = new URL(apiBase);
          parsed.hostname = '127.0.0.1';
          baseCandidates.push(parsed.toString().replace(/\/$/, ''));
        } catch (err) {
          console.error('[auth] failed to parse API base for fallback', err);
        }
      }
      if (baseCandidates.length === 0) baseCandidates.push('http://127.0.0.1:8080');

      let lastError: unknown = null;
      for (const base of baseCandidates) {
        try {
          const url = `${base.replace(/\/$/, '')}/exchange?code=${encodeURIComponent(code)}`;
          const res = await fetch(url);
          if (res.ok) {
            const { token } = await res.json();
            if (token) {
              try {
                await storeSessionToken(token);
              } catch (err) {
                console.error('[auth] storeSessionToken failed', err);
                throw err;
              }
              console.info('[auth] exchange succeeded via', base);
              // Initial sync in the background — don't block navigation.
              runSync('initial', base);
              // New session (possibly a newly linked Google): refetch the user.
              mutate('/users/me');
              router.replace(takeReturnPath() ?? '/dashboard');
              return;
            }
            console.error('[auth] exchange response without token', base);
          } else {
            const body = await res.text().catch(() => '<no body>');
            console.error('[auth] exchange failed', base, res.status, body);
          }
        } catch (err) {
          console.error('[auth] exchange request error', base, err);
          lastError = err;
        }
      }

      if (lastError) {
        console.error('[auth] all exchange attempts failed', lastError);
      }
      // Notify the login page so it can re-enable the button.
      window.dispatchEvent(new CustomEvent('nexora:oauth-failed'));
      router.replace('/login');
    }

    function handleDeepLinkUrls(urls: string[]) {
      // A wall panel's setup QR, scanned with the phone's camera.
      const panel = urls.map(parsePanelLink).find(Boolean);
      if (panel) {
        router.push(`/devices/?add=${encodeURIComponent(panel)}`);
        return;
      }
      const url = urls.find((u) => u.startsWith('com.nexora.app://callback'));
      if (!url) return;
      const code = new URL(url).searchParams.get('code');
      if (code) handleCode(code);
    }

    // Mobile cold start: app was launched by the deep link intent — onOpenUrl
    // does not fire for this case; getCurrent() reads the launch intent directly.
    getCurrent().then((urls) => {
      if (urls) handleDeepLinkUrls(urls);
    }).catch(() => {});

    // Desktop dev: local HTTP callback server emits this event.
    const unlistenOAuth = listen<string>('oauth://callback', (e) => handleCode(e.payload));

    // Mobile warm start: app was already running; OS delivers the deep link via
    // onNewIntent (Android) / openURL (iOS), which emits deep-link://new-url.
    const unlistenDeepLink = onOpenUrl(handleDeepLinkUrls);

    return () => {
      window.clearInterval(syncTimer);
      window.removeEventListener(SIGNED_IN_EVENT, onSignedIn);
      runSyncRef.current = null;
      unlistenOAuth.then((fn) => fn());
      unlistenDeepLink.then((fn) => fn());
    };
  }, [router]);

  // next.config.js sets trailingSlash: true, so pathname can be '/login/' as
  // well as '/login' depending on how the route was reached — compare loosely.
  const normalizedPath = pathname?.replace(/\/+$/, '') || '/';
  const isPublicRoute = normalizedPath === '/login' || normalizedPath === '/signup' || normalizedPath === '/reset-password' || normalizedPath === '/invite' || normalizedPath === '/setup';
  return isPublicRoute ? null : <TauriSyncEventListener runSyncRef={runSyncRef} />;
}

function TauriSyncEventListener({ runSyncRef }: { runSyncRef: MutableRefObject<((label: string, base?: string) => void) | null> }) {
  const { user } = useGetUser();
  const { timestamps } = useMqtt(user?.id, user?.mqtt_secret, user?.mqtt_broker, user?.mqtt_port, user?.mqtt_tls, user?.mqtt_url, homeIdOf(user));
  const lastSyncEventRef = useRef(0);

  // Joined or left a shared home: keep the new home's rows locally, starting
  // from a full snapshot (sync_now keys its cursor by home).
  useEffect(() => {
    if (!user) return;
    const home = homeIdOf(user);
    if (rememberedHomeId(user.id) === home) return;
    rememberHomeId(user.id, home);
    runSyncRef.current?.('home-changed');
  }, [user, runSyncRef]);

  // The home-screen widget acts for whoever is signed in here. The token is
  // handed over on every sign-in too (mobileSession.ts); this covers sessions
  // from before the widget existed.
  const homeId = homeIdOf(user);
  const lan = lanKeysOf(user);
  const lanSecret = lan?.fallback ?? null;
  // By value: a fresh object on every render mustn't resend it.
  const lanKeysJson = JSON.stringify(lan?.devices ?? {});
  useEffect(() => {
    if (!homeId) return;
    const apiUrl = process.env.NEXT_PUBLIC_API_URL;
    if (apiUrl) void setWidgetAccount({ apiUrl, homeId, lanSecret, lanKeys: JSON.parse(lanKeysJson) });
    void getSessionToken().then(token => { if (token) void setWidgetToken(token); });
  }, [homeId, lanSecret, lanKeysJson]);

  // Leaving the app is when the widget comes into view: have it pick up what
  // was switched here (it otherwise refreshes only every half hour).
  useEffect(() => {
    if (!homeId) return;
    const onHidden = () => { if (document.visibilityState === 'hidden') void refreshWidget(); };
    document.addEventListener('visibilitychange', onHidden);
    return () => document.removeEventListener('visibilitychange', onHidden);
  }, [homeId]);

  useEffect(() => {
    if (!user) return;
    const eventTs = timestamps[`home/${homeIdOf(user)}/sync`];
    if (!eventTs || eventTs === lastSyncEventRef.current) return;
    lastSyncEventRef.current = eventTs;

    const timer = window.setTimeout(() => runSyncRef.current?.('mqtt-sync-event'), 300);
    return () => window.clearTimeout(timer);
  }, [timestamps, user?.id, runSyncRef]);

  return null;
}
