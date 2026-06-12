import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';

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
