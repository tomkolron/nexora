'use client';

// Pluggable adapter for local-first mutations.
// The web frontend uses the default REST implementation (pass-through).
// The Tauri app provides a native implementation that writes to local SQLite
// first and pushes dirty records to the backend in the background.
//
// Call configureMutations() once at startup (from app/src/lib/localMutations.ts).

import type { CreateComponentInput, Template, TemplateComponent, ManagedDevice } from './api';

// Lazy import to avoid circular dependency with api.ts (which imports mutations).
const getApi = () => import('./api').then((m) => m.api);

export interface LocalMutationsAdapter {
  // Rooms
  listTemplates(): Promise<Template[]>;
  getTemplate(id: string): Promise<{ template: Template; components: TemplateComponent[] }>;
  createTemplate(name: string): Promise<Template>;
  updateTemplate(id: string, name: string): Promise<void>;
  deleteTemplate(id: string): Promise<void>;
  reorderHome(ids: string[]): Promise<void>;

  // Components
  createComponent(templateId: string, input: CreateComponentInput): Promise<TemplateComponent>;
  updateComponent(id: string, input: CreateComponentInput): Promise<void>;
  deleteComponent(id: string): Promise<void>;

  // Devices
  listDevices(): Promise<ManagedDevice[]>;
  createDevice(name: string, templateId?: string | null): Promise<ManagedDevice>;
  updateDevice(id: string, name: string, templateId?: string | null): Promise<void>;
  /** Deleting or decommissioning a device always goes to the server (it has
   *  to tell the device to wipe itself and go back into setup mode), so these
   *  need a connection, also on local-first clients. */
  deleteDevice(id: string): Promise<void>;
  decommissionDevice(id: string): Promise<void>;

  /** Waits until every local change is on the server, and throws if it can't
   *  get them there. Call before asking the server to act on what it has
   *  (sending a device its settings), or it acts on the previous version. */
  flush(): Promise<void>;

  // Commands
  listCommands(): Promise<CommandRecord[]>;
  createCommand(input: CommandInput): Promise<CommandRecord>;
  updateCommand(id: string, input: CommandInput): Promise<void>;
  deleteCommand(id: string): Promise<void>;
}

export interface CommandInput {
  name: string;
  icon: string;
  color: string;
  actions: Record<string, unknown>;
  show_on_home: boolean;
}

export interface CommandRecord {
  id: string;
  user_id: string;
  name: string;
  icon: string;
  color: string;
  actions: Record<string, unknown>;
  show_on_home: boolean;
  created_at?: string;
}

// ── Default REST adapter (web) ────────────────────────────────────────────────

const restAdapter: LocalMutationsAdapter = {
  async listTemplates() {
    const api = await getApi();
    const res = await api.get('/templates');
    return res.data;
  },
  async getTemplate(id) {
    const api = await getApi();
    const res = await api.get(`/templates/${id}`);
    return res.data;
  },
  async createTemplate(name) {
    const api = await getApi();
    const res = await api.post('/templates', { name });
    return res.data;
  },
  async updateTemplate(id, name) {
    const api = await getApi();
    await api.put(`/templates/${id}`, { name });
  },
  async deleteTemplate(id) {
    const api = await getApi();
    await api.delete(`/templates/${id}`);
  },
  async reorderHome(ids) {
    const api = await getApi();
    await api.put('/templates/reorder', { ids });
  },
  async createComponent(templateId, input) {
    const api = await getApi();
    const res = await api.post(`/templates/${templateId}/components`, input);
    return res.data;
  },
  async updateComponent(id, input) {
    const api = await getApi();
    await api.put(`/components/${id}`, { config: '{}', ...input });
  },
  async deleteComponent(id) {
    const api = await getApi();
    await api.delete(`/components/${id}`);
  },
  async listDevices() {
    const api = await getApi();
    const res = await api.get('/devices');
    return res.data;
  },
  async createDevice(name, templateId) {
    const api = await getApi();
    const res = await api.post('/devices', { name, template_id: templateId ?? null });
    return res.data;
  },
  async updateDevice(id, name, templateId) {
    const api = await getApi();
    await api.put(`/devices/${id}`, { name, template_id: templateId ?? null });
  },
  async deleteDevice(id) {
    const api = await getApi();
    await api.delete(`/devices/${id}`);
  },
  async decommissionDevice(id) {
    const api = await getApi();
    await api.post(`/devices/${id}/decommission`);
  },
  async listCommands() {
    const api = await getApi();
    const res = await api.get('/commands');
    return res.data;
  },
  async createCommand(input) {
    const api = await getApi();
    const res = await api.post('/commands', input);
    return res.data;
  },
  async updateCommand(id, input) {
    const api = await getApi();
    await api.put(`/commands/${id}`, input);
  },
  async deleteCommand(id) {
    const api = await getApi();
    await api.delete(`/commands/${id}`);
  },
  async flush() {
    // Every change already went straight to the server.
  },
};

let _adapter: LocalMutationsAdapter = restAdapter;

export function configureMutations(adapter: LocalMutationsAdapter) {
  _adapter = adapter;
}

export const mutations: LocalMutationsAdapter = new Proxy({} as LocalMutationsAdapter, {
  get(_target, prop: string) {
    return (...args: unknown[]) => (_adapter as unknown as Record<string, (...a: unknown[]) => unknown>)[prop](...args);
  },
});
