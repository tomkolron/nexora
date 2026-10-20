'use client';
import { useState } from 'react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import useSWR, { mutate } from 'swr';
import { syncIntegration } from '@/lib/api';
import {
  ACTION_LABEL, HealthAction, HealthDevice, HealthIssue, HealthOverview, SEVERITY_COLOR, SEVERITY_LABEL, Severity,
  dismissIssue, formatUptime, getHealthOverview, restartDevice, signalBars,
} from '../lib/health';

/**
 * Device health on the devices page: the issues the backend diagnosed, one
 * alert per device above the device list, and each ESP32's vitals inside its
 * card. The home screen gets a one-line notice linking there.
 */

const OVERVIEW_REFRESH_MS = 30_000;

const ghostBtn: React.CSSProperties = {
  background: '#1b1e26', border: '2px solid #2c313c', borderRadius: 8,
  padding: '6px 14px', fontSize: 12, fontWeight: 700, color: '#c6cad4',
  cursor: 'pointer', fontFamily: 'inherit', textDecoration: 'none', display: 'inline-block',
};

/** The health overview, plus each device's entry keyed by device id. */
export function useDeviceHealth() {
  const { data, mutate } = useSWR('/home-health', getHealthOverview, {
    refreshInterval: OVERVIEW_REFRESH_MS,
    shouldRetryOnError: false,
  });
  const byId = new Map((data?.devices ?? []).map(d => [d.id, d]));
  return { overview: data, byId, refresh: () => { mutate(); } };
}

/** Dismisses issues, hiding them at once; the refetch then brings the
 *  device colours and counts in line with what the server kept. */
async function dismissIssues(ids: string[]): Promise<void> {
  await mutate<HealthOverview>(
    '/home-health',
    async () => { await Promise.all(ids.map(dismissIssue)); return undefined; },
    {
      optimisticData: current =>
        (current && { ...current, issues: current.issues.filter(i => !ids.includes(i.id)) }) as HealthOverview,
      rollbackOnError: true,
      populateCache: false,
      revalidate: true,
    },
  );
}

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

/** One line of vitals for a device card: signal, firmware, uptime. */
export function DeviceVitals({ d, online }: { d: HealthDevice | undefined; online: boolean }) {
  if (!d) return null;
  const item = (label: string, value: React.ReactNode) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
      <span style={{ color: '#565e6c' }}>{label}</span>
      <span style={{ color: '#9aa1ad', fontWeight: 700 }}>{value}</span>
    </span>
  );
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', fontSize: 12, marginBottom: 10 }}>
      {item('Signal', <SignalBars rssi={online ? d.rssi : null} />)}
      {item('Firmware', d.fw_version ? `v${d.fw_version}` : '—')}
      {item('Uptime', online ? formatUptime(d.uptime_s) : '—')}
      {d.worst && d.worst !== 'info' && (
        <span style={{ color: SEVERITY_COLOR[d.worst], fontWeight: 700 }}>{SEVERITY_LABEL[d.worst]}</span>
      )}
    </div>
  );
}

/** Card border for a device with an open issue; undefined when all is well. */
export function healthBorder(d: HealthDevice | undefined): string | undefined {
  if (d?.worst === 'critical') return 'rgba(239,122,110,0.45)';
  if (d?.worst === 'warning') return 'rgba(251,191,36,0.35)';
  return undefined;
}

type ActionState = { busy?: boolean; done?: string; error?: string };

function errorText(e: unknown): string {
  const data = (e as { response?: { data?: { error?: string } } })?.response?.data;
  return data?.error ?? 'Something went wrong — try again.';
}

/** One one-tap fix (restart, update, retry…) with its own progress line. */
function FixButton({ action, target, onChanged }: { action: HealthAction; target: string; onChanged: () => void }) {
  const router = useRouter();
  const [state, setState] = useState<ActionState>({});

  const run = async () => {
    switch (action) {
      case 'open_room': router.push(`/rooms/view?id=${encodeURIComponent(target)}`); return;
      case 'reconnect_integration': router.push('/integrations'); return;
      // The firmware tab builds, sends and shows progress; re-sending the last
      // build blindly would just fail the same way with no feedback.
      case 'update_firmware': router.push(`/devices/view?id=${encodeURIComponent(target)}&tab=code`); return;
    }
    setState({ busy: true });
    try {
      if (action === 'restart') {
        await restartDevice(target);
        setState({ done: 'Restart sent — back within a minute.' });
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
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <button type="button" style={{ ...ghostBtn, opacity: state.busy ? 0.6 : 1 }} disabled={state.busy} onClick={run}>
        {state.busy ? 'Working…' : ACTION_LABEL[action]}
      </button>
      {state.done && <span style={{ fontSize: 12, color: '#34d27b' }}>{state.done}</span>}
      {state.error && <span style={{ fontSize: 12, color: '#ef7a6e' }}>{state.error}</span>}
    </span>
  );
}

/** A device (or integration) and everything wrong with it, worst first. */
type IssueGroupData = { key: string; name: string; severity: Severity; issues: HealthIssue[] };

/** Groups issues by what they are about. The backend sends them most severe
 *  first, so each group's first issue is its worst and groups keep that order. */
export function groupIssues(issues: HealthIssue[]): IssueGroupData[] {
  const groups = new Map<string, IssueGroupData>();
  for (const i of issues) {
    const key = `${i.subject_kind}:${i.subject_id}`;
    const g = groups.get(key);
    if (g) g.issues.push(i);
    else groups.set(key, { key, name: i.subject_name, severity: i.severity, issues: [i] });
  }
  return Array.from(groups.values());
}

/** An issue's title without the device name it starts with, for lists that
 *  already sit under that name: "Porch keeps restarting" → "Keeps restarting". */
export function symptom(i: Pick<HealthIssue, 'title' | 'subject_name'>): string {
  const prefix = `${i.subject_name} `;
  if (!i.title.startsWith(prefix)) return i.title;
  const rest = i.title.slice(prefix.length);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg width={12} height={12} viewBox="0 0 12 12" aria-hidden style={{
      transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease', flexShrink: 0,
    }}>
      <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="#9aa1ad" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const linkBtn: React.CSSProperties = {
  background: 'none', border: 'none', padding: '4px 2px', fontSize: 12, fontWeight: 700,
  color: '#6f7787', cursor: 'pointer', fontFamily: 'inherit',
};

function IssueGroup({ group, onChanged }: { group: IssueGroupData; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [dismissError, setDismissError] = useState(false);
  const dismiss = async (ids: string[]) => {
    setDismissError(false);
    try { await dismissIssues(ids); } catch { setDismissError(true); }
  };
  const color = SEVERITY_COLOR[group.severity];
  const n = group.issues.length;
  // One button per distinct fix, however many symptoms suggest it. "Open
  // devices" is where this list already is.
  const fixes = new Map<string, { action: HealthAction; target: string }>();
  for (const i of group.issues) {
    if (i.action && i.action !== 'open_devices' && i.action_target)
      fixes.set(`${i.action}:${i.action_target}`, { action: i.action, target: i.action_target });
  }

  return (
    <div style={{ background: '#15171d', border: `2px solid ${color}44`, borderRadius: 12, overflow: 'hidden' }}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px',
          background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
        }}
      >
        <span style={{ width: 9, height: 9, borderRadius: 999, flexShrink: 0, background: color, boxShadow: `0 0 0 3px ${color}22` }} />
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 14, fontWeight: 800, color: '#f4f5f8' }}>{group.name}</span>
            <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color }}>
              {SEVERITY_LABEL[group.severity]}
            </span>
          </span>
          {/* Collapsed: the symptoms in one line. Expanded, the list says it. */}
          {!open && (
            <span style={{
              display: 'block', marginTop: 2, fontSize: 12, color: '#9aa1ad',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}>
              {group.issues.map(symptom).join(' · ')}
            </span>
          )}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0, fontSize: 12, fontWeight: 700, color: '#6f7787' }}>
          {n > 1 && `${n} issues`}
          <Chevron open={open} />
        </span>
      </button>

      {open && (
        <div style={{ borderTop: '2px solid #21242c', padding: '4px 14px 12px' }}>
          {group.issues.map((i, n) => (
            <div key={i.id} style={{
              display: 'flex', gap: 10, padding: '10px 0',
              borderBottom: n < group.issues.length - 1 ? '1px solid #1e2129' : 'none',
            }}>
              <span style={{ width: 7, height: 7, borderRadius: 999, flexShrink: 0, marginTop: 6, background: SEVERITY_COLOR[i.severity] }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#e3e5ea' }}>{symptom(i)}</div>
                <div style={{ fontSize: 12, color: '#9aa1ad', marginTop: 2, lineHeight: 1.45 }}>{i.detail}</div>
                <div style={{ fontSize: 12, color: '#c6cad4', marginTop: 3, lineHeight: 1.45 }}>{i.suggestion}</div>
              </div>
              {n > 1 && (
                <button type="button" onClick={() => dismiss([i.id])} aria-label={`Dismiss "${symptom(i)}"`} style={{ ...linkBtn, alignSelf: 'flex-start' }}>
                  Dismiss
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '0 14px 12px' }}>
        {Array.from(fixes.entries()).map(([k, f]) => (
          <FixButton key={k} action={f.action} target={f.target} onChanged={onChanged} />
        ))}
        {/* Hidden until the problem clears; if it comes back, it shows again. */}
        <button
          type="button"
          onClick={() => dismiss(group.issues.map(i => i.id))}
          title="Hide until the problem clears"
          style={{ ...linkBtn, marginLeft: 'auto' }}
        >
          {n > 1 ? 'Dismiss all' : 'Dismiss'}
        </button>
        {dismissError && <span style={{ flexBasis: '100%', fontSize: 12, color: '#ef7a6e' }}>Couldn&apos;t dismiss — try again.</span>}
      </div>
    </div>
  );
}

/** Open issues above the device list, one alert per device; nothing when all is well. */
export function DeviceIssues({ issues, onChanged }: { issues: HealthIssue[]; onChanged: () => void }) {
  const groups = groupIssues(issues);
  if (groups.length === 0) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20 }}>
      {groups.map(g => <IssueGroup key={g.key} group={g} onChanged={onChanged} />)}
    </div>
  );
}

/** A one-line heads-up on the home screen while a device needs attention,
 *  linking to the devices page. Tips (info) don't trigger it. */
export function HealthNotice() {
  const { overview } = useDeviceHealth();
  const groups = groupIssues((overview?.issues ?? []).filter(i => i.severity !== 'info'));
  if (groups.length === 0) return null;
  const color = SEVERITY_COLOR[groups[0].severity];
  const title = groups.length === 1
    ? `${groups[0].name} needs attention`
    : `${groups.length} devices need attention`;
  const detail = groups.length === 1
    ? groups[0].issues.map(symptom).join(' · ')
    : groups.map(g => g.name).join(', ');

  return (
    <NextLink href="/devices" role="status" style={{
      display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', marginBottom: 16,
      borderRadius: 10, border: `2px solid ${color}44`, background: `${color}12`, textDecoration: 'none',
    }}>
      <span style={{ width: 8, height: 8, borderRadius: 999, background: color, flexShrink: 0 }} />
      {/* Title and symptoms share a line when there's room; on a phone the
          symptoms drop to a second line rather than being cut to nothing. */}
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 800, color: '#f4f5f8' }}>{title}</span>
        <span style={{ flex: '1 1 140px', minWidth: 0, fontSize: 12, color: '#9aa1ad', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{detail}</span>
      </span>
      <span style={{ fontSize: 12, fontWeight: 800, color, flexShrink: 0, whiteSpace: 'nowrap' }}>View devices →</span>
    </NextLink>
  );
}
