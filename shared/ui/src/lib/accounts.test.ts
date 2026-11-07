import { describe, expect, it } from 'vitest';
import { type AccountDetail, type AccountRow, deletionSummary, filterAccounts } from './accounts';

const row = (o: Partial<AccountRow>): AccountRow => ({
  id: 'u', name: 'N', email: 'n@x', profile_picture: null, created_at: '2026-11-01T00:00:00',
  google: false, password: true, app_admin: false, home_id: 'u', role: 'owner', home_owner_email: null,
  members: 0, counts: { devices: 0, online: 0, rooms: 0, automations: 0, open_alerts: 0 }, last_device_activity: null,
  ...o,
});

const accounts = [
  row({ id: 'ann', name: 'Ann Levi', email: 'ann@example.com', members: 1, counts: { devices: 3, online: 2, rooms: 1, automations: 0, open_alerts: 0 } }),
  row({ id: 'bob', name: 'Bob', email: 'bob@example.com', role: 'member', home_id: 'ann', home_owner_email: 'ann@example.com', counts: { devices: 3, online: 2, rooms: 1, automations: 0, open_alerts: 0 } }),
  row({ id: 'cat', name: 'Cat', email: 'cat@example.com' }),
  row({ id: 'tom', name: 'Tom', email: 'tom@nexora.app', app_admin: true }),
];
const ids = (rs: AccountRow[]) => rs.map(r => r.id);

describe('filterAccounts', () => {
  it('filters by what the account has', () => {
    expect(ids(filterAccounts(accounts, { filter: 'devices', query: '' }))).toEqual(['ann', 'bob']);
    expect(ids(filterAccounts(accounts, { filter: 'empty', query: '' }))).toEqual(['cat', 'tom']);
    expect(ids(filterAccounts(accounts, { filter: 'shared', query: '' }))).toEqual(['ann']);
    expect(ids(filterAccounts(accounts, { filter: 'joined', query: '' }))).toEqual(['bob']);
    expect(ids(filterAccounts(accounts, { filter: 'admins', query: '' }))).toEqual(['tom']);
  });

  it('searches names, emails and the home owner, case-insensitively', () => {
    expect(ids(filterAccounts(accounts, { filter: 'all', query: ' LEVI ' }))).toEqual(['ann']);
    // Bob is in Ann's home: searching her email finds him too.
    expect(ids(filterAccounts(accounts, { filter: 'all', query: 'ann@' }))).toEqual(['ann', 'bob']);
  });
});

describe('deletionSummary', () => {
  const detail = (a: AccountRow, deleting: AccountDetail['deleting']): AccountDetail =>
    ({ account: a, commands: 0, people: [], devices: [], deleting });

  it('says what goes with an owner', () => {
    expect(deletionSummary(detail(accounts[0], { home: true, members_moved: 1, devices_wiped: 3, allowed: true })))
      .toBe('Their home goes with them; 3 devices are wiped and released; 1 person goes back to their own home. This can\'t be undone.');
  });

  it('leaves the home of someone who joined it', () => {
    expect(deletionSummary(detail(accounts[1], { home: false, members_moved: 0, devices_wiped: 0, allowed: true })))
      .toBe('bob@example.com is a member in ann@example.com\'s home: only their account goes, the home stays.');
  });
});
