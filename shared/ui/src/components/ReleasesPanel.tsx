'use client';
// The releases panel (app admins only, see backend/src/ota/rollouts.rs): roll
// the server's firmware release out to customers' devices in stages. Pick
// accounts and/or a percentage of the rest; a worker on the server sends it to
// a few devices a minute. Each device has 72 hours to get it: it's sent
// whenever it's online in that time and retried after a failure. The rollout
// pauses itself if too many devices fail.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { api } from '@nexora/ui/lib/api';
import { apiErrorMessage } from '@nexora/ui/lib/apiError';
import { confirmAction } from '@nexora/ui/components/ConfirmDialog';
import { Button, Label, Note, TextInput } from '@nexora/ui/components/AutomationUI';
import { parseUtc, timeAgo } from '@nexora/ui/lib/health';
import { type MonitoringOverview, type OwnerOption, ownerOptions } from '@nexora/ui/lib/monitoring';
import * as R from '@nexora/ui/lib/rollouts';
import { FONT, T } from '@nexora/ui/tokens';

const REFRESH_MS = 15_000;

const card: React.CSSProperties = { padding: 18, border: `1px solid ${T.border}`, borderRadius: 14, background: T.surface };
const mono: React.CSSProperties = { fontFamily: FONT.mono, fontSize: 12 };
const th: React.CSSProperties = {
  textAlign: 'left', padding: '8px 10px', fontSize: 12, fontWeight: 500, color: T.muted, borderBottom: `1px solid ${T.border}`, whiteSpace: 'nowrap',
};
const td: React.CSSProperties = { padding: '9px 10px', fontSize: 13, color: T.text2, borderBottom: `1px solid ${T.hairline}`, verticalAlign: 'top' };

const PART: Record<R.Part['key'], { label: string; color: string }> = {
  updated: { label: 'updated', color: T.online },
  already: { label: 'already on it', color: `color-mix(in srgb, ${T.online} 45%, ${T.surface2})` },
  sent: { label: 'installing', color: T.accent },
  waiting: { label: 'waiting to come online or retry', color: T.reconnecting },
  failed: { label: 'failed', color: T.danger },
  expired: { label: 'not online in 72 h', color: T.muted2 },
  skipped: { label: 'skipped', color: T.faint },
  unreached: { label: 'not reached yet', color: T.surface2 },
};

const STATUS: Record<R.RolloutStatus, { label: string; color: string }> = {
  active: { label: 'Rolling out', color: T.online },
  paused: { label: 'Paused', color: T.warn },
  done: { label: 'Finished', color: T.muted },
  cancelled: { label: 'Cancelled', color: T.faint },
};

const STATE_COLOR: Record<R.RolloutDeviceState, string> = {
  updated: T.online, sent: T.accent, waiting: T.reconnecting, failed: T.danger, expired: T.muted2, skipped: T.faint,
};
const STATE_LABEL: Record<R.RolloutDeviceState, string> = {
  updated: 'Updated', sent: 'Installing', waiting: 'Waiting', failed: 'Failed', expired: 'Not online in 72 h', skipped: 'Skipped',
};

const when = (ts: string) => new Date(parseUtc(ts)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function Chip({ children, color = T.muted }: { children: React.ReactNode; color?: string }) {
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 999, fontSize: 11,
      fontWeight: 500, color, background: `color-mix(in srgb, ${color} 14%, transparent)`, whiteSpace: 'nowrap',
    }}>{children}</span>
  );
}

function ProgressBar({ rollout }: { rollout: R.Rollout }) {
  const parts = R.progressParts(rollout);
  const total = Math.max(1, rollout.reach.devices);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', height: 14, borderRadius: 999, overflow: 'hidden', background: T.surface2 }}>
        {parts.filter(p => p.count > 0).map(p => (
          <div key={p.key} title={`${p.count} ${PART[p.key].label}`} style={{ flexGrow: p.count / total, flexBasis: 0, background: PART[p.key].color }} />
        ))}
      </div>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12, color: T.muted }}>
        {parts.filter(p => p.count > 0).map(p => (
          <span key={p.key} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <span style={{ width: 8, height: 8, borderRadius: 999, background: PART[p.key].color, border: p.key === 'unreached' ? `1px solid ${T.borderStrong}` : undefined }} />
            {p.count} {PART[p.key].label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Accounts chosen by email, from the homes that have devices. */
function AccountPicker({ owners, value, onChange, disabled }: {
  owners: OwnerOption[]; value: string[]; onChange: (ids: string[]) => void; disabled?: boolean;
}) {
  const byId = new Map(owners.map(o => [o.home_id, o]));
  const left = owners.filter(o => !value.includes(o.home_id));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <select
        aria-label="Add an account" value="" disabled={disabled || left.length === 0}
        onChange={e => e.target.value && onChange([...value, e.target.value])}
        style={{ padding: '11px 12px', borderRadius: 12, border: `1px solid ${T.border}`, background: T.surface2, color: T.muted, fontSize: 14, fontFamily: 'inherit' }}
      >
        <option value="">{left.length ? 'Add an account…' : 'No more accounts'}</option>
        {left.map(o => <option key={o.home_id} value={o.home_id}>{o.email} · {o.devices} {o.devices === 1 ? 'device' : 'devices'}</option>)}
      </select>
      {value.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {value.map(id => (
            <span key={id} style={{
              display: 'inline-flex', gap: 6, alignItems: 'center', padding: '4px 6px 4px 10px', borderRadius: 999,
              background: T.chip, color: T.text2, fontSize: 12,
            }}>
              {byId.get(id)?.email ?? id}
              <button
                type="button" aria-label="Remove" disabled={disabled} onClick={() => onChange(value.filter(v => v !== id))}
                style={{ all: 'unset', cursor: 'pointer', display: 'inline-flex', color: T.muted }}
              ><X size={13} /></button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

type Targets = { home_ids: string[]; percent: string; per_minute: string; max_failures: string };

const asNumber = (s: string) => (s.trim() === '' ? NaN : Number(s));

function targetProblem(t: Targets): string | null {
  const p = asNumber(t.percent);
  if (!Number.isInteger(p) || p < 0 || p > 100) return 'The percentage must be a whole number from 0 to 100.';
  const m = asNumber(t.per_minute);
  if (!Number.isInteger(m) || m < 1 || m > 500) return 'Devices per minute must be 1–500.';
  const f = asNumber(t.max_failures);
  if (!Number.isInteger(f) || f < 1 || f > 10000) return 'The failure limit must be 1–10000.';
  if (p === 0 && t.home_ids.length === 0) return 'Pick some accounts or a percentage.';
  return null;
}

/** Who these targets reach, read from the server as they change. */
function useReach(t: Targets, enabled: boolean): R.Reach | null {
  const [reach, setReach] = useState<R.Reach | null>(null);
  const percent = asNumber(t.percent);
  const ids = t.home_ids.join(',');
  useEffect(() => {
    if (!enabled || !Number.isInteger(percent) || percent < 0 || percent > 100) { setReach(null); return; }
    let live = true;
    const timer = setTimeout(() => {
      api.get<R.Reach>('/admin/rollouts/preview', { params: { percent, home_ids: ids } })
        .then(r => { if (live) setReach(r.data); })
        .catch(() => { if (live) setReach(null); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [enabled, percent, ids]);
  return reach;
}

function TargetFields({ t, set, owners, disabled }: {
  t: Targets; set: (t: Targets) => void; owners: OwnerOption[]; disabled?: boolean;
}) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <Label>Accounts that always get it</Label>
        <AccountPicker owners={owners} value={t.home_ids} onChange={home_ids => set({ ...t, home_ids })} disabled={disabled} />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <Label>Plus this share of everyone else</Label>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <input
            type="range" min={0} max={100} step={1} disabled={disabled} aria-label="Percentage"
            value={Number.isFinite(asNumber(t.percent)) ? asNumber(t.percent) : 0}
            onChange={e => set({ ...t, percent: e.target.value })}
            style={{ flex: 1, accentColor: T.accent }}
          />
          <div style={{ width: 84, display: 'flex', alignItems: 'center', gap: 4 }}>
            <TextInput type="number" min={0} max={100} value={t.percent} disabled={disabled} onChange={e => set({ ...t, percent: e.target.value })} />
            <span style={{ color: T.muted, fontSize: 13 }}>%</span>
          </div>
        </div>
        <span style={{ fontSize: 12, color: T.faint }}>Picked per account, the same ones each time: raising it adds accounts, never swaps them.</span>
      </div>
      <div style={{ display: 'flex', gap: 12 }}>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Label>Devices per minute</Label>
          <TextInput type="number" min={1} max={500} value={t.per_minute} disabled={disabled} onChange={e => set({ ...t, per_minute: e.target.value })} />
        </div>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Label>Pause after failures</Label>
          <TextInput type="number" min={1} max={10000} value={t.max_failures} disabled={disabled} onChange={e => set({ ...t, max_failures: e.target.value })} />
        </div>
      </div>
    </div>
  );
}

function ReachLine({ reach }: { reach: R.Reach | null }) {
  if (!reach) return <span style={{ fontSize: 13, color: T.faint }}>Working out who this reaches…</span>;
  return (
    <span style={{ fontSize: 13, color: T.text2 }}>
      Reaches <b>{reach.homes}</b> {reach.homes === 1 ? 'account' : 'accounts'} · <b>{reach.devices}</b> {reach.devices === 1 ? 'device' : 'devices'}
      {reach.on_release > 0 && <span style={{ color: T.muted }}> ({reach.on_release} already on this release)</span>}
    </span>
  );
}

const fromRollout = (r: R.Rollout): Targets => ({
  home_ids: r.homes.map(h => h.home_id), percent: String(r.percent), per_minute: String(r.per_minute), max_failures: String(r.max_failures),
});
const body = (t: Targets) => ({
  home_ids: t.home_ids, percent: asNumber(t.percent), per_minute: asNumber(t.per_minute), max_failures: asNumber(t.max_failures),
});

function StartRollout({ version, owners, onStarted }: { version: string; owners: OwnerOption[]; onStarted: () => void }) {
  const [t, setT] = useState<Targets>({ home_ids: [], percent: '0', per_minute: '20', max_failures: '5' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = targetProblem(t);
  const reach = useReach(t, true);

  const start = async () => {
    const ok = await confirmAction({
      title: `Roll out ${version}?`, tone: 'primary', confirmLabel: 'Start rollout',
      message: reach
        ? `It goes to ${reach.devices - reach.on_release} devices in ${reach.homes} accounts, ${t.per_minute} a minute. Devices restart to install it.`
        : 'Devices restart to install it.',
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/admin/rollouts', body(t));
      onStarted();
    } catch (e) {
      setError(apiErrorMessage(e, 'Couldn’t start the rollout.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: T.text }}>Start a rollout</h2>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: T.muted }}>
          Start small: a few accounts you trust, or a few percent. Each device has 72 hours to get it: it&apos;s sent
          whenever it&apos;s online then, and retried up to 5 times if it fails. You can widen, pause or cancel it at any time.
        </p>
      </div>
      <TargetFields t={t} set={setT} owners={owners} disabled={busy} />
      <ReachLine reach={reach} />
      {problem && t.home_ids.length + asNumber(t.percent) > 0 && <Note tone="warn">{problem}</Note>}
      {error && <Note tone="error">{error}</Note>}
      <div><Button kind="primary" disabled={busy || Boolean(problem)} onClick={start}>{busy ? 'Starting…' : 'Start rollout'}</Button></div>
    </section>
  );
}

function RolloutDevices({ id, refreshKey }: { id: string; refreshKey: number }) {
  const [rows, setRows] = useState<R.RolloutDevice[] | null>(null);
  useEffect(() => {
    let live = true;
    api.get<R.RolloutDevice[]>(`/admin/rollouts/${id}/devices`).then(r => { if (live) setRows(r.data); }).catch(() => { if (live) setRows([]); });
    return () => { live = false; };
  }, [id, refreshKey]);
  if (!rows) return <span style={{ fontSize: 13, color: T.faint }}>Loading…</span>;
  if (!rows.length) return <span style={{ fontSize: 13, color: T.faint }}>Nothing sent yet.</span>;
  return (
    <div style={{ overflowX: 'auto', maxHeight: 360, overflowY: 'auto', border: `1px solid ${T.hairline}`, borderRadius: 10 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
        <thead><tr>{['Device', 'Account', 'State', 'Tries', 'Window ends', 'Changed'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map(d => (
            <tr key={d.device_id}>
              <td style={td}>{d.device_name ?? <span style={{ color: T.faint }}>deleted</span>}</td>
              <td style={td}>{d.owner_email ?? '—'}</td>
              <td style={td}>
                <Chip color={STATE_COLOR[d.state]}>{STATE_LABEL[d.state]}</Chip>
                {d.detail && <div style={{ color: T.faint, fontSize: 12, marginTop: 4 }}>{d.detail}</div>}
              </td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>{d.attempts ? `${d.attempts} of 5` : '—'}</td>
              <td style={{ ...td, whiteSpace: 'nowrap', color: T.muted }}>
                {d.state === 'waiting' || d.state === 'sent' ? when(d.until) : '—'}
              </td>
              <td style={{ ...td, whiteSpace: 'nowrap' }} title={when(d.updated_at)}>{timeAgo(d.updated_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function OpenRollout({ rollout, owners, onChanged, refreshKey }: {
  rollout: R.Rollout; owners: OwnerOption[]; onChanged: () => void; refreshKey: number;
}) {
  const [t, setT] = useState<Targets>(() => fromRollout(rollout));
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showDevices, setShowDevices] = useState(false);
  // Follow the server while not editing.
  useEffect(() => { if (!editing) setT(fromRollout(rollout)); }, [rollout, editing]);
  const problem = targetProblem(t);
  const reach = useReach(t, editing);

  const put = async (change: object, done?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await api.put(`/admin/rollouts/${rollout.id}`, change);
      done?.();
      onChanged();
    } catch (e) {
      setError(apiErrorMessage(e, 'Couldn’t change the rollout.'));
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    const ok = await confirmAction({
      title: 'Cancel this rollout?', confirmLabel: 'Cancel rollout',
      message: 'Nothing more is sent, and no more retries. Devices already updated keep the release.',
    });
    if (ok) put({ status: 'cancelled' });
  };
  const s = STATUS[rollout.status];
  const share = R.onReleaseShare(rollout);

  return (
    <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: T.text }}>Rolling out <span style={mono}>{rollout.version}</span></h2>
            <Chip color={s.color}>{s.label}</Chip>
          </div>
          <span style={{ fontSize: 12, color: T.faint }}>
            Started {timeAgo(rollout.created_at)} by {rollout.created_by} · {rollout.per_minute} devices a minute · pauses after {rollout.max_failures} failures
          </span>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {rollout.status === 'active'
            ? <Button small disabled={busy} onClick={() => put({ status: 'paused' })}>Pause</Button>
            : <Button small kind="primary" disabled={busy} onClick={() => put({ status: 'active' })}>Resume</Button>}
          <Button small kind="danger" disabled={busy} onClick={cancel}>Cancel</Button>
        </div>
      </div>
      {rollout.status_reason && <Note tone="warn">{rollout.status_reason[0].toUpperCase() + rollout.status_reason.slice(1)}.</Note>}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, color: T.text2 }}>
          {rollout.homes.length > 0 && <>{rollout.homes.length} {rollout.homes.length === 1 ? 'account' : 'accounts'} + </>}
          {rollout.percent}% of everyone else: <b>{rollout.reach.devices}</b> devices in <b>{rollout.reach.homes}</b> accounts
        </span>
        {share !== null && <span style={{ fontSize: 13, color: T.muted }}>{Math.round(share * 100)}% on this release</span>}
      </div>
      <ProgressBar rollout={rollout} />

      {editing ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 4, borderTop: `1px solid ${T.hairline}` }}>
          <TargetFields t={t} set={setT} owners={owners} disabled={busy} />
          <ReachLine reach={reach} />
          {problem && <Note tone="warn">{problem}</Note>}
          <div style={{ display: 'flex', gap: 8 }}>
            <Button small kind="primary" disabled={busy || Boolean(problem)} onClick={() => put(body(t), () => setEditing(false))}>Save</Button>
            <Button small disabled={busy} onClick={() => { setEditing(false); setT(fromRollout(rollout)); }}>Discard</Button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button small onClick={() => setEditing(true)}>Change who gets it</Button>
          <Button small kind="ghost" onClick={() => setShowDevices(v => !v)}>{showDevices ? 'Hide devices' : 'Show devices'}</Button>
        </div>
      )}
      {error && <Note tone="error">{error}</Note>}
      {showDevices && <RolloutDevices id={rollout.id} refreshKey={refreshKey} />}
    </section>
  );
}

function PastRollouts({ rollouts }: { rollouts: R.Rollout[] }) {
  if (!rollouts.length) return null;
  return (
    <section style={{ ...card, padding: 0, overflowX: 'auto' }}>
      <h2 style={{ margin: 0, padding: '14px 18px 6px', fontSize: 15, fontWeight: 600, color: T.text }}>Earlier rollouts</h2>
      <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 720 }}>
        <thead><tr>{['Release', 'Status', 'Updated', 'Failed', 'Not online', 'Started'].map(h => <th key={h} style={{ ...th, paddingLeft: 18 }}>{h}</th>)}</tr></thead>
        <tbody>
          {rollouts.map(r => (
            <tr key={r.id}>
              <td style={{ ...td, paddingLeft: 18 }}><span style={mono}>{r.version}</span></td>
              <td style={{ ...td, paddingLeft: 18 }}>
                <Chip color={STATUS[r.status].color}>{STATUS[r.status].label}</Chip>
                {r.status_reason && <div style={{ color: T.faint, fontSize: 12, marginTop: 4 }}>{r.status_reason}</div>}
              </td>
              <td style={{ ...td, paddingLeft: 18 }}>{r.counts.updated}</td>
              <td style={{ ...td, paddingLeft: 18, color: r.counts.failed ? T.danger : T.text2 }}>{r.counts.failed}</td>
              <td style={{ ...td, paddingLeft: 18 }}>{r.counts.expired}</td>
              <td style={{ ...td, paddingLeft: 18, whiteSpace: 'nowrap' }} title={when(r.created_at)}>{timeAgo(r.created_at)} · {r.created_by}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export default function ReleasesPanel() {
  const [data, setData] = useState<R.RolloutsOverview | null>(null);
  const [owners, setOwners] = useState<OwnerOption[]>([]);
  const [missing, setMissing] = useState(false);
  const [stale, setStale] = useState(false);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);

  const load = useCallback(() => {
    setLoading(true);
    api.get<R.RolloutsOverview>('/admin/rollouts')
      .then(r => { setData(r.data); setStale(false); setTick(t => t + 1); })
      .catch(e => {
        if ((e as { response?: { status?: number } })?.response?.status === 404) setMissing(true);
        else setStale(true);
      })
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);
  // The accounts to pick from: every home with a device.
  useEffect(() => {
    api.get<MonitoringOverview>('/admin/monitoring').then(r => setOwners(ownerOptions(r.data.devices))).catch(() => {});
  }, []);

  const open = useMemo(() => data?.rollouts.find(R.isOpen) ?? null, [data]);
  const past = useMemo(() => data?.rollouts.filter(r => !R.isOpen(r)) ?? [], [data]);

  if (missing) return <Note tone="error">The releases panel is for Nexora&apos;s admins.</Note>;
  if (!data) {
    return stale
      ? <Note tone="error">Couldn&apos;t reach the server. Trying again every 15 seconds.</Note>
      : <div style={{ color: T.faint }}>Loading…</div>;
  }
  const { release, fleet } = data;
  const fleetShare = fleet.devices ? fleet.on_release / fleet.devices : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontFamily: FONT.display, fontSize: 28, margin: '0 0 6px', color: T.text, letterSpacing: '-0.02em' }}>Releases</h1>
          <p style={{ margin: 0, color: T.muted, fontSize: 14 }}>
            Roll this server&apos;s firmware out to customers&apos; devices in stages. Devices update on their own, a few a minute.
          </p>
        </div>
        <Button small onClick={load} disabled={loading}>
          <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><RefreshCw size={14} />{loading ? 'Refreshing…' : 'Refresh'}</span>
        </Button>
      </div>
      {stale && <Note tone="warn">The last refresh failed, so this may be out of date.</Note>}

      <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {release ? (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'baseline' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 12, color: T.muted }}>This server&apos;s release</span>
                <span style={{ ...mono, fontSize: 18, color: T.text }}>{release.version}</span>
                <span style={{ fontSize: 12, color: T.faint }}>Boards: {release.boards.join(', ') || 'none'}</span>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontFamily: FONT.display, fontSize: 28, fontWeight: 600, color: T.text }}>{fleet.on_release} <span style={{ fontSize: 16, color: T.muted }}>/ {fleet.devices}</span></div>
                <div style={{ fontSize: 12, color: T.muted }}>devices run it</div>
              </div>
            </div>
            <div style={{ height: 8, borderRadius: 999, background: T.surface2, overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${fleetShare * 100}%`, background: T.accent, borderRadius: 999 }} />
            </div>
          </>
        ) : (
          <Note tone="warn">This server has no firmware release, so there&apos;s nothing to roll out.</Note>
        )}
      </section>

      {open && <OpenRollout rollout={open} owners={owners} onChanged={load} refreshKey={tick} />}
      {!open && release && <StartRollout version={release.version} owners={owners} onStarted={load} />}
      <PastRollouts rollouts={past} />
    </div>
  );
}
