'use client';
// Quick timers from a light's tile: "Turn off in 30 min", "Turn on at 22:00",
// plus the list of everything that already switches this device, each with
// its own on/off switch. The badge sits on the tile's corner and shows the
// next pending timer ("Off in 24 min") so it's obvious one is running.

import { useState } from 'react';
import { Clock, X } from 'lucide-react';
import {
  apiError, Automation, automationsFor, createAutomation, deleteAutomation, describeAutomation,
  describeCountdown, describeInstant, nextLocalTime, nextTimerFor, Power, quickTimer, setAutomationEnabled,
  SwitchTarget, Target, targetKey, useAutomations, useAutomationSettings, usePeople,
} from '../lib/automations';
import { Button, C, Choice, Label, Note, Sheet, Switch, TimeInput } from './AutomationUI';
import { IconButton, TrashIcon } from './IconButton';
import { HomeMenu, type MenuItem } from './HomeMenu';
import { usePopover } from '../lib/homeUi';
import { clock, T } from '../tokens';
import { confirmAction } from './ConfirmDialog';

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
          <Label>In…</Label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            {QUICK_MINUTES.map(m => (
              <Button key={m} disabled={busy} onClick={() => addIn(m)}>{minutesLabel(m)}</Button>
            ))}
          </div>
        </div>
        <div>
          <Label>…or at</Label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
            <TimeInput label="At" value={at} onChange={setAt} />
            <Button kind="primary" disabled={busy || !settings} onClick={addAt}>Set for {describeInstant(nextLocalTime(at, undefined, tz), undefined, undefined, tz)}</Button>
          </div>
        </div>
        {error && <Note tone="error">{error}</Note>}

        <div style={{ borderTop: '1px solid #27262d', paddingTop: 14 }}>
          <Label>Already set for this device</Label>
          {mine.length === 0 ? (
            <div style={{ fontSize: 13, color: C.faint, marginTop: 8 }}>Nothing yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
              {mine.map(a => {
                const d = describeAutomation(a, people, self, undefined, undefined, tz);
                return (
                  <div key={a.id} style={{
                    display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 12,
                    background: C.raised, border: `1px solid ${C.border}`, opacity: a.enabled ? 1 : 0.6,
                  }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>{d.when} → {d.then}</div>
                      <div style={{ fontSize: 12, color: C.muted, marginTop: 3 }}>{sub(a)}</div>
                    </div>
                    <Switch on={a.enabled} label="Enabled" disabled={busy} onChange={v => run(() => setAutomationEnabled(a.id, v))} />
                    <IconButton icon={TrashIcon} label="Delete timer" tone="danger" disabled={busy} onClick={async () => {
                      if (await confirmAction({ title: 'Delete this timer?', message: `${d.when} → ${d.then}` })) run(() => deleteAutomation(a.id));
                    }} />
                  </div>
                );
              })}
            </div>
          )}
          <a href="/automations" style={{ display: 'inline-block', marginTop: 12, fontSize: 13, fontWeight: 600, color: C.accent, textDecoration: 'none' }}>
            Schedules and arrive / leave rules →
          </a>
        </div>
      </div>
    </Sheet>
  );
}

/** A tile's timer: the next pending switch, and quick one-shot timers to set or cancel. */
export function useTileTimer(target: Target | undefined) {
  const { automations, reload } = useAutomations(Boolean(target));
  const key = target ? targetKey(target) : '';
  const next = target ? nextTimerFor(automations, key) : null;
  // A one-shot timer is "the" timer; a weekly schedule only shows in the status.
  const quick = next && next.automation.trigger.type === 'once' ? next : null;
  const cancel = async () => {
    if (!quick) return;
    await deleteAutomation(quick.automation.id).catch(() => {});
    await reload();
  };
  const set = async (state: Power, minutes: number) => {
    if (!target) return;
    if (quick) await deleteAutomation(quick.automation.id).catch(() => {});
    await createAutomation(quickTimer(target, state, minutes)).catch(() => {});
    await reload();
  };
  return { next, quick, set, cancel };
}

export type TileTimer = ReturnType<typeof useTileTimer>;

const QUICK_OPTIONS = [
  { minutes: 15, label: '15 min' },
  { minutes: 30, label: '30 min' },
  { minutes: 60, label: '1 hour' },
  { minutes: 120, label: '2 hours' },
];

/**
 * The clock in a tile's top-right corner. Opens a menu of quick timers that flip
 * the device (off if it's on, on if it's off); the menu hangs under the tile, so
 * the tile must be `position: relative`. Clicks never toggle the tile.
 */
export function TimerButton({ id, target, name, isOn, lit, wide, timer }: {
  /** Unique per tile, for "one menu open at a time". */
  id: string;
  target: Target;
  name: string;
  isOn: boolean;
  /** The tile is lit (accent background). */
  lit: boolean;
  wide: boolean;
  timer: TileTimer;
}) {
  const [open, setOpen] = usePopover(`timer:${id}`);
  const [sheet, setSheet] = useState(false);
  const flip: Power = isOn ? 'off' : 'on';
  const active = Boolean(timer.quick);
  const items: MenuItem[] = [
    ...QUICK_OPTIONS.map(o => ({
      key: String(o.minutes), label: o.label, hint: clock(Date.now() + o.minutes * 60000),
      onSelect: () => { timer.set(flip, o.minutes); },
    })),
    { key: 'more', label: 'More timers…', icon: Clock, divider: true, onSelect: () => setSheet(true) },
    ...(active ? [{ key: 'cancel', label: 'Cancel timer', icon: X, danger: true, divider: true, onSelect: () => { timer.cancel(); } }] : []),
  ];
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <>
      <button
        type="button"
        onClick={e => { stop(e); setOpen(!open); }}
        onPointerDown={stop}
        onKeyDown={stop}
        aria-label={active ? `${name}: timer, ${timer.quick!.state} at ${clock(timer.quick!.automation.next_fire_at!)}` : `${name}: set a timer`}
        aria-expanded={open}
        title={active ? `Turns ${timer.quick!.state} at ${clock(timer.quick!.automation.next_fire_at!)}` : 'Set a timer'}
        style={{
          width: 32, height: 32, borderRadius: '50%', border: 'none', padding: 0, flexShrink: 0, cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'background 0.15s ease',
          background: active ? T.accent : open ? (lit ? 'rgba(255,255,255,.10)' : T.border) : 'transparent',
          color: active ? T.inkOnAccent : lit ? T.chartLine : T.muted2,
        }}
      >
        <Clock size={17} strokeWidth={1.9} aria-hidden />
      </button>
      <HomeMenu
        open={open}
        onClose={() => setOpen(false)}
        title={`Turn ${flip} ${name} after`}
        items={items}
        wide={wide}
        align="left"
        width={236}
      />
      {sheet && <DeviceTimerSheet open={sheet} onClose={() => setSheet(false)} target={target} name={name} />}
    </>
  );
}

/** The timer clock for a tile that doesn't own a timer itself (integration devices). */
export function TimerCorner({ target, name, isOn, wide }: { target: Target; name: string; isOn: boolean; wide: boolean }) {
  const timer = useTileTimer(target);
  return <TimerButton id={targetKey(target)} target={target} name={name} isOn={isOn} lit={false} wide={wide} timer={timer} />;
}

/** "off at 20:12" for a tile's status line, or null. */
export function timerNote(timer: TileTimer): string | null {
  const n = timer.next;
  if (!n?.automation.next_fire_at) return null;
  return `${n.state} at ${clock(n.automation.next_fire_at)}`;
}

