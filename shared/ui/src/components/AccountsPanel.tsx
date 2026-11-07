'use client';
// The accounts panel (app admins only, see backend/src/users/admin.rs): every
// account with its home at a glance, one account in detail, and deleting an
// account or a device in case of abuse.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { api } from '@nexora/ui/lib/api';
import { apiErrorMessage } from '@nexora/ui/lib/apiError';
import { confirmAction } from '@nexora/ui/components/ConfirmDialog';
import { Button, Choice, Note, Sheet, TextInput } from '@nexora/ui/components/AutomationUI';
import { parseUtc, timeAgo } from '@nexora/ui/lib/health';
import * as A from '@nexora/ui/lib/accounts';
import { FONT, T } from '@nexora/ui/tokens';

const card: React.CSSProperties = { padding: 18, border: `1px solid ${T.border}`, borderRadius: 14, background: T.surface };
const th: React.CSSProperties = {
  textAlign: 'left', padding: '10px 12px', fontSize: 12, fontWeight: 500, color: T.muted, borderBottom: `1px solid ${T.border}`, whiteSpace: 'nowrap',
};
const td: React.CSSProperties = { padding: '11px 12px', fontSize: 13, color: T.text2, borderBottom: `1px solid ${T.hairline}`, verticalAlign: 'top' };

const date = (ts: string) => new Date(parseUtc(ts)).toLocaleDateString(undefined, { dateStyle: 'medium' });
const ROLE: Record<A.HomeRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };
const STATUS_COLOR: Record<string, string> = { online: T.online, offline: T.danger };

function Chip({ children, color = T.muted }: { children: React.ReactNode; color?: string }) {
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 999, fontSize: 11,
      fontWeight: 500, color, background: `color-mix(in srgb, ${color} 14%, transparent)`, whiteSpace: 'nowrap',
    }}>{children}</span>
  );
}

function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 4, padding: 16 }}>
      <span style={{ fontSize: 12, color: T.muted }}>{label}</span>
      <span style={{ fontFamily: FONT.display, fontSize: 28, fontWeight: 600, color: T.text, lineHeight: 1.1 }}>{value}</span>
      {sub && <span style={{ fontSize: 12, color: T.faint }}>{sub}</span>}
    </div>
  );
}

function Avatar({ a, size = 32 }: { a: { name: string; email: string; profile_picture?: string | null }; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (a.profile_picture && !broken) {
    return <img src={a.profile_picture} alt="" width={size} height={size} referrerPolicy="no-referrer" onError={() => setBroken(true)} style={{ borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} />;
  }
  return (
    <span aria-hidden style={{
      width: size, height: size, borderRadius: '50%', background: T.border, flexShrink: 0, display: 'flex',
      alignItems: 'center', justifyContent: 'center', fontFamily: FONT.display, fontSize: 14, fontWeight: 600, color: T.text,
    }}>{(a.name.trim()[0] ?? a.email[0] ?? '?').toUpperCase()}</span>
  );
}

function SignIn({ a }: { a: A.AccountRow }) {
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
      {a.google && <Chip>Google</Chip>}
      {a.password && <Chip>Password</Chip>}
      {!a.google && !a.password && <Chip>Email code</Chip>}
    </span>
  );
}

function AccountSheet({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const [detail, setDetail] = useState<A.AccountDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(id);
  const reload = useCallback(() => {
    if (!id) return;
    api.get<A.AccountDetail>(`/admin/accounts/${id}`)
      .then(r => { if (current.current === id) setDetail(r.data); })
      .catch(() => { if (current.current === id) setFailed(true); });
  }, [id]);
  useEffect(() => {
    current.current = id;
    setDetail(null);
    setFailed(false);
    setError(null);
    reload();
  }, [id, reload]);

  const deleteDevice = async (device: A.AccountDetail['devices'][number]) => {
    if (!detail) return;
    const ok = await confirmAction({
      title: `Delete ${device.name}?`, confirmLabel: 'Delete device',
      message: `From ${detail.account.email}'s home. It wipes its Wi-Fi and login and has to be set up again; a unit we sold is released.`,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await api.delete(`/admin/devices/${device.id}`);
      reload();
      onChanged();
    } catch (e) {
      setError(apiErrorMessage(e, 'Couldn’t delete the device.'));
    } finally {
      setBusy(false);
    }
  };

  const deleteAccount = async () => {
    if (!detail) return;
    const ok = await confirmAction({
      title: `Delete ${detail.account.email}?`, confirmLabel: 'Delete account',
      message: A.deletionSummary(detail), typeToConfirm: detail.account.email,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await api.delete(`/admin/accounts/${detail.account.id}`);
      onChanged();
      onClose();
    } catch (e) {
      setError(apiErrorMessage(e, 'Couldn’t delete the account.'));
    } finally {
      setBusy(false);
    }
  };

  const a = detail?.account;
  return (
    <Sheet open={Boolean(id)} onClose={onClose} maxWidth={680} title={a?.name || a?.email || 'Account'} subtitle={a?.email}>
      {failed && <Note tone="error">Couldn&apos;t load this account.</Note>}
      {!detail && !failed && <div style={{ color: T.faint, fontSize: 14 }}>Loading…</div>}
      {detail && a && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 12, fontSize: 13 }}>
            {([
              ['Joined', `${date(a.created_at)} (${timeAgo(a.created_at)})`],
              ['Signs in with', <SignIn key="s" a={a} />],
              ['Home', a.role === 'owner' ? 'Their own' : `${ROLE[a.role]} in ${a.home_owner_email ?? 'another home'}`],
              ['Devices', `${a.counts.online} online of ${a.counts.devices}`],
              ['Rooms', a.counts.rooms],
              ['Automations', a.counts.automations],
              ['Commands', detail.commands],
              ['Open alerts', a.counts.open_alerts],
              ['Last device activity', a.last_device_activity ? timeAgo(a.last_device_activity) : 'never'],
              ['Account id', <span key="i" style={{ fontFamily: FONT.mono, fontSize: 11, wordBreak: 'break-all' }}>{a.id}</span>],
            ] as [string, React.ReactNode][]).map(([k, v]) => (
              <div key={k} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ fontSize: 11, color: T.muted }}>{k}</span>
                <span style={{ color: T.text }}>{v}</span>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600, color: T.text }}>People in the home</h3>
            {detail.people.map(p => (
              <div key={p.id} style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 }}>
                <Avatar a={p} size={26} />
                <span style={{ color: T.text, flex: 1, minWidth: 0 }}>
                  {p.name || p.email} <span style={{ color: T.faint }}>· {p.email}</span>
                </span>
                <Chip color={p.role === 'owner' ? T.accent : T.muted}>{ROLE[p.role]}</Chip>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600, color: T.text }}>Devices in the home</h3>
            {detail.devices.length === 0 ? <span style={{ fontSize: 13, color: T.faint }}>None.</span> : (
              <div style={{ border: `1px solid ${T.hairline}`, borderRadius: 10, overflow: 'hidden' }}>
                {detail.devices.map(d => (
                  <div key={d.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '9px 12px', borderBottom: `1px solid ${T.hairline}`, fontSize: 13 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 999, background: STATUS_COLOR[d.status] ?? T.faint, flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ color: T.text }}>{d.name}</div>
                      <div style={{ color: T.faint, fontSize: 12 }}>
                        {d.room ?? 'no room'} · {d.version ? <span style={{ fontFamily: FONT.mono }}>{d.version}</span> : 'version unknown'} · seen {timeAgo(d.last_seen_at)}
                      </div>
                    </div>
                    <button
                      type="button" disabled={busy} onClick={() => deleteDevice(d)} aria-label={`Delete ${d.name}`}
                      style={{ all: 'unset', cursor: busy ? 'default' : 'pointer', display: 'inline-flex', padding: 6, borderRadius: 8, color: T.danger }}
                    ><Trash2 size={16} /></button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {error && <Note tone="error">{error}</Note>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 14, borderTop: `1px solid ${T.hairline}` }}>
            <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600, color: T.danger }}>Delete this account</h3>
            {detail.deleting.allowed ? (
              <>
                <span style={{ fontSize: 13, color: T.muted }}>{A.deletionSummary(detail)}</span>
                <div><Button kind="danger" small disabled={busy} onClick={deleteAccount}>Delete account</Button></div>
              </>
            ) : (
              <span style={{ fontSize: 13, color: T.muted }}>This is an app admin. Take them out of NEXORA_APP_ADMINS first.</span>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}

export default function AccountsPanel() {
  const [data, setData] = useState<A.AccountsOverview | null>(null);
  const [missing, setMissing] = useState(false);
  const [stale, setStale] = useState(false);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<A.AccountFilter>('all');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    api.get<A.AccountsOverview>('/admin/accounts')
      .then(r => { setData(r.data); setStale(false); })
      .catch(e => {
        if ((e as { response?: { status?: number } })?.response?.status === 404) setMissing(true);
        else setStale(true);
      })
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => A.filterAccounts(data?.accounts ?? [], { filter, query }), [data, filter, query]);

  if (missing) return <Note tone="error">The accounts panel is for Nexora&apos;s admins.</Note>;
  if (!data) {
    return stale ? <Note tone="error">Couldn&apos;t reach the server.</Note> : <div style={{ color: T.faint }}>Loading…</div>;
  }
  const s = data.summary;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontFamily: FONT.display, fontSize: 28, margin: '0 0 6px', color: T.text, letterSpacing: '-0.02em' }}>Accounts</h1>
          <p style={{ margin: 0, color: T.muted, fontSize: 14 }}>
            Everyone with a Nexora account and what&apos;s in their home. Open one to see it in full, or to remove it in case of abuse.
          </p>
        </div>
        <Button small onClick={load} disabled={loading}>
          <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><RefreshCw size={14} />{loading ? 'Refreshing…' : 'Refresh'}</span>
        </Button>
      </div>
      {stale && <Note tone="warn">The last refresh failed, so this may be out of date.</Note>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <Stat label="Accounts" value={s.accounts} sub={`${s.new_last_7_days} new this week`} />
        <Stat label="Homes with devices" value={s.homes_with_devices} sub={`${s.devices} devices in all`} />
        <Stat label="Shared homes" value={s.shared_homes} sub="with more than one person" />
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <Choice<A.AccountFilter>
          value={filter} onChange={setFilter} size="sm"
          options={[
            { value: 'all', label: 'All' },
            { value: 'devices', label: 'With devices' },
            { value: 'empty', label: 'No devices' },
            { value: 'shared', label: 'Shared homes' },
            { value: 'joined', label: 'In someone’s home' },
            { value: 'admins', label: 'App admins' },
          ]}
        />
        <div style={{ width: 280, maxWidth: '100%' }}>
          <TextInput placeholder="Search name or email…" value={query} onChange={e => setQuery(e.target.value)} />
        </div>
      </div>

      <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 920 }}>
          <thead>
            <tr>{['Account', 'Signs in with', 'Home', 'Devices', 'Rooms', 'Automations', 'Alerts', 'Last activity', 'Joined'].map(h => <th key={h} style={th}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map(a => (
              <tr key={a.id} onClick={() => setOpen(a.id)} style={{ cursor: 'pointer' }}>
                <td style={td}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <Avatar a={a} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ color: T.text, fontWeight: 500, display: 'flex', gap: 6, alignItems: 'center' }}>
                        {a.name || '—'}{a.app_admin && <Chip color={T.accent}>App admin</Chip>}
                      </div>
                      <div style={{ color: T.faint, fontSize: 12 }}>{a.email}</div>
                    </div>
                  </div>
                </td>
                <td style={td}><SignIn a={a} /></td>
                <td style={td}>
                  {a.role === 'owner'
                    ? <span>Own{a.members > 0 && <span style={{ color: T.faint }}> · +{a.members} {a.members === 1 ? 'person' : 'people'}</span>}</span>
                    : <span>{ROLE[a.role]} <span style={{ color: T.faint }}>in {a.home_owner_email}</span></span>}
                </td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>
                  {a.counts.devices ? <>{a.counts.devices} <span style={{ color: T.faint }}>· {a.counts.online} online</span></> : <span style={{ color: T.faint }}>—</span>}
                </td>
                <td style={td}>{a.counts.rooms || <span style={{ color: T.faint }}>—</span>}</td>
                <td style={td}>{a.counts.automations || <span style={{ color: T.faint }}>—</span>}</td>
                <td style={td}>{a.counts.open_alerts ? <Chip color={T.warn}>{a.counts.open_alerts}</Chip> : <span style={{ color: T.faint }}>—</span>}</td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{a.last_device_activity ? timeAgo(a.last_device_activity) : <span style={{ color: T.faint }}>never</span>}</td>
                <td style={{ ...td, whiteSpace: 'nowrap' }} title={date(a.created_at)}>{timeAgo(a.created_at)}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td style={{ ...td, color: T.faint }} colSpan={9}>No accounts match.</td></tr>}
          </tbody>
        </table>
      </div>

      <AccountSheet id={open} onClose={() => setOpen(null)} onChanged={load} />
    </div>
  );
}
