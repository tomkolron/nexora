// This device's IP on the home Wi-Fi (Tauri side: plugins::lan::lan_local_ip).
// Null off Wi-Fi, or where the platform can't tell.
import { invoke } from '@tauri-apps/api/core';

export async function localLanIp(): Promise<string | null> {
  try {
    return (await invoke<string | null>('lan_local_ip')) ?? null;
  } catch {
    return null;
  }
}
