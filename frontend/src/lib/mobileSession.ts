// Capacitor mobile/web session — uses @capacitor/preferences on native, cookies on web.
// Configures the shared @nexora/ui session adapter on first import.

import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { configureSession } from '@nexora/ui';

const KEY = 'session_token';

export const isNative = () => Capacitor.isNativePlatform();

export async function storeSessionToken(token: string) {
  await Preferences.set({ key: KEY, value: token });
}

export async function getSessionToken(): Promise<string | null> {
  const { value } = await Preferences.get({ key: KEY });
  return value;
}

export async function clearSessionToken() {
  await Preferences.remove({ key: KEY });
}

// Wire up the shared adapter so @nexora/ui/lib/api and @nexora/ui/components/LogoutButton work.
configureSession({ isNative, storeSessionToken, getSessionToken, clearSessionToken });
