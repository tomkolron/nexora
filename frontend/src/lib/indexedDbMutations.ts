'use client';

import { configureMutations } from '@nexora/ui/lib/localMutations';
import type { CommandInput, CommandRecord, LocalMutationsAdapter } from '@nexora/ui/lib/localMutations';
import type { CreateComponentInput, ManagedDevice, Template, TemplateComponent } from '@nexora/ui/lib/api';
import { rememberHomeId, rememberedHomeId } from '@nexora/ui/lib/home';

const DB_NAME_PREFIX = 'nexora-local-first';
const DB_VERSION = 1;
const LAST_SYNC_KEY = 'nexora:lastSyncedAt';
const USER_ID_KEY = 'nexora:localFirstUserId';
const PENDING_HOME_REORDER_KEY = 'nexora:pendingHomeReorder';
const SYNC_COMPLETE_EVENT = 'nexora:sync-complete';

const DATA_STORES = ['templates', 'components', 'devices', 'commands'] as const;
const ALL_STORES = [...DATA_STORES, 'dirty'] as const;

type DataStoreName = typeof DATA_STORES[number];
type StoreName = typeof ALL_STORES[number];
type DirtyKind = DataStoreName;

type DirtyRecord = {
  id: string;
  kind: DirtyKind;
  entityId: string;
  rev: string;
  deleted?: boolean;
};

type SnapshotCommand = Omit<CommandRecord, 'actions'> & {
  actions: string | Record<string, unknown>;
  created_at?: string;
};

type SyncResponse = {
  server_time: string;
  templates: Template[];
  components: TemplateComponent[];
  devices: ManagedDevice[];
  commands: SnapshotCommand[];
  tombstones?: Array<{ kind: string; entity_id: string }>;
};

type PushPayload = {
  templates: Array<{ id: string; name: string; position: number }>;
  components: Array<{
    id: string;
    template_id: string;
    component_type: TemplateComponent['component_type'];
    label: string;
    topic_suffix: string;
    cmd_suffix: string | null;
    config: string;
    grid_x: number;
    grid_y: number;
    grid_w: number;
    grid_h: number;
  }>;
  devices: Array<{ id: string; name: string; template_id: string | null }>;
  commands: Array<{
    id: string;
    name: string;
    icon: string;
    color: string;
    actions: string;
    show_on_home: boolean;
  }>;
  deletes: Array<{ kind: DirtyKind; id: string }>;
};

const now = () => new Date().toISOString();

function dirtyKey(kind: DirtyKind, entityId: string) {
  return `${kind}:${entityId}`;
}

function isDataStore(value: string): value is DataStoreName {
  return DATA_STORES.includes(value as DataStoreName);
}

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
let activeDbName = '';

function cachedUserId() {
  return window.localStorage.getItem(USER_ID_KEY) || 'anonymous';
}

/** The home whose rows are kept (a shared home's owner id; see lib/home). */
function cachedHomeId() {
  const user = cachedUserId();
  return user === 'anonymous' ? user : rememberedHomeId(user);
}

/** One local copy per account and home: joining or leaving a shared home
 *  starts a fresh copy from a full snapshot. */
function scope() {
  const user = cachedUserId();
  const home = cachedHomeId();
  return home === user ? user : `${user}:${home}`;
}

function scopedDbName() {
  return `${DB_NAME_PREFIX}:${scope()}`;
}

function scopedLastSyncKey() {
  return `${LAST_SYNC_KEY}:${scope()}`;
}

function dirtyRev() {
  return `${Date.now()}:${crypto.randomUUID()}`;
}

export function rememberLocalFirstUserId(userId: string, homeId: string = userId) {
  if (!userId) return;
  if (window.localStorage.getItem(USER_ID_KEY) === userId && rememberedHomeId(userId) === homeId) return;
  window.localStorage.setItem(USER_ID_KEY, userId);
  rememberHomeId(userId, homeId);
  if (dbPromise) {
    dbPromise.then(db => db.close()).catch(() => {});
    dbPromise = null;
    activeDbName = '';
  }
}

function openDb(): Promise<IDBDatabase> {
  const dbName = scopedDbName();
  if (dbPromise && activeDbName !== dbName) {
    dbPromise.then(db => db.close()).catch(() => {});
    dbPromise = null;
  }
  if (dbPromise) return dbPromise;
  activeDbName = dbName;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of ALL_STORES) {
        if (!db.objectStoreNames.contains(store)) {
          db.createObjectStore(store, { keyPath: 'id' });
        }
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

async function getAll<T>(storeName: StoreName): Promise<T[]> {
  const db = await openDb();
  const store = db.transaction(storeName, 'readonly').objectStore(storeName);
  return requestToPromise<T[]>(store.getAll());
}

async function getOne<T>(storeName: StoreName, id: string): Promise<T | undefined> {
  const db = await openDb();
  const store = db.transaction(storeName, 'readonly').objectStore(storeName);
  return requestToPromise<T | undefined>(store.get(id));
}

async function putRecord<T extends { id: string }>(storeName: DataStoreName, record: T, dirtyKind?: DirtyKind) {
  const db = await openDb();
  const stores: StoreName[] = dirtyKind ? [storeName, 'dirty'] : [storeName];
  const tx = db.transaction(stores, 'readwrite');

  tx.objectStore(storeName).put(record);
  if (dirtyKind) {
    tx.objectStore('dirty').put({ id: dirtyKey(dirtyKind, record.id), kind: dirtyKind, entityId: record.id, rev: dirtyRev() });
  }

  await txDone(tx);
}

async function deleteRecord(storeName: DataStoreName, id: string, dirtyKind?: DirtyKind) {
  const db = await openDb();
  const stores: StoreName[] = dirtyKind ? [storeName, 'dirty'] : [storeName];
  const tx = db.transaction(stores, 'readwrite');

  tx.objectStore(storeName).delete(id);
  if (dirtyKind) {
    tx.objectStore('dirty').put({ id: dirtyKey(dirtyKind, id), kind: dirtyKind, entityId: id, rev: dirtyRev(), deleted: true });
  }

  await txDone(tx);
}

async function removeDirtyRecords(records: DirtyRecord[]) {
  const db = await openDb();
  const tx = db.transaction('dirty', 'readwrite');
  const dirtyStore = tx.objectStore('dirty');

  for (const record of records) {
    const current = await requestToPromise<DirtyRecord | undefined>(dirtyStore.get(record.id));
    if (current?.rev === record.rev) dirtyStore.delete(record.id);
  }

  await txDone(tx);
}

/** The `user_id` new local rows get: the home's id, as the server stores it. */
async function currentUserId(): Promise<string> {
  const cached = window.localStorage.getItem(USER_ID_KEY);
  if (cached) return rememberedHomeId(cached);
  const { api } = await import('@nexora/ui/lib/api');
  const res = await api.get('/users/me');
  const home = (res.data.home?.id as string | undefined) ?? (res.data.id as string);
  rememberLocalFirstUserId(res.data.id as string, home);
  return home;
}

function toPushTemplate(template: Template): PushPayload['templates'][number] {
  return { id: template.id, name: template.name, position: template.position };
}

function toPushComponent(component: TemplateComponent): PushPayload['components'][number] {
  return {
    id: component.id,
    template_id: component.template_id,
    component_type: component.component_type,
    label: component.label,
    topic_suffix: component.topic_suffix,
    cmd_suffix: component.cmd_suffix,
    config: component.config,
    grid_x: component.grid_x,
    grid_y: component.grid_y,
    grid_w: component.grid_w,
    grid_h: component.grid_h,
  };
}

function toPushDevice(device: ManagedDevice): PushPayload['devices'][number] {
  return { id: device.id, name: device.name, template_id: device.template_id };
}

function toPushCommand(command: CommandRecord): PushPayload['commands'][number] {
  return {
    id: command.id,
    name: command.name,
    icon: command.icon,
    color: command.color,
    actions: JSON.stringify(command.actions),
    show_on_home: command.show_on_home,
  };
}

async function recordsForPush<T>(dirty: DirtyRecord[], kind: DirtyKind, store: DataStoreName): Promise<T[]> {
  const records = await Promise.all(
    dirty
      .filter(record => record.kind === kind && !record.deleted)
      .map(record => getOne<T>(store, record.entityId))
  );

  const present: T[] = [];
  for (const record of records) {
    if (record) present.push(record);
  }
  return present;
}

async function buildPushPayload(dirty: DirtyRecord[]): Promise<PushPayload> {
  const [templates, components, devices, commands] = await Promise.all([
    recordsForPush<Template>(dirty, 'templates', 'templates'),
    recordsForPush<TemplateComponent>(dirty, 'components', 'components'),
    recordsForPush<ManagedDevice>(dirty, 'devices', 'devices'),
    recordsForPush<CommandRecord>(dirty, 'commands', 'commands'),
  ]);

  return {
    templates: templates.map(toPushTemplate),
    components: components.map(toPushComponent),
    devices: devices.map(toPushDevice),
    commands: commands.map(toPushCommand),
    deletes: dirty
      .filter(record => record.deleted)
      .map(record => ({ kind: record.kind, id: record.entityId })),
  };
}

async function pushDirty() {
  const dirty = await getAll<DirtyRecord>('dirty');
  if (dirty.length === 0) return;

  const payload = await buildPushPayload(dirty);
  const { api } = await import('@nexora/ui/lib/api');
  try {
    await api.post('/sync/push', payload);
  } catch (e) {
    // Refused (a member editing rooms, say): the server will never take these,
    // and while they're pending no pull is applied. Drop them and start over
    // from a full snapshot, which puts back what the server has.
    if ((e as { response?: { status?: number } }).response?.status !== 403) throw e;
    console.warn(`[web-sync] push refused; discarding ${dirty.length} local changes`);
    window.localStorage.removeItem(scopedLastSyncKey());
  }
  await removeDirtyRecords(dirty);
}

async function pushPendingHomeReorder() {
  const raw = window.localStorage.getItem(`${PENDING_HOME_REORDER_KEY}:${cachedUserId()}`);
  if (!raw) return;

  const ids = JSON.parse(raw) as string[];
  const { api } = await import('@nexora/ui/lib/api');
  await api.put('/templates/reorder', { ids });
  if (window.localStorage.getItem(`${PENDING_HOME_REORDER_KEY}:${cachedUserId()}`) === raw) {
    window.localStorage.removeItem(`${PENDING_HOME_REORDER_KEY}:${cachedUserId()}`);
  }
}

async function fetchChangesOrSnapshot(): Promise<{ data: SyncResponse; wasSnapshot: boolean }> {
  const { api } = await import('@nexora/ui/lib/api');
  const since = window.localStorage.getItem(scopedLastSyncKey());

  if (!since) {
    const res = await api.get('/sync/snapshot');
    return { data: res.data as SyncResponse, wasSnapshot: true };
  }

  const res = await api.get('/sync/changes', { params: { since } });
  return { data: res.data as SyncResponse, wasSnapshot: false };
}

async function applySyncResponse(sync: SyncResponse, wasSnapshot: boolean) {
  const db = await openDb();
  const tx = db.transaction(ALL_STORES, 'readwrite');
  const dirtyCount = await requestToPromise<number>(tx.objectStore('dirty').count());
  if (dirtyCount > 0) {
    tx.abort();
    return;
  }

  if (wasSnapshot) {
    for (const storeName of DATA_STORES) tx.objectStore(storeName).clear();
  }

  for (const template of sync.templates) tx.objectStore('templates').put(template);
  for (const component of sync.components) tx.objectStore('components').put({ ...component, config: component.config ?? '{}' });
  for (const device of sync.devices) tx.objectStore('devices').put(device);
  for (const command of sync.commands) tx.objectStore('commands').put({ ...command, actions: parseActions(command.actions) });

  for (const tombstone of sync.tombstones ?? []) {
    if (isDataStore(tombstone.kind)) {
      tx.objectStore(tombstone.kind).delete(tombstone.entity_id);
    }
  }

  await txDone(tx);
  window.localStorage.setItem(scopedLastSyncKey(), sync.server_time);
  window.dispatchEvent(new CustomEvent(SYNC_COMPLETE_EVENT));
}

export async function syncIndexedDbNow(): Promise<void> {
  try {
    await pushDirty();
    await pushPendingHomeReorder();
  } catch (e) {
    console.warn('[web-sync] push failed, skipping pull:', e);
    return;
  }

  const { data, wasSnapshot } = await fetchChangesOrSnapshot();
  await applySyncResponse(data, wasSnapshot);
}

function pushDirtyBg() {
  pushDirty().catch(e => console.warn('[web-sync] push_dirty failed:', e));
}

async function listTemplates() {
  return (await getAll<Template>('templates')).sort((a, b) => a.position - b.position);
}

async function getTemplate(id: string) {
  const template = await getOne<Template>('templates', id);
  if (!template) throw new Error(`Template not found: ${id}`);

  const components = (await getAll<TemplateComponent>('components'))
    .filter(component => component.template_id === id);

  return { template, components };
}

async function createTemplate(name: string) {
  const rooms = await listTemplates();
  const position = rooms.length > 0 ? Math.max(...rooms.map(room => room.position)) + 1 : 0;
  const template = { id: crypto.randomUUID(), user_id: await currentUserId(), name, created_at: now(), position };

  await putRecord('templates', template, 'templates');
  pushDirtyBg();
  return template;
}

async function updateTemplate(id: string, name: string) {
  const template = await getOne<Template>('templates', id);
  if (!template) return;

  await putRecord('templates', { ...template, name }, 'templates');
  pushDirtyBg();
}

async function reorderHome(ids: string[]) {
  const roomIds = ids.filter(id => id !== 'commands');
  const rooms = await getAll<Template>('templates');

  await Promise.all(roomIds.map((id, position) => {
    const room = rooms.find(candidate => candidate.id === id);
    return room ? putRecord('templates', { ...room, position }, 'templates') : Promise.resolve();
  }));

  const { api } = await import('@nexora/ui/lib/api');
  window.localStorage.setItem(`${PENDING_HOME_REORDER_KEY}:${cachedUserId()}`, JSON.stringify(ids));
  api.put('/templates/reorder', { ids })
    .then(() => {
      if (window.localStorage.getItem(`${PENDING_HOME_REORDER_KEY}:${cachedUserId()}`) === JSON.stringify(ids)) {
        window.localStorage.removeItem(`${PENDING_HOME_REORDER_KEY}:${cachedUserId()}`);
      }
    })
    .catch(() => {});
  pushDirtyBg();
}

async function createComponent(templateId: string, input: CreateComponentInput) {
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

  await putRecord('components', component, 'components');
  pushDirtyBg();
  return component;
}

async function updateComponent(id: string, input: CreateComponentInput) {
  const component = await getOne<TemplateComponent>('components', id);
  if (!component) return;

  await putRecord('components', {
    ...component,
    ...input,
    cmd_suffix: input.cmd_suffix ?? null,
    config: input.config ?? '{}',
  }, 'components');
  pushDirtyBg();
}

async function createDevice(name: string, templateId?: string | null) {
  const device = {
    id: crypto.randomUUID(),
    user_id: await currentUserId(),
    name,
    template_id: templateId ?? null,
    created_at: now(),
  };

  await putRecord('devices', device, 'devices');
  pushDirtyBg();
  return device;
}

async function updateDevice(id: string, name: string, templateId?: string | null) {
  const device = await getOne<ManagedDevice>('devices', id);
  if (!device) return;

  await putRecord('devices', { ...device, name, template_id: templateId ?? null }, 'devices');
  pushDirtyBg();
}

// Deleting and decommissioning go to the server first: only it can tell the
// device to wipe itself and go back into setup mode. A local delete synced
// later left the device with a login that no longer works.
async function decommissionDevice(id: string) {
  await pushDirty();
  const { api } = await import('@nexora/ui/lib/api');
  await api.post(`/devices/${id}/decommission`);
  const device = await getOne<ManagedDevice>('devices', id);
  if (!device) return;

  await putRecord('devices', { ...device, template_id: null }, 'devices');
  pushDirtyBg();
}

async function deleteDevice(id: string) {
  await pushDirty();
  const { api } = await import('@nexora/ui/lib/api');
  await api.delete(`/devices/${id}`);
  await deleteAndPush('devices', id);
}

async function listCommands() {
  return (await getAll<CommandRecord>('commands')).sort((a, b) =>
    (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id)
  );
}

async function createCommand(input: CommandInput) {
  const command = { id: crypto.randomUUID(), user_id: await currentUserId(), created_at: now(), ...input };

  await putRecord('commands', command, 'commands');
  pushDirtyBg();
  return command;
}

async function updateCommand(id: string, input: CommandInput) {
  const command = await getOne<CommandRecord>('commands', id);
  if (!command) return;

  await putRecord('commands', { ...command, ...input }, 'commands');
  pushDirtyBg();
}

async function deleteAndPush(storeName: DataStoreName, id: string) {
  await deleteRecord(storeName, id, storeName);
  pushDirtyBg();
  window.dispatchEvent(new CustomEvent(SYNC_COMPLETE_EVENT));
}

const indexedDbAdapter: LocalMutationsAdapter = {
  listTemplates,
  getTemplate,
  createTemplate,
  updateTemplate,
  deleteTemplate: id => deleteAndPush('templates', id),
  reorderHome,
  createComponent,
  updateComponent,
  deleteComponent: id => deleteAndPush('components', id),
  listDevices: () => getAll<ManagedDevice>('devices'),
  createDevice,
  updateDevice,
  deleteDevice,
  decommissionDevice,
  flush: pushDirty,
  listCommands,
  createCommand,
  updateCommand,
  deleteCommand: id => deleteAndPush('commands', id),
};

export function setupIndexedDbMutations() {
  if (typeof indexedDB === 'undefined') return;
  configureMutations(indexedDbAdapter);
}
