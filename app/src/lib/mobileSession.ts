// Tauri desktop app session — uses localStorage (backed by webview data dir).
// Configures the shared @nexora/ui session adapter on first import.

import { configureSession } from '@nexora/ui';

const TOKEN_KEY = 'nexora_session_token';
const WIFI_SSID_KEY = 'nexora_prov_ssid';
const WIFI_PASS_KEY = 'nexora_prov_pass';

export const isNative = () => true;

export async function storeSessionToken(token: string): Promise<void> {
  localStorage.setItem(TOKEN_KEY, token);
}

export async function getSessionToken(): Promise<string | null> {
  return localStorage.getItem(TOKEN_KEY);
}

export async function clearSessionToken(): Promise<void> {
  localStorage.removeItem(TOKEN_KEY);
}

export async function saveProvWifi(ssid: string, pass: string): Promise<void> {
  localStorage.setItem(WIFI_SSID_KEY, ssid);
  localStorage.setItem(WIFI_PASS_KEY, pass);
}

export async function loadProvWifi(): Promise<{ ssid: string; pass: string }> {
  return {
    ssid: localStorage.getItem(WIFI_SSID_KEY) ?? '',
    pass: localStorage.getItem(WIFI_PASS_KEY) ?? '',
  };
}

// Wire up the shared adapter so @nexora/ui/lib/api and @nexora/ui/components/LogoutButton work.
configureSession({ isNative, storeSessionToken, getSessionToken, clearSessionToken });
