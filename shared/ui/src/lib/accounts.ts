// The accounts panel's data (backend/src/users/admin.rs) and its filtering,
// kept apart from components/AccountsPanel.tsx so it can be tested.

export type HomeCounts = { devices: number; online: number; rooms: number; automations: number; open_alerts: number };
export type HomeRole = 'owner' | 'admin' | 'member' | 'guest';

export type AccountRow = {
  id: string; name: string; email: string; profile_picture: string | null; created_at: string;
  google: boolean; password: boolean; app_admin: boolean;
  home_id: string; role: HomeRole; home_owner_email: string | null;
  members: number; counts: HomeCounts; last_device_activity: string | null;
};

export type AccountsOverview = {
  summary: { accounts: number; new_last_7_days: number; homes_with_devices: number; shared_homes: number; devices: number };
  accounts: AccountRow[];
};

export type AccountDetail = {
  account: AccountRow;
  commands: number;
  people: { id: string; name: string; email: string; role: HomeRole }[];
  devices: { id: string; name: string; room: string | null; status: string; last_seen_at: string | null; version: string | null; created_at: string }[];
  deleting: { home: boolean; members_moved: number; devices_wiped: number; allowed: boolean };
};

export type AccountFilter = 'all' | 'devices' | 'empty' | 'shared' | 'joined' | 'admins';

/** The rows a filter and a search (name, email, its home owner's email) leave. */
export function filterAccounts(accounts: AccountRow[], o: { filter: AccountFilter; query: string }): AccountRow[] {
  const q = o.query.trim().toLowerCase();
  return accounts.filter(a => {
    switch (o.filter) {
      case 'devices': if (a.counts.devices === 0) return false; break;
      case 'empty': if (a.counts.devices > 0) return false; break;
      case 'shared': if (a.role !== 'owner' || a.members === 0) return false; break;
      case 'joined': if (a.role === 'owner') return false; break;
      case 'admins': if (!a.app_admin) return false; break;
      default: break;
    }
    return !q || [a.name, a.email, a.home_owner_email, a.id].some(f => f?.toLowerCase().includes(q));
  });
}

/** What deleting this account does, in words, for the confirm dialog. */
export function deletionSummary(d: AccountDetail): string {
  const a = d.account;
  if (!d.deleting.home) {
    return `${a.email} is ${a.role === 'admin' ? 'an admin' : `a ${a.role}`} in ${a.home_owner_email ?? 'someone else'}'s home: only their account goes, the home stays.`;
  }
  const parts = [`Their home goes with them`];
  if (d.deleting.devices_wiped) parts.push(`${d.deleting.devices_wiped} ${d.deleting.devices_wiped === 1 ? 'device is' : 'devices are'} wiped and released`);
  if (d.deleting.members_moved) parts.push(`${d.deleting.members_moved} ${d.deleting.members_moved === 1 ? 'person goes' : 'people go'} back to their own home`);
  return `${parts.join('; ')}. This can't be undone.`;
}
