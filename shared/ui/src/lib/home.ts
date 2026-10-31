// Shared homes on the client: which home this account uses, what its role
// allows, and its per-room / per-device limits. Mirrors backend/src/homes;
// the server enforces all of it, this only shapes the UI.

export type HomeRole = 'owner' | 'admin' | 'member' | 'guest';
export type AccessLevel = 'control' | 'view' | 'none';
export type AccessKind = 'room' | 'device' | 'integration_device';
export type AccessRule = { kind: AccessKind; id: string; level: AccessLevel };

export type HomeInfo = {
  /** The home's id (its owner's user id). MQTT topics are `home/{id}/…`. */
  id: string;
  role: HomeRole;
  owner_name: string;
  /** Anyone besides the owner in it. */
  shared: boolean;
  /** This account has per-room / per-device limits. */
  restricted: boolean;
  access: AccessRule[];
};

type WithHome = { id: string; mqtt_secret: string; home?: HomeInfo };

/** The home this account uses (older servers: its own). */
export function homeIdOf(user: WithHome): string;
export function homeIdOf(user: WithHome | null | undefined): string | undefined;
export function homeIdOf(user: WithHome | null | undefined) {
  return user ? user.home?.id ?? user.id : undefined;
}

// The home an account last used, for the local-first copies (IndexedDB on the
// web, SQLite in the app). Their rows carry the server's `user_id`, which is
// the home's id, and joining or leaving a home must start a fresh copy.
const HOME_OF_KEY = 'nexora:home-of:';

export function rememberHomeId(userId: string, homeId: string): void {
  try { window.localStorage.setItem(HOME_OF_KEY + userId, homeId); } catch { /* storage unavailable */ }
}

/** The home `userId` last used; its own until /users/me said otherwise. */
export function rememberedHomeId(userId: string): string {
  try { return window.localStorage.getItem(HOME_OF_KEY + userId) || userId; } catch { return userId; }
}

export const roleOf = (user: WithHome | null | undefined): HomeRole => user?.home?.role ?? 'owner';

/** Rooms, devices, firmware, integrations and people. */
export const canManage = (user: WithHome | null | undefined) => ['owner', 'admin'].includes(roleOf(user));

/** Commands and automations. */
export const canAuthor = (user: WithHome | null | undefined) => roleOf(user) !== 'guest';

/** The device secret for direct LAN control: owners only (it's the owner's device login). */
export const lanSecretOf = (user: WithHome | null | undefined) =>
  user && roleOf(user) === 'owner' ? user.mqtt_secret : undefined;

/** MQTT login to give a device during Bluetooth setup. Devices log in as the
 *  home's owner, and only the owner's app holds that secret: admins can't set
 *  up devices over Bluetooth until each device has a login of its own. */
export const deviceLoginOf = (user: WithHome | null | undefined) =>
  user && roleOf(user) === 'owner' ? { user: user.id, secret: user.mqtt_secret } : undefined;

export const OWNER_ONLY_SETUP = 'Only the home’s owner can set up a device over Bluetooth for now.';

function rule(user: WithHome | null | undefined, kind: AccessKind, id: string): AccessLevel | undefined {
  return user?.home?.access?.find(r => r.kind === kind && r.id === id)?.level;
}

/** What this account may do with a room. */
export function roomLevel(user: WithHome | null | undefined, roomId: string): AccessLevel {
  if (canManage(user)) return 'control';
  return rule(user, 'room', roomId) ?? 'control';
}

/** An ESP32's level: its own limit, else its room's. */
export function deviceLevel(user: WithHome | null | undefined, deviceId: string | null | undefined, roomId?: string | null): AccessLevel {
  if (canManage(user)) return 'control';
  return (deviceId ? rule(user, 'device', deviceId) : undefined) ?? (roomId ? rule(user, 'room', roomId) : undefined) ?? 'control';
}

export function integrationDeviceLevel(user: WithHome | null | undefined, id: string, roomId?: string | null): AccessLevel {
  if (canManage(user)) return 'control';
  return rule(user, 'integration_device', id) ?? (roomId ? rule(user, 'room', roomId) : undefined) ?? 'control';
}

/** Pages only the owner and admins use (members are sent back to Home). */
const MANAGER_PAGES = ['/devices', '/integrations', '/provision', '/rooms'];

/** Whether this account has any use for a page (for navigation). */
export const pageAllowed = (user: WithHome | null | undefined, href: string) =>
  canManage(user) || !MANAGER_PAGES.some(p => href === p || href.startsWith(`${p}/`));

export const ROLE_LABEL: Record<HomeRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  guest: 'Guest',
};

export const ROLE_DESCRIPTION: Record<Exclude<HomeRole, 'owner'>, string> = {
  admin: 'Everything: rooms, devices, firmware, integrations and inviting people.',
  member: 'Uses devices and creates commands and automations. Can’t change rooms or devices.',
  guest: 'Uses devices and runs commands. Can’t create or change anything.',
};

export const LEVEL_LABEL: Record<AccessLevel, string> = {
  control: 'Can use',
  view: 'View only',
  none: 'Hidden',
};
