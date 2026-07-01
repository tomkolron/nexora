// Tauri-native implementation of LocalMutationsAdapter.
// Writes directly to local SQLite (dirty=1), then fires push_dirty in the
// background so the server gets the change as soon as connectivity allows.

import { invoke } from '@tauri-apps/api/core';
import { configureMutations } from '@nexora/ui/lib/localMutations';
import type { LocalMutationsAdapter, CommandInput, CommandRecord } from '@nexora/ui/lib/localMutations';
import type { Template, TemplateComponent, ManagedDevice, CreateComponentInput } from '@nexora/ui/lib/api';
import { getSessionToken } from '@/lib/mobileSession';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, '');

async function pushDirtyBg() {
  const token = await getSessionToken();
  if (!token || !API_BASE) return;
  invoke('push_dirty', { apiBase: API_BASE, token }).catch((e) =>
    console.warn('[sync] push_dirty failed (will retry on next sync):', e)
  );
}

const tauriAdapter: LocalMutationsAdapter = {
  // ── Rooms ─────────────────────────────────────────────────────────────────

  async createTemplate(name): Promise<Template> {
    const id = crypto.randomUUID();
    // Get current max position so new room appears at the end.
    const rooms = await invoke<Array<{ position: number }>>('get_rooms');
    const position = rooms.length > 0 ? Math.max(...rooms.map((r) => r.position)) + 1 : 0;
    const token = await getSessionToken();
    // user_id comes from the JWT — parse it out (it's the sub claim).
    const userId = token ? parseUserId(token) : '';
    await invoke('local_upsert_room', { id, userId, name, position });
    pushDirtyBg();
    return { id, user_id: userId, name, created_at: new Date().toISOString(), position };
  },

  async updateTemplate(id, name): Promise<void> {
    const rooms = await invoke<Array<{ id: string; user_id: string; position: number }>>('get_rooms');
    const room = rooms.find((r) => r.id === id);
    if (!room) return;
    await invoke('local_upsert_room', { id, userId: room.user_id, name, position: room.position });
    pushDirtyBg();
  },

  async deleteTemplate(id): Promise<void> {
    // Deletes require connectivity — use the REST API directly.
    const { api } = await import('@nexora/ui/lib/api');
    await api.delete(`/templates/${id}`);
  },

  async reorderHome(ids): Promise<void> {
    // Filter out the "commands" sentinel — only room IDs go into local_reorder_rooms.
    const roomIds = ids.filter((id) => id !== 'commands');
    await invoke('local_reorder_rooms', { ids: roomIds });
    // Reorder also affects home_commands_position on the user — still needs the API.
    const { api } = await import('@nexora/ui/lib/api');
    api.put('/templates/reorder', { ids }).catch(() => {});
    pushDirtyBg();
  },

  // ── Components ─────────────────────────────────────────────────────────────

  async createComponent(templateId, input): Promise<TemplateComponent> {
    const id = crypto.randomUUID();
    await invoke('local_upsert_component', {
      id,
      roomId: templateId,
      componentType: input.component_type,
      label: input.label,
      topicSuffix: input.topic_suffix,
      cmdSuffix: input.cmd_suffix ?? null,
      config: input.config ?? '{}',
      gridX: input.grid_x ?? 0,
      gridY: input.grid_y ?? 0,
      gridW: input.grid_w ?? 2,
      gridH: input.grid_h ?? 2,
    });
    pushDirtyBg();
    return {
      id, template_id: templateId,
      component_type: input.component_type, label: input.label,
      topic_suffix: input.topic_suffix, cmd_suffix: input.cmd_suffix ?? null,
      config: input.config ?? '{}',
      grid_x: input.grid_x ?? 0, grid_y: input.grid_y ?? 0,
      grid_w: input.grid_w ?? 2, grid_h: input.grid_h ?? 2,
      created_at: new Date().toISOString(),
    };
  },

  async updateComponent(id, input): Promise<void> {
    await invoke('local_upsert_component', {
      id,
      roomId: (input as CreateComponentInput & { template_id?: string }).template_id ?? '',
      componentType: input.component_type,
      label: input.label,
      topicSuffix: input.topic_suffix,
      cmdSuffix: input.cmd_suffix ?? null,
      config: input.config ?? '{}',
      gridX: input.grid_x ?? 0,
      gridY: input.grid_y ?? 0,
      gridW: input.grid_w ?? 2,
      gridH: input.grid_h ?? 2,
    });
    pushDirtyBg();
  },

  async deleteComponent(id): Promise<void> {
    const { api } = await import('@nexora/ui/lib/api');
    await api.delete(`/components/${id}`);
  },

  // ── Devices ───────────────────────────────────────────────────────────────

  async createDevice(name, templateId): Promise<ManagedDevice> {
    const id = crypto.randomUUID();
    const token = await getSessionToken();
    const userId = token ? parseUserId(token) : '';
    await invoke('local_upsert_device', { id, userId, name, roomId: templateId ?? null });
    pushDirtyBg();
    return { id, user_id: userId, name, template_id: templateId ?? null, created_at: new Date().toISOString() };
  },

  async updateDevice(id, name, templateId): Promise<void> {
    const devices = await invoke<Array<{ id: string; user_id: string }>>('get_devices');
    const device = devices.find((d) => d.id === id);
    if (!device) return;
    await invoke('local_upsert_device', { id, userId: device.user_id, name, roomId: templateId ?? null });
    pushDirtyBg();
  },

  async deleteDevice(id): Promise<void> {
    const { api } = await import('@nexora/ui/lib/api');
    await api.delete(`/devices/${id}`);
  },

  async decommissionDevice(id): Promise<void> {
    const devices = await invoke<Array<{ id: string; user_id: string; name: string }>>('get_devices');
    const device = devices.find((d) => d.id === id);
    if (!device) return;
    await invoke('local_upsert_device', { id, userId: device.user_id, name: device.name, roomId: null });
    pushDirtyBg();
  },

  // ── Commands ──────────────────────────────────────────────────────────────

  async createCommand(input: CommandInput): Promise<CommandRecord> {
    const id = crypto.randomUUID();
    const token = await getSessionToken();
    const userId = token ? parseUserId(token) : '';
    await invoke('local_upsert_command', { id, userId, ...input });
    pushDirtyBg();
    return { id, user_id: userId, ...input };
  },

  async updateCommand(id, input: CommandInput): Promise<void> {
    const commands = await invoke<Array<{ id: string; user_id: string }>>('get_commands');
    const cmd = commands.find((c) => c.id === id);
    if (!cmd) return;
    await invoke('local_upsert_command', { id, userId: cmd.user_id, ...input });
    pushDirtyBg();
  },

  async deleteCommand(id): Promise<void> {
    const { api } = await import('@nexora/ui/lib/api');
    await api.delete(`/commands/${id}`);
  },
};

// Parse user ID from the JWT payload (it's stored as the `sub` claim).
function parseUserId(token: string): string {
  try {
    const payload = token.split('.')[1];
    if (!payload) return '';
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return json.sub ?? json.id ?? '';
  } catch {
    return '';
  }
}

export function setupTauriMutations() {
  configureMutations(tauriAdapter);
}
