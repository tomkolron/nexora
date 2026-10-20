'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import { syncIntegration, triggerOta } from '@/lib/api';
import {
  ACTION_LABEL, HealthAction, HealthDevice, HealthIssue, SEVERITY_COLOR, SEVERITY_LABEL,
  formatUptime, getHealthOverview, restartDevice, signalBars,
} from '../lib/health';

/**
 * Device health on the devices page: the issues the backend diagnosed, shown
 * above the device list, and each ESP32's vitals inside its card.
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

function IssueRow({ issue, onChanged }: { issue: HealthIssue; onChanged: () => void }) {
  const router = useRouter();
  const [state, setState] = useState<ActionState>({});

  const run = async (action: HealthAction, target: string) => {
    switch (action) {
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

  // "Open devices" is where this list already is.
  const action = issue.action !== 'open_devices' ? issue.action : null;
  const color = SEVERITY_COLOR[issue.severity];
  return (
    <div style={{
      background: '#15171d', border: `2px solid ${color}44`, borderRadius: 12,
      padding: '12px 14px', display: 'flex', gap: 12,
    }}>
      <span style={{ width: 9, height: 9, borderRadius: 999, flexShrink: 0, marginTop: 5, background: color }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 800, color: '#f4f5f8' }}>
          {issue.title} <span style={{ fontSize: 12, fontWeight: 700, color: '#6f7787' }}>· {issue.subject_name}</span>
        </div>
        <p style={{ margin: '3px 0 0', fontSize: 13, color: '#9aa1ad' }}>{issue.detail} {issue.suggestion}</p>
        {action && issue.action_target && (
          <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              style={{ ...ghostBtn, opacity: state.busy ? 0.6 : 1 }}
              disabled={state.busy}
              onClick={() => run(action, issue.action_target!)}
            >
              {state.busy ? 'Working…' : ACTION_LABEL[action]}
            </button>
            {state.done && <span style={{ fontSize: 12, color: '#34d27b' }}>{state.done}</span>}
            {state.error && <span style={{ fontSize: 12, color: '#ef7a6e' }}>{state.error}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

/** Open issues above the device list, in the backend's order; nothing when all is well. */
export function DeviceIssues({ issues, onChanged }: { issues: HealthIssue[]; onChanged: () => void }) {
  if (issues.length === 0) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20 }}>
      {issues.map(i => <IssueRow key={i.id} issue={i} onChanged={onChanged} />)}
    </div>
  );
}
