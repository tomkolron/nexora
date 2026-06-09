import axios from 'axios';
import useSWR, { mutate } from 'swr';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

export const api = axios.create({
  baseURL: API_BASE_URL,
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
});

// ── User ──────────────────────────────────────────────────────────────────────

export type User = {
  id: string;
  name: string;
  email: string;
  profile_picture: string | null;
  mqtt_secret: string;
};

export const useGetUser = () => {
  const { data, error, isLoading } = useSWR<User>(
    '/users/me',
    async (url: string) => {
      try {
        const res = await api.get(url);
        return res.data;
      } catch (err) {
        if (axios.isAxiosError(err) && err.response?.status === 401) {
          if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
            window.location.replace('/login');
          }
        }
        throw err;
      }
    }
  );
  return { user: data, error, isLoading };
};

// ── Devices ───────────────────────────────────────────────────────────────────

export const controlLed = async (state: 'ON' | 'OFF') => {
  const res = await api.post('/devices/led', { state });
  return res.data as { success: boolean; state: string };
};

// device_id -> state, e.g. { "test/led": "ON" }
export type DeviceStates = Record<string, string>;

export const getDeviceStates = async (): Promise<DeviceStates> => {
  const res = await api.get('/devices/state');
  return res.data;
};
