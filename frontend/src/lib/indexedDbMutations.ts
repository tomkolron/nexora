'use client';

import { configureMutations } from '@nexora/ui/lib/localMutations';
import type { CommandInput, CommandRecord, LocalMutationsAdapter } from '@nexora/ui/lib/localMutations';
import type { CreateComponentInput, ManagedDevice, Template, TemplateComponent } from '@nexora/ui/lib/api';

const DB_NAME = 'nexora-local-first';
const DB_VERSION = 1;
const SYNC_COMPLETE_EVENT = 'nexora:sync-complete';

type StoreName = 'templates' | 'components' | 'devices' | 'commands' | 'dirty';
type DirtyKind = 'templates' | 'components' | 'devices' | 'commands';

type DirtyRecord = { id: string; kind: DirtyKind };
type SnapshotCommand = Omit<CommandRecord, 'actions'> & { actions: string | Record<string, unknown>; created_at?: string };
type Snapshot = {
  server_time: string;
  templates: Template[];
  components: TemplateComponent[];
  devices: ManagedDevice[];
  commands: SnapshotCommand[];
};

const now = () => new Date().toISOString();

function parseActions(actions: string | Record<string, unknown>): Record<string, unknown> {
  if (typeof actions !== 'string') return actions;
  try {
    return JSON.parse(actions) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of ['templates', 'components', 'devices', 'commands', 'dirty'] as StoreName[]) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function getAll<T>(storeName: StoreName): Promise<T[]> {
  const db = await openDb();
  return requestToPromise<T[]>(db.transaction(storeName, 'readonly').objectStore(storeName).getAll());
}

async function getOne<T>(storeName: StoreName, id: string): Promise<T | undefined> {
  const db = await openDb();
  return requestToPromise<T | undefined>(db.transaction(storeName, 'readonly').objectStore(storeName).get(id));
}

async function putLocal<T extends { id: string }>(storeName: StoreName, record: T, dirtyKind?: DirtyKind): Promise<void> {
  const db = await openDb();
  const stores: StoreName[] = dirtyKind ? [storeName, 'dirty'] : [storeName];
  const tx = db.transaction(stores, 'readwrite');
  tx.objectStore(storeName).put(record);
  if (dirtyKind) tx.objectStore('dirty').put({ id: `${dirtyKind}:${record.id}`, kind: dirtyKind });
  await txDone(tx);
}

async function deleteLocal(storeName: StoreName, id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).delete(id);
  await txDone(tx);
}

async function currentUserId(): Promise<string> {
  const { api } = await import('@nexora/ui/lib/api');
  const res = await api.get('/users/me');
  return res.data.id as string;
}

async function pushDirty(): Promise<void> {
  const dirty = await getAll<DirtyRecord>('dirty');
  if (dirty.length === 0) return;

  const [templates, components, devices, commands] = await Promise.all([
    Promise.all(dirty.filter(d => d.kind === 'templates').map(d => getOne<Template>('templates', d.id.split(':')[1]))),
    Promise.all(dirty.filter(d => d.kind === 'components').map(d => getOne<TemplateComponent>('components', d.id.split(':')[1]))),
    Promise.all(dirty.filter(d => d.kind === 'devices').map(d => getOne<ManagedDevice>('devices', d.id.split(':')[1]))),
    Promise.all(dirty.filter(d => d.kind === 'commands').map(d => getOne<CommandRecord>('commands', d.id.split(':')[1]))),
  ]);

  const { api } = await import('@nexora/ui/lib/api');
  await api.post('/sync/push', {
    templates: templates.filter(Boolean).map(t => ({ id: t!.id, name: t!.name, position: t!.position })),
    components: components.filter(Boolean).map(c => ({
      id: c!.id,
      template_id: c!.template_id,
      component_type: c!.component_type,
      label: c!.label,
      topic_suffix: c!.topic_suffix,
      cmd_suffix: c!.cmd_suffix,
      config: c!.config,
      grid_x: c!.grid_x,
      grid_y: c!.grid_y,
      grid_w: c!.grid_w,
      grid_h: c!.grid_h,
    })),
    devices: devices.filter(Boolean).map(d => ({ id: d!.id, name: d!.name, template_id: d!.template_id })),
    commands: commands.filter(Boolean).map(c => ({
      id: c!.id,
      name: c!.name,
      icon: c!.icon,
      color: c!.color,
      actions: JSON.stringify(c!.actions),
      show_on_home: c!.show_on_home,
    })),
  });

  const db = await openDb();
  const tx = db.transaction('dirty', 'readwrite');
  tx.objectStore('dirty').clear();
  await txDone(tx);
}

export async function syncIndexedDbNow(): Promise<void> {
  await pushDirty().catch(e => console.warn('[web-sync] push failed, continuing with pull:', e));
  const { api } = await import('@nexora/ui/lib/api');
  const res = await api.get('/sync/snapshot');
  const snap = res.data as Snapshot;
  const db = await openDb();
  const tx = db.transaction(['templates', 'components', 'devices', 'commands'], 'readwrite');
  for (const storeName of ['templates', 'components', 'devices', 'commands'] as const) tx.objectStore(storeName).clear();
  snap.templates.forEach(t => tx.objectStore('templates').put(t));
  snap.components.forEach(c => tx.objectStore('components').put({ ...c, config: c.config ?? '{}' }));
  snap.devices.forEach(d => tx.objectStore('devices').put(d));
  snap.commands.forEach(c => tx.objectStore('commands').put({ ...c, actions: parseActions(c.actions) }));
  await txDone(tx);
  window.dispatchEvent(new CustomEvent(SYNC_COMPLETE_EVENT));
}

function pushDirtyBg() {
  pushDirty().catch(e => console.warn('[web-sync] push_dirty failed:', e));
}

const indexedDbAdapter: LocalMutationsAdapter = {
  async listTemplates() {
    return (await getAll<Template>('templates')).sort((a, b) => a.position - b.position);
  },
  async getTemplate(id) {
    const template = await getOne<Template>('templates', id);
    if (!template) throw new Error(`Template not found: ${id}`);
    const components = (await getAll<TemplateComponent>('components')).filter(c => c.template_id === id);
    return { template, components };
  },
  async createTemplate(name) {
    const id = crypto.randomUUID();
    const user_id = await currentUserId();
    const rooms = await this.listTemplates();
    const position = rooms.length > 0 ? Math.max(...rooms.map(r => r.position)) + 1 : 0;
    const template = { id, user_id, name, created_at: now(), position };
    await putLocal('templates', template, 'templates');
    pushDirtyBg();
    return template;
  },
  async updateTemplate(id, name) {
    const template = await getOne<Template>('templates', id);
    if (!template) return;
    await putLocal('templates', { ...template, name }, 'templates');
    pushDirtyBg();
  },
  async deleteTemplate(id) {
    const { api } = await import('@nexora/ui/lib/api');
    await api.delete(`/templates/${id}`);
    await deleteLocal('templates', id);
    window.dispatchEvent(new CustomEvent(SYNC_COMPLETE_EVENT));
  },
  async reorderHome(ids) {
    const roomIds = ids.filter(id => id !== 'commands');
    const rooms = await getAll<Template>('templates');
    await Promise.all(roomIds.map((id, position) => {
      const room = rooms.find(r => r.id === id);
      return room ? putLocal('templates', { ...room, position }, 'templates') : Promise.resolve();
    }));
    const { api } = await import('@nexora/ui/lib/api');
    api.put('/templates/reorder', { ids }).catch(() => {});
    pushDirtyBg();
  },
  async createComponent(templateId, input) {
    const component: TemplateComponent = {
      id: crypto.randomUUID(),
      template_id: templateId,
      component_type: input.component_type,
      label: input.label,
      topic_suffix: input.topic_suffix,
      cmd_suffix: input.cmd_suffix ?? null,
      config: input.config ?? '{}',
      grid_x: input.grid_x ?? 0,
      grid_y: input.grid_y ?? 0,
      grid_w: input.grid_w ?? 2,
      grid_h: input.grid_h ?? 2,
      created_at: now(),
    };
    await putLocal('components', component, 'components');
    pushDirtyBg();
    return component;
  },
  async updateComponent(id, input: CreateComponentInput) {
    const component = await getOne<TemplateComponent>('components', id);
    if (!component) return;
    await putLocal('components', { ...component, ...input, cmd_suffix: input.cmd_suffix ?? null, config: input.config ?? '{}' }, 'components');
    pushDirtyBg();
  },
  async deleteComponent(id) {
    const { api } = await import('@nexora/ui/lib/api');
    await api.delete(`/components/${id}`);
    await deleteLocal('components', id);
    window.dispatchEvent(new CustomEvent(SYNC_COMPLETE_EVENT));
  },
  async listDevices() {
    return getAll<ManagedDevice>('devices');
  },
  async createDevice(name, templateId) {
    const device = { id: crypto.randomUUID(), user_id: await currentUserId(), name, template_id: templateId ?? null, created_at: now() };
    await putLocal('devices', device, 'devices');
    pushDirtyBg();
    return device;
  },
  async updateDevice(id, name, templateId) {
    const device = await getOne<ManagedDevice>('devices', id);
    if (!device) return;
    await putLocal('devices', { ...device, name, template_id: templateId ?? null }, 'devices');
    pushDirtyBg();
  },
  async deleteDevice(id) {
    const { api } = await import('@nexora/ui/lib/api');
    await api.delete(`/devices/${id}`);
    await deleteLocal('devices', id);
    window.dispatchEvent(new CustomEvent(SYNC_COMPLETE_EVENT));
  },
  async decommissionDevice(id) {
    const device = await getOne<ManagedDevice>('devices', id);
    if (!device) return;
    await putLocal('devices', { ...device, template_id: null }, 'devices');
    pushDirtyBg();
  },
  async listCommands() {
    return (await getAll<CommandRecord>('commands')).sort((a, b) =>
      (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id)
    );
  },
  async createCommand(input: CommandInput) {
    const command = { id: crypto.randomUUID(), user_id: await currentUserId(), created_at: now(), ...input };
    await putLocal('commands', command, 'commands');
    pushDirtyBg();
    return command;
  },
  async updateCommand(id, input) {
    const command = await getOne<CommandRecord>('commands', id);
    if (!command) return;
    await putLocal('commands', { ...command, ...input }, 'commands');
    pushDirtyBg();
  },
  async deleteCommand(id) {
    const { api } = await import('@nexora/ui/lib/api');
    await api.delete(`/commands/${id}`);
    await deleteLocal('commands', id);
    window.dispatchEvent(new CustomEvent(SYNC_COMPLETE_EVENT));
  },
};

export function setupIndexedDbMutations() {
  if (typeof indexedDB === 'undefined') return;
  configureMutations(indexedDbAdapter);
}
