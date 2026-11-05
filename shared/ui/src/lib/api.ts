'use client';

import axios from 'axios';
import useSWR, { mutate as globalMutate } from 'swr';
import { isNative, getSessionToken } from '@/lib/mobileSession';
import { mutations } from './localMutations';
import type { HomeInfo } from './home';
import { isPublicPath } from './publicPaths';

export { isPublicPath };

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

export const api = axios.create({
  baseURL: API_BASE_URL,
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
});

// On native, inject the stored Bearer token instead of relying on cookies.
// Native requests also go without credentials: otherwise the webview would
// store the session cookie sign-in responses set, which native sign-out
// can't clear (it's httpOnly).
api.interceptors.request.use(async (config: import('axios').InternalAxiosRequestConfig) => {
  config.withCredentials = !isNative();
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
  /** Runs Nexora itself (NEXORA_APP_ADMINS): sees the factory panel. */
  app_admin?: boolean;
  mqtt_secret: string;
  /** Index of the "Custom commands" block in the home layout (among rooms). */
  home_commands_position: number;
  /** Rooms hidden from the home page (missing from older servers). */
  hidden_room_ids?: string[];
  mqtt_broker: string;
  mqtt_port: number;
  mqtt_tls: boolean;
  mqtt_url?: string;
  /** Naive UTC timestamp (no zone suffix) of account creation. */
  created_at: string;
  /** How this account can sign in. */
  auth_methods: { google: boolean; password: boolean };
  /** The home this account uses (missing from older servers: its own). See lib/home. */
  home?: HomeInfo;
};

export const useGetUser = () => {
  const { data, error, isLoading } = useSWR<User>(
    '/users/me',
    async (url: string) => {
      try {
        const res = await api.get(url);
        return res.data;
      } catch (err: unknown) {
        if (axios.isAxiosError(err) && err.response?.status === 401
          && typeof window !== 'undefined' && !isPublicPath(window.location.pathname)) {
          window.location.replace('/login');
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

// ── Templates ─────────────────────────────────────────────────────────────────

export type Template = {
  id: string;
  user_id: string;
  name: string;
  created_at: string;
  position: number;
};

export type ComponentType = 'toggle' | 'gauge' | 'sensor' | 'ac' | 'tv' | 'rgb' | 'dimmer';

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
  return mutations.listTemplates();
};

export const createTemplate = async (name: string): Promise<Template> =>
  mutations.createTemplate(name);

export const getTemplate = async (id: string): Promise<TemplateWithComponents> => {
  return mutations.getTemplate(id);
};

export const updateTemplate = async (id: string, name: string) =>
  mutations.updateTemplate(id, name);

export const deleteTemplate = async (id: string) =>
  mutations.deleteTemplate(id);

/** Hide a room from the home page, or show it again. Updates the cached user. */
export const setRoomHidden = async (id: string, hidden: boolean): Promise<string[]> => {
  const ids: string[] = (await api.put(`/templates/${id}/hidden`, { hidden })).data.hidden_room_ids;
  await globalMutate('/users/me', (u: User | undefined) => (u ? { ...u, hidden_room_ids: ids } : u), { revalidate: false });
  return ids;
};

/**
 * Persist a new home-screen order. `ids` is the ordered list of home items:
 * template ids plus an optional `"commands"` sentinel for the custom-commands block.
 */
export const reorderHome = async (ids: string[]) =>
  mutations.reorderHome(ids);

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

export const createComponent = async (templateId: string, input: CreateComponentInput): Promise<TemplateComponent> =>
  mutations.createComponent(templateId, input);

export const updateComponent = async (
  id: string,
  input: { component_type: ComponentType; label: string; topic_suffix: string; cmd_suffix?: string; config?: string; grid_x: number; grid_y: number; grid_w: number; grid_h: number }
): Promise<void> => mutations.updateComponent(id, input as CreateComponentInput);

export const deleteComponent = async (id: string) =>
  mutations.deleteComponent(id);

// ── Managed devices ───────────────────────────────────────────────────────────

export type ManagedDevice = {
  id: string;
  user_id: string;
  template_id: string | null;
  name: string;
  created_at: string;
};

/** Device id a component's config explicitly pins it to, or null when unassigned. */
export const componentDeviceId = (c: Pick<TemplateComponent, 'config'>): string | null => {
  try {
    const cfg = JSON.parse(c.config) as Record<string, unknown>;
    return typeof cfg.deviceId === 'string' && cfg.deviceId ? cfg.deviceId : null;
  } catch {
    return null;
  }
};

/** Room devices oldest-first. Index 0 is the default firmware target — components
 *  without an explicit deviceId build into it (must match the backend's rule). */
export const sortRoomDevices = (devices: ManagedDevice[]): ManagedDevice[] =>
  [...devices].sort((a, b) => a.created_at.localeCompare(b.created_at));

/** Device a component belongs to: its pinned device when that device is still in
 *  the room, otherwise the room's default (oldest) device. */
export const resolveComponentDevice = (
  c: Pick<TemplateComponent, 'config'>,
  roomDevices: ManagedDevice[],
): ManagedDevice | null => {
  const pinned = componentDeviceId(c);
  if (pinned) {
    const dev = roomDevices.find(d => d.id === pinned);
    if (dev) return dev;
  }
  return roomDevices[0] ?? null;
};

export type DeviceDashboard = {
  device: ManagedDevice;
  template: Template;
  components: TemplateComponent[];
  states: Record<string, string>;
};

export const listDevices = async (): Promise<ManagedDevice[]> => {
  return mutations.listDevices();
};

export const createDevice = async (name: string, template_id?: string | null): Promise<ManagedDevice> =>
  mutations.createDevice(name, template_id);

export const getDeviceDashboard = async (id: string): Promise<DeviceDashboard> => {
  const res = await api.get(`/devices/${id}`);
  return res.data;
};

export const updateDevice = async (id: string, name: string, template_id?: string | null) =>
  mutations.updateDevice(id, name, template_id);

export const decommissionDevice = async (id: string) =>
  mutations.decommissionDevice(id);

export const deleteDevice = async (id: string) =>
  mutations.deleteDevice(id);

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

/** As listed by the backend — credentials are never sent back to the client. */
export type Integration = {
  id: string;
  kind: string;
  name: string;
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
  /** False when the integration runner lacks this plugin's library; it can't be connected. */
  available?: boolean;
  unavailable_reason?: string | null;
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

/** Credentials are validated before saving; devices are discovered right away,
 *  and `status`/`error` say whether that first discovery worked. */
export const createIntegration = async (body: {
  kind: string; name: string; config: Record<string, string>;
}): Promise<{ id: string; status: Integration['status']; error: string | null; device_count: number }> => {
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
 *  With `deploy`, the backend pushes it over the air as soon as it compiles.
 *  wifi_ssid/wifi_pass may be omitted when bleProv is true — the device will
 *  enter BLE provisioning mode on first boot to receive credentials wirelessly. */
export const buildFirmware = async (
  deviceId: string,
  input: { wifi_ssid?: string; wifi_pass?: string; version?: string; deploy?: boolean },
): Promise<FirmwareBuild> => {
  // The server builds from what it has: a component edit still waiting to
  // sync would go out on the next update instead of this one.
  await mutations.flush();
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

// ── Editable firmware source + boards ─────────────────────────────────────────

export type DeviceSketch = {
  /** Full Arduino .ino with `nexora:managed` region sentinels. */
  source: string;
  /** PlatformIO board-profile id (see listBoards). */
  board: string;
  /** 'managed' = generator maintains regions | 'custom' = user owns whole file. */
  mode: 'managed' | 'custom';
  /** Ids of the managed regions in `source` (used to mark them read-only). */
  managed_regions: string[];
};

export type BoardInfo = {
  id: string;
  label: string;
  chip: string;
  usbNative: boolean;
  defaultLedPin: number;
};

/** Fetch a device's editable firmware source (server seeds one on first read). */
export const getSketch = async (deviceId: string): Promise<DeviceSketch> => {
  const res = await api.get(`/devices/${deviceId}/sketch`);
  return res.data;
};

/** Save user-edited source (rejected if managed-region sentinels are unbalanced). */
export const saveSketch = async (deviceId: string, source: string): Promise<void> => {
  await api.put(`/devices/${deviceId}/sketch`, { source });
};

/** Merge current component regions into the stored source without saving.
 *  `kept`: managed regions left as the user hand-edited them (not regenerated). */
export const mergeSketchPreview = async (
  deviceId: string,
): Promise<{ source: string; changed: boolean; kept?: string[] }> => {
  const res = await api.post(`/devices/${deviceId}/sketch/merge-preview`, {});
  return res.data;
};

/** Set the device's board and/or merge mode. */
export const setSketchSettings = async (
  deviceId: string,
  settings: { board?: string; mode?: 'managed' | 'custom' },
): Promise<void> => {
  await api.post(`/devices/${deviceId}/sketch/settings`, settings);
};

/** The supported board registry for UI selectors. */
export const listBoards = async (): Promise<{ default: string; boards: BoardInfo[] }> => {
  const res = await api.get(`/boards`);
  return res.data;
};
