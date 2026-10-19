// App self-update: one shared state for the "update available" prompt and the
// Settings page. The Rust side (src-tauri/src/updater.rs) decides how an
// update gets installed — in-app on desktop bundles that can replace
// themselves, or a download the user installs (the sideloaded Android APK, a
// .deb) — and this module just drives it.

import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';

export type UpdateStatus = {
  currentVersion: string;
  latestVersion: string | null;
  available: boolean;
  install: 'inApp' | 'download';
  downloadUrl: string | null;
  notes: string | null;
};

export type UpdateState = {
  phase: 'idle' | 'checking' | 'installing' | 'error';
  currentVersion: string | null;
  status: UpdateStatus | null;
  error: string | null;
  /** Bytes downloaded / total while an in-app update installs. */
  progress: { downloaded: number; total: number | null } | null;
  lastChecked: number | null;
  /** Version the user chose "Later" for; the prompt stays hidden for it. */
  dismissedVersion: string | null;
  /** The last in-app install failed (`error` says why); the prompt offers Retry. */
  installFailed: boolean;
};

const DISMISSED_KEY = 'nexora.update.dismissed';
const AUTO_CHECK_KEY = 'nexora.update.autoCheck';
const FIRST_CHECK_DELAY_MS = 10_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const readStorage = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStorage = (key: string, value: string | null) => {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the preference just doesn't persist */
  }
};

let state: UpdateState = {
  phase: 'idle',
  currentVersion: null,
  status: null,
  error: null,
  progress: null,
  lastChecked: null,
  dismissedVersion: typeof window === 'undefined' ? null : readStorage(DISMISSED_KEY),
  installFailed: false,
};
const listeners = new Set<() => void>();

function setState(patch: Partial<UpdateState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useAppUpdate(): UpdateState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

/** Whether the non-intrusive prompt should show for the current state. */
export function shouldPrompt(s: UpdateState): boolean {
  // The user asked for this install: keep the card up to say it failed.
  if (s.phase === 'installing' || s.installFailed) return true;
  return Boolean(s.status?.available && s.status.latestVersion !== s.dismissedVersion);
}

export async function loadCurrentVersion(): Promise<void> {
  if (state.currentVersion) return;
  try {
    setState({ currentVersion: await getVersion() });
  } catch (e) {
    console.warn('[update] could not read the app version', e);
  }
}

let checking: Promise<void> | null = null;

/**
 * Ask the release server for a newer version. `silent` checks (the
 * background ones) don't surface errors — an offline launch is normal.
 */
export function checkForUpdates({ silent = false } = {}): Promise<void> {
  if (state.phase === 'installing') return Promise.resolve();
  if (checking) return checking;
  checking = (async () => {
    setState({ phase: 'checking', error: silent ? state.error : null });
    try {
      // The site to check is baked into the Rust side, not passed from here.
      const status = await invoke<UpdateStatus>('app_update_check');
      setState({
        phase: 'idle',
        status,
        currentVersion: status.currentVersion,
        error: null,
        installFailed: false,
        lastChecked: Date.now(),
      });
    } catch (e) {
      console.warn('[update] check failed', e);
      setState({ phase: silent ? 'idle' : 'error', error: silent ? null : String(e) });
    } finally {
      checking = null;
    }
  })();
  return checking;
}

/**
 * Install the update found by the last check: in-app it downloads, installs
 * and restarts (this promise never resolves on success); otherwise it opens
 * the download in the browser, where the user installs it.
 */
export async function installUpdate(): Promise<void> {
  const status = state.status;
  if (!status?.available || state.phase === 'installing') return;

  if (status.install === 'download') {
    if (!status.downloadUrl) return;
    try {
      await openUrl(status.downloadUrl);
    } catch (e) {
      setState({ phase: 'error', error: `Could not open the download: ${e}` });
    }
    return;
  }

  setState({ phase: 'installing', error: null, installFailed: false, progress: { downloaded: 0, total: null } });
  const unlisten = await listen<{ downloaded: number; total: number | null }>(
    'app-update://progress',
    (e) => setState({ progress: e.payload }),
  );
  try {
    await invoke('app_update_install');
  } catch (e) {
    console.error('[update] install failed', e);
    // Keep the prompt up with the reason; Retry re-checks first, since the
    // failed attempt used up the update the Rust side was holding.
    setState({ phase: 'error', error: String(e), progress: null, installFailed: true });
  } finally {
    unlisten();
  }
}

/** After a failed install: look again (the release may have changed), then install. */
export async function retryUpdate(): Promise<void> {
  await checkForUpdates();
  if (state.status?.available && state.phase !== 'error') await installUpdate();
}

/** "Later": hide the prompt until a newer version than this one appears. */
export function dismissUpdate() {
  const version = state.status?.latestVersion ?? null;
  writeStorage(DISMISSED_KEY, version);
  setState({ dismissedVersion: version, installFailed: false });
}

export function getAutoCheck(): boolean {
  return readStorage(AUTO_CHECK_KEY) !== '0';
}

export function setAutoCheck(on: boolean) {
  writeStorage(AUTO_CHECK_KEY, on ? '1' : '0');
}

/**
 * Background checks: shortly after launch, then every few hours. Skipped in
 * dev builds, whose version never matches a release. Returns a cleanup.
 */
export function startAutoCheck(): () => void {
  if (process.env.NODE_ENV !== 'production') return () => {};
  const run = () => {
    if (getAutoCheck()) void checkForUpdates({ silent: true });
  };
  const first = window.setTimeout(run, FIRST_CHECK_DELAY_MS);
  const interval = window.setInterval(run, CHECK_INTERVAL_MS);
  return () => {
    window.clearTimeout(first);
    window.clearInterval(interval);
  };
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
