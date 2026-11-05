import useSWR, { mutate } from 'swr';
import {
  api, IntegrationDevice, listAllIntegrationDevices, ManagedDevice, Template, TemplateComponent,
  TemplateWithComponents,
} from '@/lib/api';

// ── Types (mirror backend/src/automations/models.rs) ─────────────────────────
// Days are 0 = Monday … 6 = Sunday; clock times are "HH:MM", 24-hour, in the
// user's timezone (automation settings).

export type Who =
  | { kind: 'anyone' }
  /** First person to arrive at an empty home / last person to leave it. */
  | { kind: 'everyone' }
  | { kind: 'person'; person_id: string };

/** Civil dawn / dusk: the sun 6° below the horizon (still light enough outside). */
export type SunEvent = 'dawn' | 'sunrise' | 'sunset' | 'dusk';
export const SUN_EVENTS: SunEvent[] = ['dawn', 'sunrise', 'sunset', 'dusk'];

export type Trigger =
  | { type: 'once'; at: string }
  | { type: 'weekly'; time: string; days: number[] }
  /** At the home's sunrise/sunset/dawn/dusk, shifted by offset_min (negative = before). */
  | { type: 'sun'; event: SunEvent; offset_min: number; days: number[] }
  | { type: 'arrive'; who: Who }
  | { type: 'leave'; who: Who };

/** Each end is "HH:MM" or a sun event with an optional offset: "sunset", "sunrise+30", "dusk-15". */
export type TimeWindow = { from: string; to: string };
export type PresenceCondition = 'someone_home' | 'nobody_home';

export type Condition = {
  window?: TimeWindow;
  days?: number[];
  presence?: PresenceCondition;
};

export type Target =
  | { kind: 'component'; id: string }
  | { kind: 'integration_device'; id: string }
  /** A saved command, run as if tapped (the action's state is ignored). */
  | { kind: 'command'; id: string };

export type Power = 'on' | 'off';
export type Action = { target: Target; state: Power };

export type Automation = {
  id: string;
  name: string;
  enabled: boolean;
  trigger: Trigger;
  condition: Condition;
  actions: Action[];
  next_fire_at: string | null;
  last_fired_at: string | null;
  created_at: string;
};

export type AutomationInput = Pick<Automation, 'name' | 'enabled' | 'trigger' | 'condition' | 'actions'>;

export type Person = {
  id: string;
  name: string;
  mac: string;
  is_home: boolean;
  last_seen_at: string | null;
  changed_at: string | null;
  created_at: string;
  /** The home member this phone belongs to (shared homes). */
  member_user_id?: string | null;
};

export type Neighbor = {
  mac: string;
  ip: string;
  /** Randomised ("private") address — what a phone uses on Wi-Fi. */
  private: boolean;
  first_seen_at: string;
  last_seen_at: string;
};

export type AutomationSettings = {
  /** IANA zone the server evaluates clock times in ("UTC" until set). */
  timezone: string;
  /** False until some client chose a timezone. */
  timezone_set: boolean;
  away_after_minutes: number;
  scanner_device_ids: string[];
  last_scan_at: string | null;
  /** Each device's last report as a watcher; missing = it never reported. */
  scanners?: { device_id: string; last_scan_at: string }[];
  /** The home's approximate (~10 km) location for sun rules, or null. Send null to forget it. */
  location?: { lat: number; lng: number } | null;
  /** Today's sun times at the home (UTC instants; null when it doesn't happen today). */
  sun_today?: ({ date: string } & Record<SunEvent, string | null>) | null;
};

/**
 * Ask this device where it is (the browser / WebView location prompt), round
 * it to one decimal (~10 km, plenty for sun times and no exact address), and
 * save it as the home's location.
 */
export async function shareLocation(): Promise<AutomationSettings> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new Error('This device can’t share its location.');
  }
  const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: false, maximumAge: 3_600_000, timeout: 20_000 }),
  ).catch((e: GeolocationPositionError) => {
    throw new Error(e?.code === 1
      ? 'Location access was turned down. Allow it for Nexora in your device settings and try again.'
      : 'Couldn’t get your location. Try again in a moment.');
  });
  const round = (v: number) => Math.round(v * 10) / 10;
  const saved = await saveAutomationSettings({ location: { lat: round(pos.coords.latitude), lng: round(pos.coords.longitude) } });
  void mutate(SETTINGS_KEY, saved, { revalidate: false });
  void mutate(AUTOMATIONS_KEY);
  return saved;
}

export async function forgetLocation(): Promise<AutomationSettings> {
  const saved = await saveAutomationSettings({ location: null });
  void mutate(SETTINGS_KEY, saved, { revalidate: false });
  void mutate(AUTOMATIONS_KEY);
  return saved;
}

/** Whether a rule needs the home's location (sun trigger or sun window edge). */
export function usesSun(a: Pick<Automation, 'trigger' | 'condition'>): boolean {
  const w = a.condition.window;
  return a.trigger.type === 'sun' || Boolean(w && (parseEdge(w.from).sun || parseEdge(w.to).sun));
}

// ── API ───────────────────────────────────────────────────────────────────────

export const listAutomations = async (): Promise<Automation[]> => (await api.get('/automations')).data;
export const createAutomation = async (a: AutomationInput): Promise<Automation> =>
  (await api.post('/automations', a)).data;
export const updateAutomation = async (id: string, a: AutomationInput): Promise<Automation> =>
  (await api.put(`/automations/${id}`, a)).data;
export const setAutomationEnabled = async (id: string, enabled: boolean): Promise<Automation> =>
  (await api.put(`/automations/${id}/enabled`, { enabled })).data;
export const runAutomation = async (id: string): Promise<{ sent: number; total: number }> =>
  (await api.post(`/automations/${id}/run`)).data;
export const deleteAutomation = async (id: string): Promise<void> => {
  await api.delete(`/automations/${id}`);
};

export const getAutomationSettings = async (): Promise<AutomationSettings> =>
  (await api.get('/automations/settings')).data;
export const saveAutomationSettings = async (s: Partial<AutomationSettings>): Promise<AutomationSettings> =>
  (await api.put('/automations/settings', s)).data;

export const listPeople = async (): Promise<Person[]> => (await api.get('/presence/people')).data;
export const createPerson = async (name: string, mac: string, memberUserId?: string | null): Promise<Person> =>
  (await api.post('/presence/people', { name, mac, member_user_id: memberUserId || undefined })).data;
export const updatePerson = async (id: string, name: string, mac: string, memberUserId?: string | null): Promise<void> => {
  await api.put(`/presence/people/${id}`, { name, mac, member_user_id: memberUserId || undefined });
};
export const deletePerson = async (id: string): Promise<void> => {
  await api.delete(`/presence/people/${id}`);
};
export const listNeighbors = async (): Promise<Neighbor[]> => (await api.get('/presence/neighbors')).data;

/** Which MAC the watchers saw at this IP lately (also asks them to look now). */
export const locateIp = async (ip: string): Promise<{ mac: string | null; private: boolean }> =>
  (await api.post('/presence/locate', { ip })).data;

/** From the app on a registered phone: follow it if its address changed. */
export const refreshThisPhone = async (personId: string, ip: string): Promise<{ mac: string; changed: boolean; found: boolean }> =>
  (await api.post(`/presence/people/${personId}/this-phone`, { ip })).data;

// Which registered person this phone belongs to, remembered on the phone.
const THIS_PHONE_KEY = 'nexora.presence.thisPhone';
export function thisPhonePerson(): string | null {
  try { return localStorage.getItem(THIS_PHONE_KEY); } catch { return null; }
}
export function setThisPhonePerson(id: string | null) {
  try {
    if (id) localStorage.setItem(THIS_PHONE_KEY, id); else localStorage.removeItem(THIS_PHONE_KEY);
  } catch { /* private mode: the phone just won't re-learn its address */ }
}

/** What to call the device the app is running on: the app runs on phones and
 *  on desktops, and "Use this phone" makes no sense on a laptop. */
export function thisDeviceWord(ua = typeof navigator === 'undefined' ? '' : navigator.userAgent): 'phone' | 'device' {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ? 'phone' : 'device';
}

/** How a watcher is doing, from its own last report. */
export type WatcherState = 'working' | 'stale' | 'silent';
export function watcherState(settings: AutomationSettings | null, deviceId: string, now = Date.now()): { state: WatcherState; at: string | null } {
  const at = settings?.scanners?.find(s => s.device_id === deviceId)?.last_scan_at ?? null;
  if (!at) return { state: 'silent', at: null };
  return { state: now - new Date(at).getTime() < 5 * 60_000 ? 'working' : 'stale', at };
}

// ── Shared caches ─────────────────────────────────────────────────────────────
// SWR keys, so the Automations page and every device's timer badge share one
// request and refresh together after a change.

export const AUTOMATIONS_KEY = '/automations';
export const PEOPLE_KEY = '/presence/people';

/** All automations; refreshes every 30 s so fired one-shots disappear. */
export function useAutomations(enabled = true) {
  const { data, error, isLoading, mutate } = useSWR<Automation[]>(
    enabled ? AUTOMATIONS_KEY : null, listAutomations,
    { refreshInterval: 30000, shouldRetryOnError: false, revalidateOnFocus: true },
  );
  return { automations: data ?? [], error, isLoading, reload: () => mutate() };
}

export const SETTINGS_KEY = '/automations/settings';

/**
 * Settings, kept in step with this device's local timezone: whenever a screen
 * loads them (or the app regains focus) and the saved zone differs, the
 * device's zone is saved — so "turn off at 22:00" always means 22:00 where the
 * user is, including after travelling or a clock change. The server
 * reschedules every timer when the zone changes, so the list is refetched.
 */
export async function getSettingsSyncingTimezone(): Promise<AutomationSettings> {
  const s = await getAutomationSettings();
  const local = deviceTimezone();
  if (!local || (s.timezone_set && s.timezone === local)) return s;
  const saved = await saveAutomationSettings({ timezone: local });
  void mutate(AUTOMATIONS_KEY);
  return saved;
}

export function useAutomationSettings(enabled = true) {
  const { data, mutate: mutateSettings } = useSWR<AutomationSettings>(
    enabled ? SETTINGS_KEY : null, getSettingsSyncingTimezone,
    { shouldRetryOnError: false, revalidateOnFocus: true },
  );
  return { settings: data ?? null, setSettings: (s: AutomationSettings) => mutateSettings(s, { revalidate: false }), reload: () => mutateSettings() };
}

/** The user's ESP32 devices as the server knows them (for picking a scanner). */
export const listServerDevices = async (): Promise<ManagedDevice[]> =>
  (await api.get<ManagedDevice[]>('/devices')).data;

export function usePeople(enabled = true) {
  const { data, error, isLoading, mutate } = useSWR<Person[]>(
    enabled ? PEOPLE_KEY : null, listPeople, { refreshInterval: 30000, shouldRetryOnError: false },
  );
  return { people: data ?? [], error, isLoading, reload: () => mutate() };
}

/** The server's error message for a failed request, or a generic one. */
export function apiError(e: unknown): string {
  const data = (e as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : 'Something went wrong. Try again.';
}

// ── Devices an automation can switch ─────────────────────────────────────────

export type SwitchTarget = {
  /** `${kind}:${id}` — stable key for lookups. */
  key: string;
  target: Target;
  name: string;
  roomName: string;
};

/** The group commands are listed under in the builder. */
export const COMMANDS_GROUP = 'Commands';

export function commandTargets(commands: { id: string; name: string }[]): SwitchTarget[] {
  return commands.map(c => {
    const target: Target = { kind: 'command', id: c.id };
    return { key: targetKey(target), target, name: c.name, roomName: COMMANDS_GROUP };
  });
}

/** Must match SWITCHABLE_COMPONENTS / SWITCHABLE_INTEGRATION_TYPES in execute.rs. */
const SWITCHABLE_COMPONENTS: TemplateComponent['component_type'][] = ['toggle', 'dimmer', 'tv'];
const SWITCHABLE_INTEGRATION_TYPES = ['light', 'switch'];

export const targetKey = (t: Target): string => `${t.kind}:${t.id}`;

export function componentTargets(room: Template, components: TemplateComponent[]): SwitchTarget[] {
  return components
    .filter(c => SWITCHABLE_COMPONENTS.includes(c.component_type))
    .sort((a, b) => (a.grid_y !== b.grid_y ? a.grid_y - b.grid_y : a.grid_x - b.grid_x))
    .map(c => {
      const target: Target = { kind: 'component', id: c.id };
      return { key: targetKey(target), target, name: c.label, roomName: room.name };
    });
}

export function integrationTargets(devices: IntegrationDevice[], rooms: Template[]): SwitchTarget[] {
  const roomName = (id: string | null) => rooms.find(r => r.id === id)?.name ?? 'Integrations';
  return devices
    .filter(d => SWITCHABLE_INTEGRATION_TYPES.includes(d.device_type))
    .map(d => {
      const target: Target = { kind: 'integration_device', id: d.id };
      return { key: targetKey(target), target, name: d.name, roomName: roomName(d.room_id) };
    });
}

/**
 * Everything an automation can do: saved commands, room components (in rooms
 * with a device) + integration lights/switches. Read straight from the server rather than the local-first
 * cache — automations run there, so that's the copy that matters (and the
 * cache may still be empty on a fresh load).
 */
export async function loadSwitchTargets(): Promise<SwitchTarget[]> {
  const [rooms, devices, intDevices, commands] = await Promise.all([
    api.get<Template[]>('/templates').then(r => r.data),
    api.get<ManagedDevice[]>('/devices').then(r => r.data),
    listAllIntegrationDevices().catch(() => [] as IntegrationDevice[]),
    api.get<{ id: string; name: string }[]>('/commands').then(r => r.data).catch(() => []),
  ]);
  const withDevice = new Set(devices.map(d => d.template_id).filter(Boolean));
  const ordered = [...rooms].sort((a, b) => a.position - b.position);
  const boards = await Promise.allSettled(
    ordered.filter(r => withDevice.has(r.id)).map(r => api.get<TemplateWithComponents>(`/templates/${r.id}`).then(x => x.data)),
  );
  const out: SwitchTarget[] = commandTargets(commands);
  boards.forEach(b => {
    if (b.status === 'fulfilled') out.push(...componentTargets(b.value.template, b.value.components));
  });
  out.push(...integrationTargets(intDevices, rooms));
  return out;
}

// ── Plain-language descriptions ───────────────────────────────────────────────

export const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const WEEKDAYS = [0, 1, 2, 3, 4];
export const WEEKEND = [5, 6];
export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

function sameDays(a: number[], b: number[]): boolean {
  const s = Array.from(new Set(a)).sort();
  return s.length === b.length && s.every((d, i) => d === b[i]);
}

/** "every day" / "weekdays" / "weekends" / "Mon, Wed and Fri". */
export function describeDays(days: number[]): string {
  if (sameDays(days, EVERY_DAY)) return 'every day';
  if (sameDays(days, WEEKDAYS)) return 'on weekdays';
  if (sameDays(days, WEEKEND)) return 'on weekends';
  const names = Array.from(new Set(days)).sort().map(d => DAY_SHORT[d] ?? '?');
  return `on ${joinAnd(names)}`;
}

export function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function prefers12h(): boolean {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 ?? true;
  } catch {
    return true;
  }
}

/** "18:00" → "6:00 PM" (or "18:00" where the locale uses a 24-hour clock). */
export function formatClock(hhmm: string, hour12: boolean = prefers12h()): string {
  const [h, m] = hhmm.split(':').map(n => parseInt(n, 10));
  if (isNaN(h) || isNaN(m)) return hhmm;
  const mm = String(m).padStart(2, '0');
  if (!hour12) return `${String(h).padStart(2, '0')}:${mm}`;
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
}

// ── Wall-clock time in the home's timezone ───────────────────────────────────
// Recurring times and windows are evaluated by the server in the timezone in
// the automation settings, which may differ from this device's (a phone
// abroad). Everything shown or computed here uses that zone; `tz` undefined
// means the device's own.

type Zoned = { year: number; month: number; day: number; hour: number; minute: number; weekday: number };

const WEEKDAY_INDEX: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

export function zoned(instant: Date, tz?: string): Zoned {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', weekday: 'short',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(instant);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '0';
  return {
    year: +get('year'), month: +get('month'), day: +get('day'),
    hour: +get('hour') % 24, minute: +get('minute'), weekday: WEEKDAY_INDEX[get('weekday')] ?? 0,
  };
}

/** The instant a wall-clock time in `tz` maps to (DST gaps resolve forward). */
export function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, tz?: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const offsetAt = (t: number) => {
    const z = zoned(new Date(t), tz);
    return Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute) - Math.floor(t / 60000) * 60000;
  };
  const off = offsetAt(guess);
  const t = guess - off;
  const off2 = offsetAt(t);
  return new Date(off2 === off ? t : guess - off2);
}

/** "HH:MM" of an instant, in `tz`. */
export function hhmmOf(d: Date, tz?: string): string {
  const z = zoned(d, tz);
  return `${String(z.hour).padStart(2, '0')}:${String(z.minute).padStart(2, '0')}`;
}

/** "in 25 min" / "in 1 h 30 min" for a future instant. */
export function describeCountdown(at: string | Date, now: Date = new Date()): string {
  const mins = Math.max(0, Math.round((new Date(at).getTime() - now.getTime()) / 60000));
  if (mins < 1) return 'in under a minute';
  if (mins < 60) return `in ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 24) return m ? `in ${h} h ${m} min` : `in ${h} h`;
  const d = Math.round(h / 24);
  return `in ${d} day${d === 1 ? '' : 's'}`;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Badge-sized countdown: "22m", "4h 53m", "2d". */
export function shortCountdown(at: string | Date, now: Date = new Date()): string {
  const mins = Math.max(0, Math.round((new Date(at).getTime() - now.getTime()) / 60000));
  if (mins < 1) return '<1m';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  if (h < 24) return mins % 60 ? `${h}h ${mins % 60}m` : `${h}h`;
  return `${Math.round(h / 24)}d`;
}

/** "today at 10:30 PM" / "tomorrow at 7:00 AM" / "Sat 24 Oct at 9:00 AM", in `tz`. */
export function describeInstant(at: string | Date, now: Date = new Date(), hour12?: boolean, tz?: string): string {
  const d = new Date(at);
  const a = zoned(d, tz);
  const n = zoned(now, tz);
  const clock = formatClock(hhmmOf(d, tz), hour12);
  const diff = Math.round((Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(n.year, n.month - 1, n.day)) / 86400000);
  if (diff === 0) return `today at ${clock}`;
  if (diff === 1) return `tomorrow at ${clock}`;
  return `${DAY_SHORT[a.weekday]} ${a.day} ${MONTH_SHORT[a.month - 1]} at ${clock}`;
}

export function personName(id: string, people: Person[]): string {
  return people.find(p => p.id === id)?.name ?? 'someone (removed)';
}

const SUN_WORD: Record<SunEvent, string> = { dawn: 'dawn', sunrise: 'sunrise', sunset: 'sunset', dusk: 'dusk' };

/** A window edge, split: a clock time, or a sun event and its minute offset. */
export function parseEdge(edge: string): { sun: SunEvent | null; offset: number; time: string } {
  const m = /^(dawn|sunrise|sunset|dusk)([+-]\d+)?$/.exec(edge.trim());
  if (!m) return { sun: null, offset: 0, time: edge };
  return { sun: m[1] as SunEvent, offset: m[2] ? parseInt(m[2], 10) : 0, time: '' };
}

export function sunEdge(event: SunEvent, offset = 0): string {
  return offset ? `${event}${offset > 0 ? '+' : ''}${offset}` : event;
}

/** "sunset" / "30 min after sunset" / "1 h before sunrise". */
export function describeSun(event: SunEvent, offset: number): string {
  if (!offset) return SUN_WORD[event];
  const n = Math.abs(offset);
  const amount = n % 60 === 0 ? `${n / 60} h` : n > 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${n} min`;
  return `${amount} ${offset < 0 ? 'before' : 'after'} ${SUN_WORD[event]}`;
}

export function describeTrigger(t: Trigger, people: Person[], now: Date = new Date(), hour12?: boolean, tz?: string): string {
  switch (t.type) {
    case 'once':
      return `Once, ${describeInstant(t.at, now, hour12, tz)}`;
    case 'weekly': {
      const days = describeDays(t.days);
      const lead = days === 'every day' ? 'Every day' : days.replace(/^on /, '').replace(/^./, c => c.toUpperCase());
      return `${lead} at ${formatClock(t.time, hour12)}`;
    }
    case 'sun': {
      const days = describeDays(t.days);
      const lead = days === 'every day' ? 'Every day' : days.replace(/^on /, '').replace(/^./, c => c.toUpperCase());
      return `${lead} at ${describeSun(t.event, t.offset_min)}`;
    }
    case 'arrive':
      if (t.who.kind === 'anyone') return 'When anyone arrives home';
      if (t.who.kind === 'everyone') return 'When the first person arrives home';
      return `When ${personName(t.who.person_id, people)} arrives home`;
    case 'leave':
      if (t.who.kind === 'anyone') return 'When anyone leaves';
      if (t.who.kind === 'everyone') return 'When everyone has left';
      return `When ${personName(t.who.person_id, people)} leaves`;
  }
}

/** "between 6:00 PM and midnight" / "between 10:00 PM and 6:00 AM". */
export function describeWindow(w: TimeWindow, hour12?: boolean): string {
  // Spell out both ends: "after 6 PM" would hide that the window closes at
  // midnight, and an arrival at 00:30 doesn't count.
  if (w.from === w.to) return 'at any time';
  if (w.from === 'sunset' && w.to === 'sunrise') return 'after dark';
  const end = (t: string) => {
    const e = parseEdge(t);
    if (e.sun) return describeSun(e.sun, e.offset);
    return t === '00:00' ? 'midnight' : formatClock(t, hour12);
  };
  return `between ${end(w.from)} and ${end(w.to)}`;
}

export function describeCondition(c: Condition, hour12?: boolean): string {
  const parts: string[] = [];
  if (c.window) parts.push(describeWindow(c.window, hour12));
  if (c.days) parts.push(describeDays(c.days));
  if (c.presence === 'someone_home') parts.push('if someone is home');
  if (c.presence === 'nobody_home') parts.push('if nobody is home');
  return parts.join(', ');
}

export function describeActions(actions: Action[], targets: Record<string, SwitchTarget>): string {
  const isCommand = (a: Action) => a.target.kind === 'command';
  const names = (state: Power) =>
    actions.filter(a => !isCommand(a) && a.state === state).map(a => targets[targetKey(a.target)]?.name ?? 'a removed device');
  const parts: string[] = [];
  const run = actions.filter(isCommand).map(a => targets[targetKey(a.target)]?.name ?? 'a removed command');
  const on = names('on');
  const off = names('off');
  if (run.length) parts.push(`run ${joinAnd(run)}`);
  if (on.length) parts.push(`turn on ${joinAnd(on)}`);
  if (off.length) parts.push(`turn off ${joinAnd(off)}`);
  return parts.join(', and ') || '…pick what to switch';
}

/** The whole card sentence: "When Tom arrives home after 6:00 PM → turn on Porch light". */
export function describeAutomation(
  a: Pick<Automation, 'trigger' | 'condition' | 'actions'>,
  people: Person[],
  targets: Record<string, SwitchTarget>,
  now?: Date,
  hour12?: boolean,
  tz?: string,
): { when: string; then: string } {
  const cond = describeCondition(a.condition, hour12);
  const when = describeTrigger(a.trigger, people, now, hour12, tz);
  return {
    when: cond ? `${when} ${cond}` : when,
    then: describeActions(a.actions, targets).replace(/^./, c => c.toUpperCase()),
  };
}

export const isTimer = (a: Pick<Automation, 'trigger'>) =>
  a.trigger.type === 'once' || a.trigger.type === 'weekly' || a.trigger.type === 'sun';

/** Automations that switch a given device, soonest first — for the device's timer sheet. */
export function automationsFor(all: Automation[], key: string): Automation[] {
  return all
    .filter(a => a.actions.some(x => targetKey(x.target) === key))
    .sort((a, b) => (a.next_fire_at ?? '9').localeCompare(b.next_fire_at ?? '9'));
}

/** The next pending timer for a device, if any (enabled, scheduled). */
export function nextTimerFor(all: Automation[], key: string): { automation: Automation; state: Power } | null {
  const a = automationsFor(all, key).find(x => x.enabled && isTimer(x) && x.next_fire_at);
  if (!a) return null;
  const action = a.actions.find(x => targetKey(x.target) === key)!;
  return { automation: a, state: action.state };
}

/** A one-shot timer that switches one device `minutes` from now. */
export function quickTimer(target: Target, state: Power, minutes: number, now: Date = new Date()): AutomationInput {
  return {
    name: '',
    enabled: true,
    trigger: { type: 'once', at: new Date(now.getTime() + minutes * 60000).toISOString() },
    condition: {},
    actions: [{ target, state }],
  };
}

/** The next occurrence of "HH:MM" in `tz` (today if still ahead, else tomorrow). */
export function nextLocalTime(hhmm: string, now: Date = new Date(), tz?: string): Date {
  const [h, m] = hhmm.split(':').map(n => parseInt(n, 10));
  const today = zoned(now, tz);
  for (let add = 0; add < 3; add++) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + add));
    const t = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, m, tz);
    if (t.getTime() > now.getTime()) return t;
  }
  return new Date(now.getTime() + 86400000);
}

/** This device's IANA zone, or null if the platform can't tell. */
export function deviceTimezone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** This device's IANA zone, falling back to UTC. */
export function browserTimezone(): string {
  return deviceTimezone() ?? 'UTC';
}

/** Normalise a typed MAC to aa:bb:cc:dd:ee:ff, or null (mirrors presence.rs). */
export function normalizeMac(raw: string): string | null {
  const hex = raw.replace(/[:\-.\s]/g, '').toLowerCase();
  if (!/^[0-9a-f]{12}$/.test(hex)) return null;
  const mac = hex.match(/../g)!.join(':');
  return mac === '00:00:00:00:00:00' || mac === 'ff:ff:ff:ff:ff:ff' ? null : mac;
}

/** Whether the builder's current draft can be saved. */
export function draftError(a: AutomationInput, now: Date = new Date()): string | null {
  if (a.actions.length === 0) return 'Pick at least one device.';
  if ((a.trigger.type === 'weekly' || a.trigger.type === 'sun') && a.trigger.days.length === 0) return 'Pick at least one day.';
  if (a.trigger.type === 'once' && new Date(a.trigger.at).getTime() < now.getTime() - 60000) return 'That time has already passed.';
  if (a.trigger.type === 'arrive' || a.trigger.type === 'leave') {
    if (a.condition.days && a.condition.days.length === 0) return 'Pick at least one day.';
  }
  return null;
}
