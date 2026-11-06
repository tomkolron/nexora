'use client';
// The monitoring panel (app admins only, see backend/src/monitoring.rs): every
// customer device across every home, the firmware each one runs, its uptime
// log and the alerts its home has been shown. From a device's sheet: send it
// a firmware update, restart it, and read its log.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '@nexora/ui/lib/api';
import { apiErrorMessage } from '@nexora/ui/lib/apiError';
import { confirmAction } from '@nexora/ui/components/ConfirmDialog';
import { Button, Choice, Note, Sheet, TextInput } from '@nexora/ui/components/AutomationUI';
import { SEVERITY_COLOR, SEVERITY_LABEL, type Severity, formatUptime, parseUtc, timeAgo } from '@nexora/ui/lib/health';
import { FONT, T } from '@nexora/ui/tokens';

type Severities = { critical: number; warning: number; info: number };
type Status = 'online' | 'offline' | 'unknown';
type Device = {
  id: string; name: string; home_id: string; owner_name: string; owner_email: string;
  model: string | null; serial: string | null; created_at: string;
  status: Status; status_changed_at: string | null; last_seen_at: string | null;
  uptime_s: number | null; rssi: number | null; free_heap: number | null; min_free_heap: number | null;
  reset_reason: string | null;
  version: string | null; target_version: string | null; ota_status: string | null; ota_error: string | null;
  open_alerts: Severities;
};
type Alert = {
  id: string; home_id: string; owner_name: string; owner_email: string;
  subject_kind: string; subject_id: string; subject_name: string | null;
  code: string; severity: Severity; title: string; detail: string;
  first_seen_at: string; last_seen_at: string; resolved_at: string | null; dismissed_at: string | null;
};
type Overview = {
  summary: {
    homes: number; devices: number; online: number; offline: number; unknown: number;
    alerts: Severities; versions: { version: string | null; devices: number }[]; newest_version: string | null;
  };
  devices: Device[];
  alerts: Alert[];
};
type Detail = {
  device: Device;
  events: { kind: 'connect' | 'disconnect' | 'reboot'; detail: string | null; created_at: string }[];
  alerts: Alert[];
  updates: { version: string; phase: string; detail: string | null; created_at: string }[];
};

const REFRESH_MS = 30_000;
/** How often an open device sheet re-reads the device's log. */
const LOG_POLL_MS = 3_000;
const DAY = 86_400_000;
const STRIP_DAYS = 7;

const STATUS: Record<Status, { label: string; color: string }> = {
  online: { label: 'Online', color: T.online },
  offline: { label: 'Offline', color: T.danger },
  unknown: { label: 'Never connected', color: T.faint },
};

const card: React.CSSProperties = { padding: 18, border: `1px solid ${T.border}`, borderRadius: 14, background: T.surface };
const th: React.CSSProperties = {
  textAlign: 'left', padding: '10px 12px', fontSize: 12, fontWeight: 500, color: T.muted,
  borderBottom: `1px solid ${T.border}`, whiteSpace: 'nowrap',
};
const td: React.CSSProperties = { padding: '11px 12px', fontSize: 13, color: T.text2, borderBottom: `1px solid ${T.hairline}`, verticalAlign: 'top' };
const mono: React.CSSProperties = { fontFamily: FONT.mono, fontSize: 12 };

const when = (ts: string) => new Date(parseUtc(ts)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const kb = (b: number | null) => (b === null ? '—' : `${Math.round(b / 1024)} KB`);
const worst = (s: Severities): Severity | null => (s.critical ? 'critical' : s.warning ? 'warning' : s.info ? 'info' : null);

function Dot({ color }: { color: string }) {
  return <span style={{ width: 8, height: 8, borderRadius: 999, background: color, display: 'inline-block', flexShrink: 0 }} />;
}

function Chip({ children, color = T.muted }: { children: React.ReactNode; color?: string }) {
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 999, fontSize: 11,
      fontWeight: 500, color, background: `color-mix(in srgb, ${color} 14%, transparent)`, whiteSpace: 'nowrap',
    }}>{children}</span>
  );
}

function Stat({ label, value, sub, color = T.text }: { label: string; value: React.ReactNode; sub?: React.ReactNode; color?: string }) {
  return (
    <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 4, padding: 16 }}>
      <span style={{ fontSize: 12, color: T.muted }}>{label}</span>
      <span style={{ fontFamily: FONT.display, fontSize: 28, fontWeight: 600, color, lineHeight: 1.1 }}>{value}</span>
      {sub && <span style={{ fontSize: 12, color: T.faint }}>{sub}</span>}
    </div>
  );
}

function AlertCounts({ s }: { s: Severities }) {
  const parts = (['critical', 'warning', 'info'] as const).filter(k => s[k] > 0);
  if (!parts.length) return <span style={{ color: T.faint }}>—</span>;
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
      {parts.map(k => <Chip key={k} color={SEVERITY_COLOR[k]}>{s[k]} {SEVERITY_LABEL[k].toLowerCase()}</Chip>)}
    </span>
  );
}

function VersionCell({ d, newest }: { d: Device; newest: string | null }) {
  if (!d.version) return <span style={{ color: T.faint }}>not reported</span>;
  const updating = ['pending', 'downloading', 'applied'].includes(d.ota_status ?? '');
  const failed = d.ota_status === 'failed' || d.ota_status === 'rolled_back';
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={mono}>{d.version}</span>
      {updating && <Chip color={T.reconnecting}>updating{d.target_version ? ` → ${d.target_version}` : ''}</Chip>}
      {failed && <Chip color={T.danger}>{d.ota_status === 'rolled_back' ? 'rolled back' : 'update failed'}</Chip>}
      {!updating && !failed && newest && d.version !== newest && <Chip color={T.warn}>behind</Chip>}
    </span>
  );
}

/** Online/offline over the last week, from the connect/disconnect log. */
function UptimeStrip({ detail }: { detail: Detail }) {
  const now = Date.now();
  const start = now - STRIP_DAYS * DAY;
  const changes = detail.events
    .filter(e => e.kind !== 'reboot')
    .map(e => ({ at: parseUtc(e.created_at), up: e.kind === 'connect' }))
    .sort((a, b) => a.at - b.at);
  const before = changes.filter(c => c.at <= start).pop();
  const inWindow = changes.filter(c => c.at > start);
  const added = parseUtc(detail.device.created_at);
  // Before the first change we know of: the opposite of it, or nothing known.
  let state: boolean | null = before ? before.up : inWindow.length ? !inWindow[0].up : detail.device.status === 'online' ? true : null;
  let t = start;
  const segs: { from: number; to: number; up: boolean | null }[] = [];
  for (const c of inWindow) {
    segs.push({ from: t, to: c.at, up: t < added ? null : state });
    t = c.at;
    state = c.up;
  }
  segs.push({ from: t, to: now, up: detail.device.status === 'unknown' ? null : detail.device.status === 'online' });
  const known = segs.filter(s => s.up !== null).reduce((n, s) => n + (s.to - Math.max(s.from, added)), 0);
  const up = segs.filter(s => s.up).reduce((n, s) => n + (s.to - Math.max(s.from, added)), 0);
  const reboots = detail.events.filter(e => e.kind === 'reboot' && parseUtc(e.created_at) > start);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: T.muted }}>
        <span>Last {STRIP_DAYS} days</span>
        <span>{known > 0 ? `${((up / known) * 100).toFixed(1)}% online` : 'no data'}</span>
      </div>
      <div style={{ position: 'relative', height: 22, borderRadius: 6, overflow: 'hidden', background: T.surface2, display: 'flex' }}>
        {segs.map((s, i) => (
          <div
            key={i}
            title={`${s.up === null ? 'Unknown' : s.up ? 'Online' : 'Offline'}: ${new Date(s.from).toLocaleString()} – ${new Date(s.to).toLocaleString()}`}
            style={{ flexGrow: s.to - s.from, flexBasis: 0, background: s.up === null ? T.surface2 : s.up ? T.online : T.danger, opacity: s.up === null ? 1 : 0.85 }}
          />
        ))}
        {reboots.map((r, i) => (
          <div
            key={`r${i}`} title={`Reboot${r.detail ? ` (${r.detail})` : ''}: ${when(r.created_at)}`}
            style={{ position: 'absolute', top: 0, bottom: 0, width: 2, background: T.warn, left: `${((parseUtc(r.created_at) - start) / (now - start)) * 100}%` }}
          />
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: T.faint }}>
        <span>{new Date(start).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
        <span style={{ display: 'flex', gap: 12 }}>
          <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}><Dot color={T.online} />online</span>
          <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}><Dot color={T.danger} />offline</span>
          <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}><Dot color={T.warn} />reboot</span>
        </span>
        <span>now</span>
      </div>
    </div>
  );
}

const EVENT_LABEL = { connect: 'Connected', disconnect: 'Disconnected', reboot: 'Rebooted' } as const;
const EVENT_COLOR = { connect: T.online, disconnect: T.danger, reboot: T.warn } as const;

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 style={{ margin: '4px 0 0', fontSize: 13, fontWeight: 600, color: T.text }}>{children}</h3>;
}

type LogLine = { at: string; text: string };

/** The device's last log lines, read every few seconds while shown. */
function DeviceLog({ id, online }: { id: string; online: boolean }) {
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    const read = () => api.get<{ lines: LogLine[] }>(`/admin/monitoring/devices/${id}/logs`)
      .then(r => { if (live) setLines(r.data.lines); })
      .catch(() => { if (live) setLines(l => l ?? []); });
    read();
    const t = setInterval(read, LOG_POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, [id]);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [lines?.length]);
  const ask = () => {
    setAsked('Asked; the answer shows up here in a few seconds.');
    api.post(`/admin/monitoring/devices/${id}/logs/request`)
      .catch(e => setAsked(apiErrorMessage(e, 'Couldn’t reach the device.')));
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: T.muted }}>
          What it has logged since the server started{lines?.length ? ` · ${lines.length} lines` : ''}
        </span>
        <Button small onClick={ask} disabled={!online}>Ask for system info</Button>
      </div>
      {asked && <span style={{ fontSize: 12, color: T.faint }}>{asked}</span>}
      <div
        ref={box}
        style={{
          maxHeight: 240, minHeight: 72, overflowY: 'auto', padding: '8px 12px', borderRadius: 10, background: T.bgSunken,
          border: `1px solid ${T.hairline}`, fontFamily: FONT.mono, fontSize: 12, color: T.text2, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
        }}
      >
        {lines === null ? <span style={{ color: T.faint }}>Loading…</span>
          : lines.length === 0 ? <span style={{ color: T.faint }}>{online ? 'Nothing logged yet. Ask it for its system info.' : 'Nothing logged yet.'}</span>
          : lines.map((l, i) => (
            <div key={i}>
              <span style={{ color: T.faint }}>{new Date(parseUtc(l.at)).toLocaleTimeString()}  </span>{l.text}
            </div>
          ))}
      </div>
    </div>
  );
}

type Done = { tone: 'info' | 'error'; text: string };

function DeviceSheet({ id, newest, onClose, onChanged }: {
  id: string | null; newest: string | null; onClose: () => void; onChanged: () => void;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<'update' | 'restart' | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const reload = useCallback(() => {
    if (!id) return;
    api.get<Detail>(`/admin/monitoring/devices/${id}`).then(r => setDetail(r.data)).catch(() => setFailed(true));
  }, [id]);
  useEffect(() => {
    setDetail(null);
    setFailed(false);
    setDone(null);
    reload();
  }, [reload]);
  const d = detail?.device;

  const act = async (kind: 'update' | 'restart') => {
    if (!d) return;
    const ok = await confirmAction(kind === 'update'
      ? {
        title: `Update ${d.name}?`, tone: 'primary', confirmLabel: 'Update',
        message: `Sends it its settings and this server's firmware, in ${d.owner_email}'s home. It restarts if new firmware is installed.`,
      }
      : {
        title: `Restart ${d.name}?`, tone: 'primary', confirmLabel: 'Restart',
        message: `In ${d.owner_email}'s home. It's offline for a few seconds.`,
      });
    if (!ok) return;
    setBusy(kind);
    setDone(null);
    try {
      const r = await api.post<{ settingsOnly?: boolean }>(`/admin/monitoring/devices/${d.id}/${kind}`);
      setDone({
        tone: 'info',
        text: kind === 'restart'
          ? 'Restart sent. It should reconnect within a minute.'
          : r.data.settingsOnly
            ? 'It already runs this server’s firmware, so only its settings were sent.'
            : d.status === 'online'
              ? 'Firmware update sent. Its progress shows under Updates.'
              : 'Update queued. It installs the next time the device comes online.',
      });
      setTimeout(() => { reload(); onChanged(); }, 4000);
    } catch (e) {
      setDone({ tone: 'error', text: apiErrorMessage(e, kind === 'update' ? 'Couldn’t send the update.' : 'Couldn’t reach the device.') });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Sheet open={Boolean(id)} onClose={onClose} maxWidth={640} title={d?.name ?? 'Device'} subtitle={d ? `${d.owner_name} · ${d.owner_email}` : undefined}>
      {failed && <Note tone="error">Couldn&apos;t load this device.</Note>}
      {!detail && !failed && <div style={{ color: T.faint, fontSize: 14 }}>Loading…</div>}
      {detail && d && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 12, fontSize: 13 }}>
            {[
              ['Status', <span key="s" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><Dot color={STATUS[d.status].color} />{STATUS[d.status].label}</span>],
              ['Firmware', <VersionCell key="v" d={d} newest={newest} />],
              ['Uptime', formatUptime(d.uptime_s)],
              ['Last seen', timeAgo(d.last_seen_at)],
              ['Signal', d.rssi === null ? '—' : `${d.rssi} dBm`],
              ['Free heap', `${kb(d.free_heap)} (min ${kb(d.min_free_heap)})`],
              ['Last reset', d.reset_reason ?? '—'],
              ['Product', d.model ? `${d.model}${d.serial ? ` · ${d.serial}` : ''}` : 'self-built'],
            ].map(([k, v]) => (
              <div key={k as string} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ fontSize: 11, color: T.muted }}>{k}</span>
                <span style={{ color: T.text }}>{v}</span>
              </div>
            ))}
          </div>
          {d.ota_error && <Note tone="error">Last update error: {d.ota_error}</Note>}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button small kind="primary" disabled={busy !== null} onClick={() => act('update')}>
              {busy === 'update' ? 'Sending…' : 'Update firmware'}
            </Button>
            <Button small disabled={busy !== null || d.status !== 'online'} onClick={() => act('restart')}>
              {busy === 'restart' ? 'Sending…' : 'Restart'}
            </Button>
          </div>
          {done && <Note tone={done.tone}>{done.text}</Note>}

          <SectionTitle>Device log</SectionTitle>
          <DeviceLog id={d.id} online={d.status === 'online'} />

          <SectionTitle>Uptime</SectionTitle>
          <UptimeStrip detail={detail} />

          <SectionTitle>Alerts</SectionTitle>
          {detail.alerts.length === 0 ? <span style={{ fontSize: 13, color: T.faint }}>None in the last 30 days.</span> : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {detail.alerts.map(a => (
                <div key={a.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 13, opacity: a.resolved_at ? 0.6 : 1 }}>
                  <span style={{ paddingTop: 5 }}><Dot color={SEVERITY_COLOR[a.severity]} /></span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span style={{ color: T.text }}>{a.title}</span>
                    <span style={{ color: T.faint, fontSize: 12 }}>
                      {when(a.first_seen_at)} · {a.resolved_at ? `resolved ${timeAgo(a.resolved_at)}` : a.dismissed_at ? 'open, dismissed by the user' : 'open'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {detail.updates.length > 0 && (
            <>
              <SectionTitle>Updates</SectionTitle>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {detail.updates.map((u, i) => (
                  <div key={i} style={{ display: 'flex', gap: 10, fontSize: 12, color: T.text2 }}>
                    <span style={{ color: T.faint, minWidth: 140 }}>{when(u.created_at)}</span>
                    <span style={mono}>{u.version}</span>
                    <span>{u.phase}{u.detail ? ` · ${u.detail}` : ''}</span>
                  </div>
                ))}
              </div>
            </>
          )}

          <SectionTitle>Connection log</SectionTitle>
          {detail.events.length === 0 ? <span style={{ fontSize: 13, color: T.faint }}>Nothing recorded yet.</span> : (
            <div style={{ display: 'flex', flexDirection: 'column', maxHeight: 260, overflowY: 'auto', borderRadius: 10, background: T.surface2, padding: '6px 0' }}>
              {detail.events.map((e, i) => (
                <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '5px 12px', fontSize: 12 }}>
                  <Dot color={EVENT_COLOR[e.kind]} />
                  <span style={{ color: T.faint, minWidth: 140 }}>{when(e.created_at)}</span>
                  <span style={{ color: T.text2 }}>{EVENT_LABEL[e.kind] ?? e.kind}{e.detail ? ` · ${e.detail}` : ''}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

type Tab = 'devices' | 'alerts';
type StatusFilter = 'all' | Status | 'alerts' | 'behind';

export default function MonitoringPanel() {
  const [data, setData] = useState<Overview | null>(null);
  const [missing, setMissing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<Tab>('devices');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');
  /** A home's id: only its devices and alerts. */
  const [owner, setOwner] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    api.get<Overview>('/admin/monitoring')
      .then(r => setData(r.data))
      .catch(() => setMissing(true))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const newest = data?.summary.newest_version ?? null;
  const q = query.trim().toLowerCase();
  const matches = (...fields: (string | null)[]) => !q || fields.some(f => f?.toLowerCase().includes(q));
  const devices = useMemo(() => (data?.devices ?? []).filter(d => {
    if (filter === 'alerts' && !worst(d.open_alerts)) return false;
    if (filter === 'behind' && (!d.version || d.version === newest)) return false;
    if ((filter === 'online' || filter === 'offline' || filter === 'unknown') && d.status !== filter) return false;
    if (owner && d.home_id !== owner) return false;
    return matches(d.name, d.owner_name, d.owner_email, d.version, d.model, d.serial, d.id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [data, filter, q, newest, owner]);
  const alerts = useMemo(
    () => (data?.alerts ?? []).filter(a => (!owner || a.home_id === owner) && matches(a.title, a.owner_name, a.owner_email, a.subject_name, a.code)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, q, owner],
  );
  const owners = useMemo(() => {
    const m = new Map<string, { email: string; name: string; devices: number }>();
    for (const d of data?.devices ?? []) {
      const o = m.get(d.home_id) ?? { email: d.owner_email, name: d.owner_name, devices: 0 };
      o.devices += 1;
      m.set(d.home_id, o);
    }
    return Array.from(m.entries()).sort((a, b) => a[1].email.localeCompare(b[1].email));
  }, [data]);

  if (missing) return <Note tone="error">The monitoring panel is for Nexora&apos;s admins.</Note>;
  if (!data) return <div style={{ color: T.faint }}>Loading…</div>;
  const s = data.summary;
  const maxVersion = Math.max(1, ...s.versions.map(v => v.devices));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontFamily: FONT.display, fontSize: 28, margin: '0 0 6px', color: T.text, letterSpacing: '-0.02em' }}>Monitoring</h1>
          <p style={{ margin: 0, color: T.muted, fontSize: 14 }}>
            Every customer device: the firmware it runs, how it&apos;s been staying online, and the alerts its home sees.
          </p>
        </div>
        <Button small onClick={load} disabled={loading}>
          <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><RefreshCw size={14} />{loading ? 'Refreshing…' : 'Refresh'}</span>
        </Button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <Stat label="Devices" value={s.devices} sub={`in ${s.homes} ${s.homes === 1 ? 'home' : 'homes'}`} />
        <Stat label="Online" value={s.online} color={T.online} sub={s.devices ? `${Math.round((s.online / s.devices) * 100)}% of devices` : undefined} />
        <Stat label="Offline" value={s.offline} color={s.offline ? T.danger : T.text} sub={s.unknown ? `${s.unknown} never connected` : undefined} />
        <Stat
          label="Open alerts" value={s.alerts.critical + s.alerts.warning + s.alerts.info}
          color={s.alerts.critical ? T.danger : s.alerts.warning ? T.warn : T.text}
          sub={`${s.alerts.critical} critical · ${s.alerts.warning} warning`}
        />
      </div>

      <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: T.text }}>Firmware versions</h2>
          {newest && <span style={{ fontSize: 12, color: T.muted }}>newest seen: <span style={mono}>{newest}</span></span>}
        </div>
        {s.versions.length === 0 && <span style={{ fontSize: 13, color: T.faint }}>No devices yet.</span>}
        {s.versions.map(v => (
          <button
            key={v.version ?? '-'} type="button"
            onClick={() => { setTab('devices'); setQuery(v.version ?? ''); setFilter('all'); }}
            style={{ all: 'unset', cursor: 'pointer', display: 'grid', gridTemplateColumns: '110px 1fr 70px', gap: 12, alignItems: 'center', fontSize: 13 }}
          >
            <span style={{ ...mono, color: v.version ? T.text : T.faint }}>{v.version ?? 'not reported'}</span>
            <span style={{ height: 10, borderRadius: 999, background: T.surface2, overflow: 'hidden' }}>
              <span style={{
                display: 'block', height: '100%', borderRadius: 999, width: `${(v.devices / maxVersion) * 100}%`,
                background: v.version === newest ? T.accent : v.version ? T.warn : T.faint,
              }} />
            </span>
            <span style={{ color: T.muted, textAlign: 'right' }}>{v.devices} {v.devices === 1 ? 'device' : 'devices'}</span>
          </button>
        ))}
      </section>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <Choice<Tab>
          value={tab} onChange={setTab} size="sm"
          options={[
            { value: 'devices', label: `Devices (${data.devices.length})` },
            { value: 'alerts', label: `Alerts (${data.alerts.length})` },
          ]}
        />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: '1 1 420px', justifyContent: 'flex-end' }}>
          <select
            aria-label="Owner" value={owner} onChange={e => setOwner(e.target.value)}
            style={{
              flex: '1 1 200px', maxWidth: 280, padding: '11px 12px', borderRadius: 12, border: `1px solid ${owner ? T.accent : T.border}`,
              background: T.surface2, color: owner ? T.text : T.muted, fontSize: 14, fontFamily: 'inherit',
            }}
          >
            <option value="">All owners ({owners.length})</option>
            {owners.map(([home, o]) => <option key={home} value={home}>{o.email} · {o.devices} {o.devices === 1 ? 'device' : 'devices'}</option>)}
          </select>
          <div style={{ flex: '1 1 200px', maxWidth: 280 }}>
            <TextInput placeholder="Search device, owner, email, version…" value={query} onChange={e => setQuery(e.target.value)} />
          </div>
        </div>
      </div>

      {tab === 'devices' && (
        <>
          <Choice<StatusFilter>
            value={filter} onChange={setFilter} size="sm"
            options={[
              { value: 'all', label: 'All' },
              { value: 'online', label: 'Online' },
              { value: 'offline', label: 'Offline' },
              { value: 'unknown', label: 'Never connected' },
              { value: 'alerts', label: 'With alerts' },
              { value: 'behind', label: 'Behind newest' },
            ]}
          />
          <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 900 }}>
              <thead>
                <tr>{['Device', 'Home', 'Status', 'Firmware', 'Uptime', 'Signal', 'Free heap', 'Alerts'].map(h => <th key={h} style={th}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {devices.map(d => (
                  <tr key={d.id} onClick={() => setOpen(d.id)} style={{ cursor: 'pointer' }}>
                    <td style={td}>
                      <div style={{ color: T.text, fontWeight: 500 }}>{d.name}</div>
                      <div style={{ color: T.faint, fontSize: 12 }}>{d.model ?? 'self-built'}</div>
                    </td>
                    <td style={td}>
                      <div style={{ color: T.text2 }}>{d.owner_name || '—'}</div>
                      <div style={{ color: T.faint, fontSize: 12 }}>{d.owner_email}</div>
                    </td>
                    <td style={td}>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', whiteSpace: 'nowrap' }}><Dot color={STATUS[d.status].color} />{STATUS[d.status].label}</div>
                      <div style={{ color: T.faint, fontSize: 12 }}>{d.status === 'online' ? `seen ${timeAgo(d.last_seen_at)}` : d.status_changed_at ? `since ${timeAgo(d.status_changed_at)}` : ''}</div>
                    </td>
                    <td style={td}><VersionCell d={d} newest={newest} /></td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      <div>{d.status === 'online' ? formatUptime(d.uptime_s) : '—'}</div>
                      {d.reset_reason && <div style={{ color: T.faint, fontSize: 12 }}>{d.reset_reason}</div>}
                    </td>
                    <td style={{ ...td, whiteSpace: 'nowrap', color: d.rssi !== null && d.rssi <= -80 ? T.warn : T.text2 }}>{d.rssi === null ? '—' : `${d.rssi} dBm`}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{kb(d.free_heap)}</td>
                    <td style={td}><AlertCounts s={d.open_alerts} /></td>
                  </tr>
                ))}
                {devices.length === 0 && <tr><td style={{ ...td, color: T.faint }} colSpan={8}>No devices match.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'alerts' && (
        <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 820 }}>
            <thead>
              <tr>{['Severity', 'Alert', 'Device', 'Home', 'Since'].map(h => <th key={h} style={th}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {alerts.map(a => (
                <tr
                  key={a.id}
                  onClick={a.subject_kind === 'device' && a.subject_name ? () => setOpen(a.subject_id) : undefined}
                  style={{ cursor: a.subject_kind === 'device' && a.subject_name ? 'pointer' : 'default' }}
                >
                  <td style={td}><Chip color={SEVERITY_COLOR[a.severity]}>{SEVERITY_LABEL[a.severity]}</Chip></td>
                  <td style={td}>
                    <div style={{ color: T.text }}>{a.title}</div>
                    <div style={{ color: T.faint, fontSize: 12, maxWidth: 360 }}>{a.detail}</div>
                    {a.dismissed_at && <div style={{ marginTop: 4 }}><Chip>dismissed by the user</Chip></div>}
                  </td>
                  <td style={td}>{a.subject_name ?? <span style={{ color: T.faint }}>{a.subject_kind}</span>}</td>
                  <td style={td}>
                    <div>{a.owner_name || '—'}</div>
                    <div style={{ color: T.faint, fontSize: 12 }}>{a.owner_email}</div>
                  </td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }} title={when(a.first_seen_at)}>{timeAgo(a.first_seen_at)}</td>
                </tr>
              ))}
              {alerts.length === 0 && <tr><td style={{ ...td, color: T.faint }} colSpan={5}>No open alerts.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      <DeviceSheet id={open} newest={newest} onClose={() => setOpen(null)} onChanged={load} />
    </div>
  );
}
