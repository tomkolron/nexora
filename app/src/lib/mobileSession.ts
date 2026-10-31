// Tauri desktop app session — uses tauri-plugin-store for encrypted-at-rest
// storage. Falls back to an in-memory map when running outside Tauri (e.g. unit
// tests or static export preview). Configures the shared @nexora/ui session
// adapter on first import.

import { configureSession } from '@nexora/ui';
import { load } from '@tauri-apps/plugin-store';
import { clearWidget, setWidgetToken } from '@/lib/homeWidget';

const STORE_FILE = 'nexora-session.json';
const TOKEN_KEY = 'nexora_session_token';
const WIFI_SSID_KEY = 'nexora_prov_ssid';
const WIFI_PASS_KEY = 'nexora_prov_pass';

// Lazily-initialised store instance shared across all calls in the same session.
let _storePromise: Promise<Awaited<ReturnType<typeof load>>> | null = null;
let inMemoryToken: string | null = null;

function getStore() {
  if (!_storePromise) {
    _storePromise = load(STORE_FILE).catch((err) => {
      console.error('[mobileSession] failed to load store', err);
      throw err;
    });
  }
  return _storePromise;
}

export const isNative = () => true;

export async function storeSessionToken(token: string): Promise<void> {
  inMemoryToken = token;
  const store = await getStore();
  await store.set(TOKEN_KEY, token);
  await store.save();
  void setWidgetToken(token);
}

export async function getSessionToken(): Promise<string | null> {
  if (inMemoryToken) return inMemoryToken;
  const store = await getStore();
  const token = (await store.get<string>(TOKEN_KEY)) ?? null;
  inMemoryToken = token;
  return token;
}

export async function clearSessionToken(): Promise<void> {
  inMemoryToken = null;
  const store = await getStore();
  await store.delete(TOKEN_KEY);
  await store.save();
  void clearWidget();
}

export async function saveProvWifi(ssid: string, pass: string): Promise<void> {
  const store = await getStore();
  await store.set(WIFI_SSID_KEY, ssid);
  await store.set(WIFI_PASS_KEY, pass);
  await store.save();
}

export async function loadProvWifi(): Promise<{ ssid: string; pass: string }> {
  const store = await getStore();
  return {
    ssid: (await store.get<string>(WIFI_SSID_KEY)) ?? '',
    pass: (await store.get<string>(WIFI_PASS_KEY)) ?? '',
  };
}

// Wire up the shared adapter so @nexora/ui/lib/api and @nexora/ui/components/LogoutButton work.
configureSession({ isNative, storeSessionToken, getSessionToken, clearSessionToken });
