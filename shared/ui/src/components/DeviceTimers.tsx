'use client';
// Quick timers from a light's tile: "Turn off in 30 min", "Turn on at 22:00",
// plus the list of everything that already switches this device, each with
// its own on/off switch. The badge sits on the tile's corner and shows the
// next pending timer ("Off in 24 min") so it's obvious one is running.

import { useState } from 'react';
import {
  apiError, Automation, automationsFor, createAutomation, deleteAutomation, describeAutomation,
  describeCountdown, describeInstant, nextLocalTime, nextTimerFor, Power, quickTimer, setAutomationEnabled, shortCountdown,
  SwitchTarget, Target, targetKey, useAutomations, useAutomationSettings, usePeople,
} from '../lib/automations';
import { Button, C, Choice, ClockIcon, Label, Note, Sheet, Switch, TimeInput } from './AutomationUI';
import { IconButton, TrashIcon } from './IconButton';

const QUICK_MINUTES = [15, 30, 60, 120];

function minutesLabel(m: number): string {
  return m < 60 ? `${m} min` : `${m / 60} h`;
}

export function DeviceTimerSheet({ open, onClose, target, name }: {
  open: boolean;
  onClose: () => void;
  target: Target;
  name: string;
}) {
  const { automations, reload } = useAutomations(open);
  const { people } = usePeople(open);
  // Resolves (syncing the zone to this device's) before "at" is usable.
  const settings = useAutomationSettings(open).settings;
  const tz = settings?.timezone;
  const [state, setState] = useState<Power>('off');
  const [at, setAt] = useState('22:00');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = targetKey(target);
  const mine = automationsFor(automations, key);
  const self: Record<string, SwitchTarget> = { [key]: { key, target, name, roomName: '' } };

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const addIn = (minutes: number) => run(() => createAutomation(quickTimer(target, state, minutes)));
  const addAt = () => run(() => createAutomation({
    name: '', enabled: true, condition: {}, actions: [{ target, state }],
    trigger: { type: 'once', at: nextLocalTime(at, undefined, tz).toISOString() },
  }));

  const sub = (a: Automation): string => {
    if (!a.enabled) return 'Off';
    if (a.next_fire_at) return `Next: ${describeInstant(a.next_fire_at, undefined, undefined, tz)} (${describeCountdown(a.next_fire_at)})`;
    return 'Waiting for someone to arrive or leave';
  };

  return (
    <Sheet open={open} onClose={onClose} title={`Timers · ${name}`} subtitle="Timers run on the Nexora server, so they work with the app closed.">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Choice<Power>
          size="sm"
          value={state}
          onChange={setState}
          options={[{ value: 'off', label: 'Turn off' }, { value: 'on', label: 'Turn on' }]}
        />
        <div>
          <Label>IN…</Label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            {QUICK_MINUTES.map(m => (
              <Button key={m} disabled={busy} onClick={() => addIn(m)}>{minutesLabel(m)}</Button>
            ))}
          </div>
        </div>
        <div>
          <Label>…OR AT</Label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
            <TimeInput label="At" value={at} onChange={setAt} />
            <Button kind="primary" disabled={busy || !settings} onClick={addAt}>Set for {describeInstant(nextLocalTime(at, undefined, tz), undefined, undefined, tz)}</Button>
          </div>
        </div>
        {error && <Note tone="error">{error}</Note>}

        <div style={{ borderTop: '2px solid #21242c', paddingTop: 14 }}>
          <Label>ALREADY SET FOR THIS DEVICE</Label>
          {mine.length === 0 ? (
            <div style={{ fontSize: 13, color: C.faint, marginTop: 8 }}>Nothing yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
              {mine.map(a => {
                const d = describeAutomation(a, people, self, undefined, undefined, tz);
                return (
                  <div key={a.id} style={{
                    display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 12,
                    background: C.raised, border: `2px solid ${C.border}`, opacity: a.enabled ? 1 : 0.6,
                  }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: C.text }}>{d.when} → {d.then}</div>
                      <div style={{ fontSize: 12, color: C.muted, marginTop: 3 }}>{sub(a)}</div>
                    </div>
                    <Switch on={a.enabled} label="Enabled" disabled={busy} onChange={v => run(() => setAutomationEnabled(a.id, v))} />
                    <IconButton icon={TrashIcon} label="Delete timer" tone="danger" disabled={busy} onClick={() => run(() => deleteAutomation(a.id))} />
                  </div>
                );
              })}
            </div>
          )}
          <a href="/automations" style={{ display: 'inline-block', marginTop: 12, fontSize: 13, fontWeight: 800, color: C.accent, textDecoration: 'none' }}>
            Schedules and arrive / leave rules →
          </a>
        </div>
      </div>
    </Sheet>
  );
}

/**
 * Wraps a device tile with a timer badge in its top-right corner. Tapping the
 * badge opens the device's timer sheet; it never steals the tile's own tap.
 */
export function TimerAnchor({ target, name, layout, children }: {
  target: Target;
  name: string;
  layout: 'wide' | 'narrow';
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { automations } = useAutomations();
  const next = nextTimerFor(automations, targetKey(target));
  const label = next
    ? `${next.state === 'on' ? 'On' : 'Off'} in ${shortCountdown(next.automation.next_fire_at!)}`
    : null;
  const wide = layout === 'wide';
  return (
    <div style={{ position: 'relative', minWidth: 0 }}>
      {children}
      <button
        type="button"
        onClick={e => { e.stopPropagation(); setOpen(true); }}
        aria-label={label ? `${name}: timer, ${label}` : `${name}: set a timer`}
        title={label ?? 'Set a timer'}
        style={{
          position: 'absolute', zIndex: 2,
          // Wide tiles are rows with the switch on the right: straddle the top
          // border. Narrow tiles have an empty top-right corner.
          top: wide ? -9 : 8, right: wide ? 14 : 8,
          display: 'flex', alignItems: 'center', gap: 5,
          height: 22, padding: label ? '0 8px' : 0, width: label ? undefined : 22,
          justifyContent: 'center', borderRadius: 999, cursor: 'pointer', fontFamily: 'inherit',
          border: `2px solid ${label ? C.accent : C.border}`,
          background: label ? '#241f3a' : C.card,
          color: label ? C.accent : C.faint, fontSize: 11, fontWeight: 800, whiteSpace: 'nowrap',
        }}
      >
        <ClockIcon size={12} />
        {label}
      </button>
      {open && <DeviceTimerSheet open={open} onClose={() => setOpen(false)} target={target} name={name} />}
    </div>
  );
}
