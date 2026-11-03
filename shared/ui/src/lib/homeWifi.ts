// The home's saved Wi-Fi (backend/src/homes/wifi.rs), so setting up its next
// device needs no typing. The server keeps it encrypted; owners and admins only.
import { api } from '@/lib/api';

export type HomeWifi = { ssid: string; pass: string };

/** The saved network, and whether this server can save one at all. Never
 *  throws: anything going wrong reads as "nothing saved, can't save". */
export async function getHomeWifi(): Promise<{ wifi: HomeWifi | null; canSave: boolean }> {
  try {
    const { data } = await api.get<{ wifi: HomeWifi | null; can_save: boolean }>('/home/wifi');
    return { wifi: data.wifi, canSave: data.can_save };
  } catch {
    return { wifi: null, canSave: false };
  }
}

export async function saveHomeWifi(wifi: HomeWifi): Promise<void> {
  await api.put('/home/wifi', wifi);
}

export async function forgetHomeWifi(): Promise<void> {
  await api.delete('/home/wifi');
}
