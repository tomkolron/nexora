'use client';

import axios from 'axios';
import useSWR from 'swr';
import { isNative, getSessionToken } from '@/lib/mobileSession';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

export const api = axios.create({
  baseURL: API_BASE_URL,
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
});

// On native, inject the stored Bearer token instead of relying on cookies
api.interceptors.request.use(async (config: import('axios').InternalAxiosRequestConfig) => {
  if (isNative()) {
    const token = await getSessionToken();
    if (token) config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// ── User ──────────────────────────────────────────────────────────────────────

export type User = {
  id: string;
  name: string;
  email: string;
  profile_picture: string | null;
  mqtt_secret: string;
  /** Index of the "Custom commands" block in the home layout (among rooms). */
  home_commands_position: number;
  mqtt_broker: string;
  mqtt_port: number;
  mqtt_tls: boolean;
  mqtt_url?: string;
};

export const useGetUser = () => {
  const { data, error, isLoading } = useSWR<User>(
    '/users/me',
    async (url: string) => {
      try {
        const res = await api.get(url);
        return res.data;
      } catch (err: unknown) {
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

// ── Legacy device states ──────────────────────────────────────────────────────

export type DeviceStates = Record<string, string>;

export const getDeviceStates = async (): Promise<DeviceStates> => {
  const res = await api.get('/devices/state');
  return res.data;
};

export const controlLed = async (state: 'ON' | 'OFF') => {
  const res = await api.post('/devices/led', { state });
  return res.data as { success: boolean; state: string };
};

// ── Templates ─────────────────────────────────────────────────────────────────

export type Template = {
  id: string;
  user_id: string;
  name: string;
  created_at: string;
  position: number;
};

export type ComponentType = 'toggle' | 'gauge' | 'sensor' | 'ac' | 'tv';

export type TemplateComponent = {
  id: string;
  template_id: string;
  component_type: ComponentType;
  label: string;
  topic_suffix: string;
  cmd_suffix: string | null;
  config: string;
  grid_x: number;
  grid_y: number;
  grid_w: number;
  grid_h: number;
  created_at: string;
};

export type TemplateWithComponents = {
  template: Template;
  components: TemplateComponent[];
};

export const listTemplates = async (): Promise<Template[]> => {
  const res = await api.get('/templates');
  return res.data;
};

export const createTemplate = async (name: string): Promise<Template> => {
  const res = await api.post('/templates', { name });
  return res.data;
};

export const getTemplate = async (id: string): Promise<TemplateWithComponents> => {
  const res = await api.get(`/templates/${id}`);
  return res.data;
};

export const updateTemplate = async (id: string, name: string) => {
  await api.put(`/templates/${id}`, { name });
};

export const deleteTemplate = async (id: string) => {
  await api.delete(`/templates/${id}`);
};

/**
 * Persist a new home-screen order. `ids` is the ordered list of home items:
 * template ids plus an optional `"commands"` sentinel for the custom-commands block.
 */
export const reorderHome = async (ids: string[]) => {
  await api.put('/templates/reorder', { ids });
};

export type CreateComponentInput = {
  component_type: ComponentType;
  label: string;
  topic_suffix: string;
  cmd_suffix?: string;
  config?: string;
  grid_x?: number;
  grid_y?: number;
  grid_w?: number;
  grid_h?: number;
};

export const createComponent = async (templateId: string, input: CreateComponentInput): Promise<TemplateComponent> => {
  const res = await api.post(`/templates/${templateId}/components`, input);
  return res.data;
};

export const updateComponent = async (
  id: string,
  input: { component_type: ComponentType; label: string; topic_suffix: string; cmd_suffix?: string; config?: string; grid_x: number; grid_y: number; grid_w: number; grid_h: number }
): Promise<void> => {
  await api.put(`/components/${id}`, { config: '{}', ...input });
};

export const deleteComponent = async (id: string) => {
  await api.delete(`/components/${id}`);
};

// ── Managed devices ───────────────────────────────────────────────────────────

export type ManagedDevice = {
  id: string;
  user_id: string;
  template_id: string | null;
  name: string;
  created_at: string;
};

export type DeviceDashboard = {
  device: ManagedDevice;
  template: Template;
  components: TemplateComponent[];
  states: Record<string, string>;
};

export const listDevices = async (): Promise<ManagedDevice[]> => {
  const res = await api.get('/devices');
  return res.data;
};

export const createDevice = async (name: string, template_id?: string | null): Promise<ManagedDevice> => {
  const res = await api.post('/devices', { name, template_id: template_id ?? null });
  return res.data;
};

export const getDeviceDashboard = async (id: string): Promise<DeviceDashboard> => {
  const res = await api.get(`/devices/${id}`);
  return res.data;
};

export const updateDevice = async (id: string, name: string, template_id?: string | null) => {
  await api.put(`/devices/${id}`, { name, template_id: template_id ?? null });
};

export const decommissionDevice = async (id: string) => {
  await api.post(`/devices/${id}/decommission`);
};

export const deleteDevice = async (id: string) => {
  await api.delete(`/devices/${id}`);
};

export type SensorReading = {
  id: number;
  user_id: string;
  device_id: string;
  topic: string;
  value: number;
  recorded_at: string;
};

export const getDeviceReadings = async (deviceId: string, topic: string, since: string): Promise<SensorReading[]> => {
  const res = await api.get(`/devices/${deviceId}/readings`, { params: { topic, since } });
  return res.data;
};

// ── Integrations ──────────────────────────────────────────────────────────────

export type Integration = {
  id: string;
  user_id: string;
  kind: string;
  name: string;
  config: string;
  status: 'pending' | 'connected' | 'error';
  error: string | null;
  created_at: string;
};

export type IntegrationDevice = {
  id: string;
  integration_id: string;
  external_id: string;
  name: string;
  device_type: string;
  state: string | null;
  updated_at: string | null;
  room_id: string | null;
};

export type IntegrationPlugin = {
  id: string;
  name: string;
  description: string;
  credentials_fields: {
    key: string;
    label: string;
    secret: boolean;
    placeholder: string;
    required: boolean;
  }[];
};

export const listIntegrationPlugins = async (): Promise<IntegrationPlugin[]> => {
  const res = await api.get('/integrations/plugins');
  return res.data;
};

export const listIntegrations = async (): Promise<Integration[]> => {
  const res = await api.get('/integrations');
  return res.data;
};

export const createIntegration = async (body: {
  kind: string; name: string; config: Record<string, string>;
}): Promise<{ id: string }> => {
  const res = await api.post('/integrations', body);
  return res.data;
};

export const deleteIntegration = async (id: string): Promise<void> => {
  await api.delete(`/integrations/${id}`);
};

export const listIntegrationDevices = async (id: string): Promise<IntegrationDevice[]> => {
  const res = await api.get(`/integrations/${id}/devices`);
  return res.data;
};

export const listAllIntegrationDevices = async (): Promise<IntegrationDevice[]> => {
  const res = await api.get('/integrations/all-devices');
  return res.data;
};

export const listRoomIntegrationDevices = async (roomId: string): Promise<IntegrationDevice[]> => {
  const res = await api.get(`/rooms/${roomId}/integration-devices`);
  return res.data;
};

export const assignIntegrationDeviceRoom = async (
  integrationId: string,
  externalId: string,
  roomId: string | null,
): Promise<void> => {
  await api.put(`/integrations/${integrationId}/devices/${externalId}/room`, { room_id: roomId });
};

export const syncIntegration = async (id: string): Promise<IntegrationDevice[]> => {
  const res = await api.post(`/integrations/${id}/sync`);
  return res.data;
};

export const sendIntegrationDeviceCommand = async (
  integrationId: string,
  externalId: string,
  command: string,
  params?: Record<string, unknown>,
): Promise<void> => {
  await api.post(`/integrations/${integrationId}/devices/${externalId}/command`, { command, params });
};

export const reorderIntegrationDevices = async (roomId: string, ids: string[]): Promise<void> => {
  await api.put(`/rooms/${roomId}/integration-devices/order`, { ids });
};

// ── OTA ───────────────────────────────────────────────────────────────────────

export type FirmwareBuild = {
  build_id: string;
  version: string;
  sha256: string | null;
  size: number | null;
  components: { type: string; key: string; pin: number }[];
};

/** Generate the firmware from the device's component config and compile it.
 *  wifi_ssid/wifi_pass may be omitted when bleProv is true — the device will
 *  enter BLE provisioning mode on first boot to receive credentials wirelessly. */
export const buildFirmware = async (
  deviceId: string,
  input: { wifi_ssid?: string; wifi_pass?: string; version?: string },
): Promise<FirmwareBuild> => {
  const res = await api.post(`/devices/${deviceId}/ota/build`, input);
  return res.data;
};

/** Upload a pre-built .bin as a build (no server-side compiler needed). */
export const uploadFirmware = async (
  deviceId: string,
  file: File,
  version?: string,
): Promise<FirmwareBuild> => {
  const qs = version ? `?version=${encodeURIComponent(version)}` : '';
  const res = await api.post(`/devices/${deviceId}/ota/upload${qs}`, file, {
    headers: { 'Content-Type': 'application/octet-stream' },
  });
  return res.data;
};

/** Push a build to the device over the air (defaults to the latest build). */
export const triggerOta = async (deviceId: string, buildId?: string) => {
  const res = await api.post(`/devices/${deviceId}/ota`, { build_id: buildId });
  return res.data as { ok: boolean; version: string; url: string };
};
