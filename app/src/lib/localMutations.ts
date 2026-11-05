// Tauri-native implementation of LocalMutationsAdapter.
// Writes directly to local SQLite (dirty=1), then fires push_dirty in the
// background so the server gets the change as soon as connectivity allows.

import { invoke } from '@tauri-apps/api/core';
import { configureMutations } from '@nexora/ui/lib/localMutations';
import type { LocalMutationsAdapter, CommandInput, CommandRecord } from '@nexora/ui/lib/localMutations';
import type { Template, TemplateComponent, ManagedDevice, CreateComponentInput } from '@nexora/ui/lib/api';
import { getSessionToken } from '@/lib/mobileSession';
import { rememberedHomeId } from '@nexora/ui/lib/home';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, '');

/** Sends local changes to the server now; throws if they didn't get there. */
async function pushDirty(): Promise<void> {
  const token = await getSessionToken();
  if (!token || !API_BASE) return;
  try {
    await invoke('push_dirty', { apiBase: API_BASE, token, homeId: await currentHomeId() });
  } catch (e) {
    throw new Error(`Your latest changes haven't reached the server yet (${e}). Check the connection and try again.`);
  }
}

function pushDirtyBg() {
  pushDirty().catch((e) => console.warn('[sync] push_dirty failed (will retry on next sync):', e));
}

/** Whose rows the local database holds: the account's home (see lib/home). */
export async function currentHomeId(): Promise<string> {
  const token = await getSessionToken();
  return token ? rememberedHomeId(parseUserId(token)) : '';
}

const tauriAdapter: LocalMutationsAdapter = {
  // ── Rooms ─────────────────────────────────────────────────────────────────

  async listTemplates(): Promise<Template[]> {
    const userId = await currentHomeId();
    const rooms = await invoke<Array<{ id: string; user_id: string; name: string; position: number }>>('get_rooms', { userId });
    return rooms.map((room) => ({ ...room, created_at: '' }));
  },

  async getTemplate(id): Promise<{ template: Template; components: TemplateComponent[] }> {
    const [room, components] = await invoke<[
      { id: string; user_id: string; name: string; position: number },
      Array<{
        id: string;
        room_id: string;
        component_type: TemplateComponent['component_type'];
        label: string;
        topic_suffix: string;
        cmd_suffix: string | null;
        config: string;
        grid_x: number;
        grid_y: number;
        grid_w: number;
        grid_h: number;
      }>
    ]>('get_room_with_components', { roomId: id, userId: await currentHomeId() });

    return {
      template: { ...room, created_at: '' },
      components: components.map((component) => ({
        id: component.id,
        template_id: component.room_id,
        component_type: component.component_type,
        label: component.label,
        topic_suffix: component.topic_suffix,
        cmd_suffix: component.cmd_suffix,
        config: component.config,
        grid_x: component.grid_x,
        grid_y: component.grid_y,
        grid_w: component.grid_w,
        grid_h: component.grid_h,
        created_at: '',
      })),
    };
  },

  async createTemplate(name): Promise<Template> {
    const id = crypto.randomUUID();
    // Get current max position so new room appears at the end.
    const userId = await currentHomeId();
    const rooms = await invoke<Array<{ position: number }>>('get_rooms', { userId });
    const position = rooms.length > 0 ? Math.max(...rooms.map((r) => r.position)) + 1 : 0;
    await invoke('local_upsert_room', { id, userId, name, position });
    pushDirtyBg();
    return { id, user_id: userId, name, created_at: new Date().toISOString(), position };
  },

  async updateTemplate(id, name): Promise<void> {
    const rooms = await invoke<Array<{ id: string; user_id: string; position: number }>>('get_rooms', { userId: await currentHomeId() });
    const room = rooms.find((r) => r.id === id);
    if (!room) return;
    await invoke('local_upsert_room', { id, userId: room.user_id, name, position: room.position });
    pushDirtyBg();
  },

  async deleteTemplate(id): Promise<void> {
    await invoke('local_delete_room', { id, userId: await currentHomeId() });
    pushDirtyBg();
  },

  async reorderHome(ids): Promise<void> {
    // Filter out the "commands" sentinel — only room IDs go into local_reorder_rooms.
    const roomIds = ids.filter((id) => id !== 'commands');
    await invoke('local_reorder_rooms', { ids: roomIds, userId: await currentHomeId() });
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
    const userId = await currentHomeId();
    const rooms = await invoke<Array<{ id: string }>>('get_rooms', { userId });
    let roomId = '';
    for (const room of rooms) {
      const [, components] = await invoke<[
        { id: string },
        Array<{ id: string; room_id: string }>
      ]>('get_room_with_components', { roomId: room.id, userId });
      const existing = components.find(component => component.id === id);
      if (existing) {
        roomId = existing.room_id;
        break;
      }
    }
    if (!roomId) return;
    await invoke('local_upsert_component', {
      id,
      roomId,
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
    await invoke('local_delete_component', { id, userId: await currentHomeId() });
    pushDirtyBg();
  },

  // ── Devices ───────────────────────────────────────────────────────────────

  async listDevices(): Promise<ManagedDevice[]> {
    const devices = await invoke<Array<{ id: string; user_id: string; room_id: string | null; name: string }>>('get_devices', { userId: await currentHomeId() });
    return devices.map((device) => ({
      id: device.id,
      user_id: device.user_id,
      template_id: device.room_id,
      name: device.name,
      created_at: '',
    }));
  },

  async createDevice(name, templateId): Promise<ManagedDevice> {
    const id = crypto.randomUUID();
    const userId = await currentHomeId();
    await invoke('local_upsert_device', { id, userId, name, roomId: templateId ?? null });
    pushDirtyBg();
    return { id, user_id: userId, name, template_id: templateId ?? null, created_at: new Date().toISOString() };
  },

  async updateDevice(id, name, templateId): Promise<void> {
    const devices = await invoke<Array<{ id: string; user_id: string }>>('get_devices', { userId: await currentHomeId() });
    const device = devices.find((d) => d.id === id);
    if (!device) return;
    await invoke('local_upsert_device', { id, userId: device.user_id, name, roomId: templateId ?? null });
    pushDirtyBg();
  },

  // Both go to the server first: only it can tell the device to wipe itself
  // and go back into setup mode. A local delete synced later left the device
  // with a login that no longer works, and no way back into setup.
  async deleteDevice(id): Promise<void> {
    await pushDirty();
    const { api } = await import('@nexora/ui/lib/api');
    await api.delete(`/devices/${id}`);
    await invoke('local_delete_device', { id, userId: await currentHomeId() });
    pushDirtyBg();
  },

  async decommissionDevice(id): Promise<void> {
    await pushDirty();
    const { api } = await import('@nexora/ui/lib/api');
    await api.post(`/devices/${id}/decommission`);
    const devices = await invoke<Array<{ id: string; user_id: string; name: string }>>('get_devices', { userId: await currentHomeId() });
    const device = devices.find((d) => d.id === id);
    if (!device) return;
    await invoke('local_upsert_device', { id, userId: device.user_id, name: device.name, roomId: null });
    pushDirtyBg();
  },

  flush: pushDirty,

  // ── Commands ──────────────────────────────────────────────────────────────

  async listCommands(): Promise<CommandRecord[]> {
    return invoke<CommandRecord[]>('get_commands', { userId: await currentHomeId() });
  },

  async createCommand(input: CommandInput): Promise<CommandRecord> {
    const id = crypto.randomUUID();
    const userId = await currentHomeId();
    await invoke('local_upsert_command', {
      id,
      userId,
      name: input.name,
      icon: input.icon,
      color: input.color,
      actions: JSON.stringify(input.actions),
      showOnHome: input.show_on_home,
    });
    pushDirtyBg();
    return { id, user_id: userId, ...input };
  },

  async updateCommand(id, input: CommandInput): Promise<void> {
    const commands = await invoke<Array<{ id: string; user_id: string }>>('get_commands', { userId: await currentHomeId() });
    const cmd = commands.find((c) => c.id === id);
    if (!cmd) return;
    await invoke('local_upsert_command', {
      id,
      userId: cmd.user_id,
      name: input.name,
      icon: input.icon,
      color: input.color,
      actions: JSON.stringify(input.actions),
      showOnHome: input.show_on_home,
    });
    pushDirtyBg();
  },

  async deleteCommand(id): Promise<void> {
    await invoke('local_delete_command', { id, userId: await currentHomeId() });
    pushDirtyBg();
  },
};

// Session tokens are this app's own `{payload}.{signature}` format from
// backend/src/tokens.rs::create_token — 2 parts, not a 3-part JWT. Part 0 is
// base64(JSON {user_id, exp}); part 1 is the HMAC signature, not a JSON payload.
function parseUserId(token: string): string {
  try {
    const payload = token.split('.')[0];
    if (!payload) return '';
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return json.user_id ?? '';
  } catch {
    return '';
  }
}

export function setupTauriMutations() {
  configureMutations(tauriAdapter);
}
