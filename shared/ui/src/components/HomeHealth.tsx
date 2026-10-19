'use client';
import { useEffect, useState } from 'react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import { syncIntegration, triggerOta } from '@/lib/api';
import {
  ACTION_LABEL, HealthAction, HealthDevice, HealthIssue, HealthSummary, SEVERITY_COLOR,
  SEVERITY_LABEL, STATUS_COLOR, STATUS_LABEL, attentionCount, formatUptime, getHealthOverview,
  issuesKey, restartDevice, signalBars, timeAgo, useHealthSummary,
} from '../lib/health';

const OVERVIEW_REFRESH_MS = 30_000;

const labelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', color: '#6f7787',
  marginBottom: 8, display: 'block',
};

const card: React.CSSProperties = {
  background: '#15171d', border: '2px solid #21242c', borderRadius: 14,
};

const ghostBtn: React.CSSProperties = {
  background: '#1b1e26', border: '2px solid #2c313c', borderRadius: 8,
  padding: '6px 14px', fontSize: 12, fontWeight: 700, color: '#c6cad4',
  cursor: 'pointer', fontFamily: 'inherit', textDecoration: 'none', display: 'inline-block',
};

// ── Small pieces ──────────────────────────────────────────────────────────────

export function SignalBars({ rssi }: { rssi: number | null }) {
  const bars = signalBars(rssi);
  if (bars === null) return <span style={{ color: '#565e6c' }}>—</span>;
  const color = bars >= 3 ? '#34d27b' : bars === 2 ? '#a3e635' : bars === 1 ? '#fbbf24' : '#ef7a6e';
  return (
    <span title={`${rssi} dBm`} style={{ display: 'inline-flex', alignItems: 'flex-end', gap: 2, height: 12 }}>
      {[0, 1, 2, 3].map(i => (
        <span key={i} style={{
          width: 3, height: 3 + i * 3, borderRadius: 1,
          background: i < bars ? color : '#2c313c',
        }} />
      ))}
    </span>
  );
}

/** Small count pill for nav entries; renders nothing when all is well. */
export function HealthBadge({ summary }: { summary: HealthSummary | undefined }) {
  const n = attentionCount(summary);
  if (!n) return null;
  const color = summary && summary.critical > 0 ? SEVERITY_COLOR.critical : SEVERITY_COLOR.warning;
  return (
    <span
      aria-label={`${n} health issue${n === 1 ? '' : 's'}`}
      style={{
        marginLeft: 6, minWidth: 18, height: 18, padding: '0 5px', borderRadius: 999,
        background: color, color: '#0e0f13', fontSize: 11, fontWeight: 800,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1,
      }}
    >
      {n}
    </span>
  );
}

function SeverityDot({ severity }: { severity: HealthIssue['severity'] }) {
  return (
    <span style={{
      width: 10, height: 10, borderRadius: 999, flexShrink: 0, marginTop: 5,
      background: SEVERITY_COLOR[severity],
      boxShadow: `0 0 0 3px ${SEVERITY_COLOR[severity]}22`,
    }} />
  );
}

// ── Issues ────────────────────────────────────────────────────────────────────

type ActionState = { busy?: boolean; done?: string; error?: string };

function errorText(e: unknown): string {
  const data = (e as { response?: { data?: { error?: string } } })?.response?.data;
  return data?.error ?? 'Something went wrong — try again.';
}

function IssueRow({ issue, onChanged }: { issue: HealthIssue; onChanged: () => void }) {
  const router = useRouter();
  const [state, setState] = useState<ActionState>({});

  const run = async (action: HealthAction, target: string) => {
    switch (action) {
      case 'open_devices': router.push('/devices'); return;
      case 'open_room': router.push(`/rooms/view?id=${encodeURIComponent(target)}`); return;
      case 'reconnect_integration': router.push('/integrations'); return;
    }
    setState({ busy: true });
    try {
      if (action === 'restart') {
        await restartDevice(target);
        setState({ done: 'Restart sent — it should be back within a minute.' });
      } else if (action === 'update_firmware') {
        const r = await triggerOta(target);
        setState({ done: `Sending v${r.version}…` });
      } else if (action === 'retry_integration') {
        await syncIntegration(target);
        setState({ done: 'Reconnected.' });
      }
      onChanged();
    } catch (e) {
      setState({ error: errorText(e) });
    }
  };

  return (
    <div style={{ ...card, padding: '14px 16px', display: 'flex', gap: 12 }}>
      <SeverityDot severity={issue.severity} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 15, fontWeight: 800, color: '#f4f5f8' }}>{issue.title}</span>
          <span style={{ fontSize: 11, fontWeight: 700, color: SEVERITY_COLOR[issue.severity], textTransform: 'uppercase', letterSpacing: '0.06em' }}>
            {SEVERITY_LABEL[issue.severity]}
          </span>
        </div>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: '#9aa1ad' }}>
          {issue.detail} <span style={{ color: '#565e6c' }}>· noticed {timeAgo(issue.first_seen_at)}</span>
        </p>
        <p style={{ margin: '6px 0 0', fontSize: 13, color: '#c6cad4' }}>{issue.suggestion}</p>
        {(issue.action && issue.action_target) && (
          <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              style={{ ...ghostBtn, opacity: state.busy ? 0.6 : 1 }}
              disabled={state.busy}
              onClick={() => run(issue.action!, issue.action_target!)}
            >
              {state.busy ? 'Working…' : ACTION_LABEL[issue.action]}
            </button>
            {state.done && <span style={{ fontSize: 12, color: '#34d27b' }}>{state.done}</span>}
            {state.error && <span style={{ fontSize: 12, color: '#ef7a6e' }}>{state.error}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Devices ───────────────────────────────────────────────────────────────────

function DeviceRow({ d, isWide }: { d: HealthDevice; isWide: boolean }) {
  const subtitle = [
    d.kind === 'integration' ? d.integration_name : 'Nexora device',
    d.room_name,
  ].filter(Boolean).join(' · ');
  const stat = (label: string, value: React.ReactNode) => (
    <div style={{ minWidth: isWide ? 78 : 0 }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', color: '#565e6c', textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontSize: 13, fontWeight: 700, color: '#c6cad4', marginTop: 2, whiteSpace: 'nowrap' }}>{value}</div>
    </div>
  );
  return (
    <div style={{
      ...card, padding: '12px 16px',
      borderColor: d.worst === 'critical' ? 'rgba(239,122,110,0.45)' : d.worst === 'warning' ? 'rgba(251,191,36,0.35)' : '#21242c',
      display: 'flex', flexDirection: isWide ? 'row' : 'column', alignItems: isWide ? 'center' : 'stretch', gap: isWide ? 16 : 10,
    }}>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ width: 9, height: 9, borderRadius: 999, background: STATUS_COLOR[d.status], flexShrink: 0 }} />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: '#f4f5f8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</div>
          <div style={{ fontSize: 12, color: '#6f7787', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{subtitle}</div>
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: isWide ? 'repeat(5, auto)' : 'repeat(3, 1fr)', gap: isWide ? 16 : 10 }}>
        {stat('Status', <span style={{ color: STATUS_COLOR[d.status] }}>{STATUS_LABEL[d.status]}</span>)}
        {stat('Last seen', d.last_seen_at ? timeAgo(d.last_seen_at) : d.status === 'online' ? 'just now' : 'never')}
        {d.kind === 'esp32' && stat('Signal', <SignalBars rssi={d.rssi} />)}
        {d.kind === 'esp32' && stat('Firmware', d.fw_version ? `v${d.fw_version}` : '—')}
        {d.kind === 'esp32' && stat('Uptime', d.status === 'online' ? formatUptime(d.uptime_s) : '—')}
      </div>
    </div>
  );
}

// ── Page body ─────────────────────────────────────────────────────────────────

/** The Home health page body (each app wraps it in its own nav layout). */
export default function HomeHealthView({ isWide }: { isWide: boolean }) {
  const { data, error, isLoading, mutate } = useSWR('/home-health', getHealthOverview, {
    refreshInterval: OVERVIEW_REFRESH_MS,
  });
  const { refresh: refreshSummary } = useHealthSummary();
  // The overview re-evaluates on the server; keep the badge in step with it.
  useEffect(() => { if (data) refreshSummary(); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => { mutate(); };

  const attention = data ? data.summary.critical + data.summary.warning : 0;
  const online = data?.devices.filter(d => d.status === 'online').length ?? 0;
  const tips = data?.issues.filter(i => i.severity === 'info') ?? [];
  const problems = data?.issues.filter(i => i.severity !== 'info') ?? [];

  return (
    <>
      <div style={{ marginBottom: 22 }}>
        <h1 style={{ fontSize: isWide ? 22 : 19, fontWeight: 800, color: '#fff', margin: '0 0 4px' }}>Home health</h1>
        <p style={{ fontSize: 13, color: '#6f7787', margin: 0 }}>
          Every device at a glance. Nexora checks them every minute and flags problems before they get in your way.
        </p>
      </div>

      {isLoading && !data && <p style={{ color: '#6f7787', fontSize: 14 }}>Checking your devices…</p>}
      {error && !data && (
        <div style={{ ...card, padding: 16, color: '#ef7a6e', fontSize: 14 }}>
          Couldn&apos;t load home health. <button type="button" style={{ ...ghostBtn, marginLeft: 8 }} onClick={refresh}>Try again</button>
        </div>
      )}

      {data && (
        <>
          {/* Summary */}
          <div style={{
            ...card, padding: '16px 18px', marginBottom: 24, display: 'flex', alignItems: 'center', gap: 14,
            borderColor: data.summary.critical ? 'rgba(239,122,110,0.45)' : attention ? 'rgba(251,191,36,0.35)' : 'rgba(52,210,123,0.35)',
          }}>
            <span style={{
              width: 40, height: 40, borderRadius: 999, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 20, fontWeight: 800, color: '#0e0f13',
              background: data.summary.critical ? SEVERITY_COLOR.critical : attention ? SEVERITY_COLOR.warning : '#34d27b',
            }}>
              {attention ? '!' : '✓'}
            </span>
            <div>
              <div style={{ fontSize: 16, fontWeight: 800, color: '#f4f5f8' }}>
                {attention === 0
                  ? 'Everything looks healthy'
                  : `${attention} issue${attention === 1 ? '' : 's'} need${attention === 1 ? 's' : ''} attention`}
              </div>
              <div style={{ fontSize: 13, color: '#6f7787', marginTop: 2 }}>
                {data.devices.length === 0
                  ? 'No devices yet'
                  : `${online} of ${data.devices.length} device${data.devices.length === 1 ? '' : 's'} online · checked ${timeAgo(data.generated_at)}`}
              </div>
            </div>
          </div>

          {problems.length > 0 && (
            <div style={{ marginBottom: 28 }}>
              <span style={labelStyle}>ISSUES</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {problems.map(i => <IssueRow key={i.id} issue={i} onChanged={refresh} />)}
              </div>
            </div>
          )}

          {tips.length > 0 && (
            <div style={{ marginBottom: 28 }}>
              <span style={labelStyle}>SUGGESTIONS</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {tips.map(i => <IssueRow key={i.id} issue={i} onChanged={refresh} />)}
              </div>
            </div>
          )}

          <span style={labelStyle}>ALL DEVICES</span>
          {data.devices.length === 0 ? (
            <div style={{ ...card, padding: 18, fontSize: 14, color: '#9aa1ad' }}>
              Nothing to check yet. <NextLink href="/devices" style={{ color: '#a78bfa', fontWeight: 700 }}>Add a device</NextLink> or{' '}
              <NextLink href="/integrations" style={{ color: '#a78bfa', fontWeight: 700 }}>connect an integration</NextLink>.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {data.devices.map(d => <DeviceRow key={`${d.kind}:${d.id}`} d={d} isWide={isWide} />)}
            </div>
          )}
        </>
      )}
    </>
  );
}

// ── Dashboard banner ──────────────────────────────────────────────────────────

const DISMISS_KEY = 'nexora:health-banner-dismissed';

/**
 * Shown on the dashboard while something needs attention. Dismissing hides it
 * until the set of issues changes, so a new problem always shows up again.
 */
export function HealthBanner() {
  const { summary } = useHealthSummary();
  const n = attentionCount(summary);
  // Only fetched when there's something to say; names the top issue.
  const { data } = useSWR(n > 0 ? '/home-health' : null, getHealthOverview);
  const problems = data?.issues.filter(i => i.severity !== 'info') ?? [];
  const key = issuesKey(problems);
  const [dismissed, setDismissed] = useState<string | null>(null);
  useEffect(() => {
    try { setDismissed(sessionStorage.getItem(DISMISS_KEY)); } catch { /* storage unavailable */ }
  }, []);

  if (!n || (key && dismissed === key)) return null;
  const critical = (summary?.critical ?? 0) > 0;
  const color = critical ? SEVERITY_COLOR.critical : SEVERITY_COLOR.warning;
  const top = problems[0];

  const dismiss = () => {
    setDismissed(key);
    try { sessionStorage.setItem(DISMISS_KEY, key); } catch { /* storage unavailable */ }
  };

  return (
    <div role="status" style={{
      display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', marginBottom: 16,
      borderRadius: 12, border: `2px solid ${color}55`, background: `${color}14`,
    }}>
      <span style={{ width: 10, height: 10, borderRadius: 999, background: color, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 800, color: '#f4f5f8' }}>
          {top ? top.title : `${n} device issue${n === 1 ? '' : 's'}`}
        </div>
        {n > 1 && (
          <div style={{ fontSize: 12, color: '#9aa1ad' }}>and {n - 1} more issue{n - 1 === 1 ? '' : 's'}</div>
        )}
      </div>
      <NextLink href="/health" style={{ ...ghostBtn, borderColor: `${color}66`, color }}>View</NextLink>
      {key && (
        <button type="button" onClick={dismiss} aria-label="Dismiss" style={{
          background: 'none', border: 'none', color: '#6f7787', cursor: 'pointer', fontSize: 16, padding: '2px 4px', fontFamily: 'inherit',
        }}>✕</button>
      )}
    </div>
  );
}
