'use client';
// The step-by-step automation builder: 1 When → 2 Only if → 3 Then, with the
// finished rule read back as a sentence before saving.

import { useEffect, useMemo, useState } from 'react';
import {
  Automation, AutomationInput, Condition, createAutomation, describeAutomation, describeInstant, describeSun,
  describeWindow, draftError, EVERY_DAY, apiError, hhmmOf, nextLocalTime, parseEdge, Person, Power, SUN_EVENTS, SunEvent, sunEdge,
  SwitchTarget, targetKey, Trigger, updateAutomation, useAutomationSettings, usesSun, WEEKDAYS, WEEKEND,
} from '../lib/automations';
import { Button, C, Choice, DayPicker, Label, Note, Sheet, Step, TextInput, TimeInput } from './AutomationUI';
import { Advanced } from './IconButton';
import SunLocation from './SunLocation';

type Kind = 'time' | 'sun' | 'arrive' | 'leave';
type WindowMode = 'any' | 'dark' | 'after' | 'before' | 'between';

const SUN_LABEL: Record<SunEvent, string> = { dawn: 'Dawn', sunrise: 'Sunrise', sunset: 'Sunset', dusk: 'Dusk' };
const SUN_HINT: Record<SunEvent, string> = {
  dawn: 'First light, before sunrise',
  sunrise: 'Sun comes up',
  sunset: 'Sun goes down',
  dusk: 'Last light, after sunset',
};
const OFFSETS = [-120, -90, -60, -45, -30, -15, 0, 15, 30, 45, 60, 90, 120];

const selectStyle: React.CSSProperties = {
  padding: '9px 12px', borderRadius: 10, border: `1px solid ${C.border}`, background: C.bg,
  color: C.text, fontSize: 14, fontWeight: 600, fontFamily: 'inherit', colorScheme: 'dark',
};

/** One end of a time window: a clock time, or dawn / sunrise / sunset / dusk. */
function EdgeInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const e = parseEdge(value);
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      <select
        aria-label={`${label}: time or sun`}
        value={e.sun ?? 'time'}
        // Switching between sun events keeps the edge's offset ("sunset+30" → "dusk+30").
        onChange={ev => onChange(ev.target.value === 'time' ? '18:00' : sunEdge(ev.target.value as SunEvent, e.offset))}
        style={selectStyle}
      >
        <option value="time">Time</option>
        {SUN_EVENTS.map(s => <option key={s} value={s}>{SUN_LABEL[s]}</option>)}
      </select>
      {!e.sun && <TimeInput label={label} value={value} onChange={onChange} />}
    </span>
  );
}

type Draft = {
  kind: Kind;
  repeat: 'once' | 'weekly';
  time: string;
  days: number[];
  sunEvent: SunEvent;
  sunOffset: number;
  /** 'anyone' | 'everyone' | a person id */
  who: string;
  windowMode: WindowMode;
  from: string;
  to: string;
  onlySomeDays: boolean;
  condDays: number[];
  presence: 'any' | 'someone_home' | 'nobody_home';
  actions: Record<string, Power>;
  name: string;
  enabled: boolean;
};

export type BuilderPreset = Partial<Pick<Draft, 'kind' | 'repeat' | 'time' | 'actions' | 'sunEvent' | 'windowMode'>>;

function blank(preset?: BuilderPreset): Draft {
  return {
    kind: 'arrive', repeat: 'weekly', time: '18:00', days: [...EVERY_DAY], sunEvent: 'sunset', sunOffset: 0, who: 'anyone',
    windowMode: 'any', from: '18:00', to: '06:00', onlySomeDays: false, condDays: [...EVERY_DAY],
    presence: 'any', actions: {}, name: '', enabled: true, ...preset,
  };
}

function fromAutomation(a: Automation, tz: string): Draft {
  const d = blank();
  d.name = a.name;
  d.enabled = a.enabled;
  a.actions.forEach(x => { d.actions[targetKey(x.target)] = x.state; });
  const t = a.trigger;
  if (t.type === 'once') {
    d.kind = 'time'; d.repeat = 'once'; d.time = hhmmOf(new Date(t.at), tz);
  } else if (t.type === 'weekly') {
    d.kind = 'time'; d.repeat = 'weekly'; d.time = t.time; d.days = [...t.days];
  } else if (t.type === 'sun') {
    d.kind = 'sun'; d.sunEvent = t.event; d.sunOffset = t.offset_min; d.days = [...t.days];
  } else {
    d.kind = t.type;
    d.who = t.who.kind === 'person' ? t.who.person_id : t.who.kind;
  }
  const w = a.condition.window;
  if (w) {
    d.from = w.from; d.to = w.to;
    d.windowMode = w.from === 'sunset' && w.to === 'sunrise' ? 'dark'
      : w.to === '00:00' ? 'after' : w.from === '00:00' ? 'before' : 'between';
  }
  if (a.condition.days) { d.onlySomeDays = true; d.condDays = [...a.condition.days]; }
  if (a.condition.presence) d.presence = a.condition.presence;
  return d;
}

function toInput(d: Draft, targets: Record<string, SwitchTarget>, tz: string, now = new Date()): AutomationInput {
  let trigger: Trigger;
  const condition: Condition = {};
  if (d.kind === 'time') {
    trigger = d.repeat === 'once'
      ? { type: 'once', at: nextLocalTime(d.time, now, tz).toISOString() }
      : { type: 'weekly', time: d.time, days: d.days };
    if (d.presence !== 'any') condition.presence = d.presence;
  } else if (d.kind === 'sun') {
    trigger = { type: 'sun', event: d.sunEvent, offset_min: d.sunOffset, days: d.days };
    if (d.presence !== 'any') condition.presence = d.presence;
  } else {
    const who = d.who === 'anyone' || d.who === 'everyone' ? { kind: d.who } as const : { kind: 'person' as const, person_id: d.who };
    trigger = { type: d.kind, who };
    if (d.windowMode === 'dark') condition.window = { from: 'sunset', to: 'sunrise' };
    if (d.windowMode === 'after') condition.window = { from: d.from, to: '00:00' };
    if (d.windowMode === 'before') condition.window = { from: '00:00', to: d.to };
    if (d.windowMode === 'between') condition.window = { from: d.from, to: d.to };
    if (d.onlySomeDays) condition.days = d.condDays;
  }
  const actions = Object.entries(d.actions)
    .filter(([key]) => targets[key])
    .map(([key, state]) => ({ target: targets[key].target, state }));
  return { name: d.name.trim(), enabled: d.enabled, trigger, condition, actions };
}

export default function AutomationBuilder({
  open, editing, preset, targets, people, timezone, onSaved, onClose, onManagePeople, canShareLocation = true,
}: {
  open: boolean;
  editing: Automation | null;
  preset?: BuilderPreset;
  targets: SwitchTarget[];
  people: Person[];
  timezone: string;
  onSaved: (a: Automation) => void;
  onClose: () => void;
  onManagePeople: () => void;
  /** Whether this user may set the home's location (owners / managers). */
  canShareLocation?: boolean;
}) {
  const [draft, setDraft] = useState<Draft>(blank());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { settings } = useAutomationSettings(open);

  useEffect(() => {
    if (!open) return;
    setDraft(editing ? fromAutomation(editing, timezone) : blank(preset));
    setError(null);
    setSaving(false);
  }, [open, editing, preset, timezone]);

  const byKey = useMemo(() => Object.fromEntries(targets.map(t => [t.key, t])), [targets]);
  // Saved commands first, then one group per room (a room named "Commands"
  // stays a room).
  const rooms = useMemo(() => {
    const out: { room: string; commands: boolean; items: SwitchTarget[] }[] = [];
    targets.forEach(t => {
      const commands = t.target.kind === 'command';
      const g = out.find(r => r.room === t.roomName && r.commands === commands);
      if (g) g.items.push(t); else out.push({ room: t.roomName, commands, items: [t] });
    });
    return out;
  }, [targets]);

  const set = (p: Partial<Draft>) => setDraft(d => ({ ...d, ...p }));
  // What the rule switches when the sheet opens: those rooms start expanded.
  const initialActions = useMemo(
    () => (editing ? fromAutomation(editing, timezone) : blank(preset)).actions,
    [editing, preset, timezone],
  );
  const input = toInput(draft, byKey, timezone);
  const needsLocation = usesSun(input) && settings !== null && !settings.location;
  const problem = draftError(input) ?? (needsLocation ? 'Share your location to use sunrise and sunset.' : null);
  const sentence = describeAutomation(input, people, byKey, undefined, undefined, timezone);

  const save = async () => {
    // Rebuilt now, not at the last render: a "once at 22:00" must point at the
    // next 22:00 from the moment of saving, even if the sheet sat open a while.
    const fresh = toInput(draft, byKey, timezone);
    const err = draftError(fresh);
    if (err) { setError(err); return; }
    setSaving(true);
    setError(null);
    try {
      const saved = editing ? await updateAutomation(editing.id, fresh) : await createAutomation(fresh);
      onSaved(saved);
    } catch (e) {
      setError(apiError(e));
      setSaving(false);
    }
  };

  const setAction = (key: string, state: Power | null) => setDraft(d => {
    const actions = { ...d.actions };
    if (state === null || actions[key] === state) delete actions[key]; else actions[key] = state;
    return { ...d, actions };
  });

  const presenceKind = draft.kind === 'arrive' || draft.kind === 'leave';
  // What the collapsed "Conditions and name" section currently holds.
  const conditionSummary = (presenceKind
    ? [
        input.condition.window ? describeWindow(input.condition.window).replace(/^./, c => c.toUpperCase()) : 'Any time',
        draft.onlySomeDays ? 'some days' : 'every day',
      ]
    : [draft.presence === 'any' ? 'Whoever is home' : draft.presence === 'someone_home' ? 'Only if someone is home' : 'Only if nobody is home']
  ).concat(draft.name.trim() ? [`“${draft.name.trim()}”`] : []).join(' · ');
  const whoOptions = [
    { value: 'anyone', label: 'Anyone', hint: draft.kind === 'arrive' ? 'Every time someone gets home' : 'Every time someone leaves' },
    draft.kind === 'arrive'
      ? { value: 'everyone', label: 'First one home', hint: 'Only when the house was empty' }
      : { value: 'everyone', label: 'Last one out', hint: 'Only when the house is now empty' },
    ...people.map(p => ({ value: p.id, label: p.name })),
  ];

  const triStyle = (sel: boolean, color: string): React.CSSProperties => ({
    padding: '7px 12px', borderRadius: 9, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
    border: `1px solid ${sel ? color : C.border}`, background: sel ? `${color}22` : C.raised, color: sel ? color : '#85818e',
  });

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={editing ? 'Edit automation' : 'New automation'}
      subtitle={`Times are in ${timezone.replace(/_/g, ' ')}.`}
      maxWidth={560}
      footer={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 14, lineHeight: 1.5, color: C.body }}>
            <span style={{ color: C.text, fontWeight: 600 }}>{sentence.when}</span>
            <span style={{ color: C.accent, fontWeight: 600 }}> → </span>
            <span style={{ fontWeight: 600 }}>{sentence.then}</span>
          </div>
          {error && <Note tone="error">{error}</Note>}
          <div style={{ display: 'flex', gap: 9 }}>
            <Button onClick={onClose}>Cancel</Button>
            <div style={{ flex: 1 }}>
              <Button kind="primary" full onClick={save} disabled={saving || Boolean(problem)}>
                {saving ? 'Saving…' : editing ? 'Save changes' : 'Create automation'}
              </Button>
            </div>
          </div>
        </div>
      }
    >
      <Step n={1} title="When">
        <Choice<Kind>
          value={draft.kind}
          onChange={kind => set({ kind })}
          options={[
            { value: 'time', label: 'At a time', hint: 'A timer or schedule' },
            { value: 'sun', label: 'Sunrise or sunset', hint: 'Follows the seasons' },
            { value: 'arrive', label: 'Someone arrives', hint: 'Phone joins the Wi-Fi' },
            { value: 'leave', label: 'Someone leaves', hint: 'Phone leaves the Wi-Fi' },
          ]}
        />
        {draft.kind === 'time' && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <TimeInput label="Time" value={draft.time} onChange={time => set({ time })} />
              <Choice<'once' | 'weekly'>
                size="sm"
                value={draft.repeat}
                onChange={repeat => set({ repeat })}
                options={[{ value: 'once', label: 'Once' }, { value: 'weekly', label: 'Repeat' }]}
              />
            </div>
            {draft.repeat === 'once' ? (
              <div style={{ fontSize: 13, color: C.muted }}>
                Runs {describeInstant(nextLocalTime(draft.time, undefined, timezone), undefined, undefined, timezone)}, then removes itself.
              </div>
            ) : (
              <>
                <DayPicker days={draft.days} onChange={days => set({ days })} />
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button small onClick={() => set({ days: [...EVERY_DAY] })}>Every day</Button>
                  <Button small onClick={() => set({ days: [...WEEKDAYS] })}>Weekdays</Button>
                  <Button small onClick={() => set({ days: [...WEEKEND] })}>Weekends</Button>
                </div>
              </>
            )}
          </>
        )}
        {draft.kind === 'sun' && (
          <>
            <Choice<SunEvent>
              size="sm"
              value={draft.sunEvent}
              onChange={sunEvent => set({ sunEvent })}
              options={SUN_EVENTS.map(e => ({ value: e, label: SUN_LABEL[e] }))}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 13, color: C.muted }}>
              <select aria-label="Offset" value={draft.sunOffset} onChange={e => set({ sunOffset: Number(e.target.value) })} style={selectStyle}>
                {OFFSETS.map(o => (
                  <option key={o} value={o}>{o === 0 ? `At ${draft.sunEvent}` : describeSun(draft.sunEvent, o).replace(/^./, c => c.toUpperCase())}</option>
                ))}
              </select>
              <span>{SUN_HINT[draft.sunEvent]}</span>
            </div>
            <DayPicker days={draft.days} onChange={days => set({ days })} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button small onClick={() => set({ days: [...EVERY_DAY] })}>Every day</Button>
              <Button small onClick={() => set({ days: [...WEEKDAYS] })}>Weekdays</Button>
              <Button small onClick={() => set({ days: [...WEEKEND] })}>Weekends</Button>
            </div>
          </>
        )}
        {needsLocation && <SunLocation settings={settings} canEdit={canShareLocation} compact />}
        {presenceKind && (
          <>
            <Label>Who</Label>
            <Choice value={draft.who} onChange={who => set({ who })} options={whoOptions} />
            {people.length === 0 && (
              <Note tone="warn">
                No phones registered yet, so only &ldquo;Anyone&rdquo; rules can run once you add one.{' '}
                <button onClick={onManagePeople} style={{ background: 'none', border: 'none', padding: 0, color: C.accent, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>
                  Add a phone →
                </button>
              </Note>
            )}
          </>
        )}
      </Step>

      <Step n={2} title="Then">
        {targets.length === 0 ? (
          <Note>No lights or switches yet. Add a toggle, dimmer or TV to a room, or connect an integration.</Note>
        ) : rooms.map(r => {
          // One collapsible per room, closed unless the rule already uses it.
          const roomSet = r.items.filter(t => draft.actions[t.key]).length;
          return (
          <Advanced
            key={`${r.commands ? 'cmd' : 'room'}:${r.room}:${editing?.id ?? 'new'}`}
            title={r.room}
            summary={r.commands
              ? (roomSet ? `${roomSet} to run` : `${r.items.length} saved`)
              : roomSet ? `${roomSet} of ${r.items.length} set` : `${r.items.length} device${r.items.length === 1 ? '' : 's'}`}
            defaultOpen={rooms.length === 1 || r.items.some(t => initialActions[t.key])}
          >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {r.items.length > 1 && !r.commands && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
              {(['on', 'off'] as const).map(state => {
                const all = r.items.every(t => draft.actions[t.key] === state);
                return (
                  <button
                    key={state}
                    type="button"
                    aria-pressed={all}
                    onClick={() => setDraft(d => {
                      const actions = { ...d.actions };
                      r.items.forEach(t => { if (all) delete actions[t.key]; else actions[t.key] = state; });
                      return { ...d, actions };
                    })}
                    style={{ ...triStyle(all, state === 'on' ? C.on : C.off), padding: '4px 9px', fontSize: 11 }}
                  >All {state}</button>
                );
              })}
            </div>
            )}
            {r.items.map(t => {
              const st = draft.actions[t.key];
              return (
                <div key={t.key} style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 11,
                  background: C.raised, border: `1px solid ${st ? (r.commands ? `${C.accent}66` : st === 'on' ? `${C.on}66` : `${C.off}66`) : C.border}`,
                }}>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 600, color: st ? C.text : C.body, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {t.name}
                  </span>
                  {r.commands ? (
                    <button type="button" aria-pressed={Boolean(st)} onClick={() => setAction(t.key, 'on')} style={triStyle(Boolean(st), C.accent)}>Run</button>
                  ) : (
                    <>
                      <button type="button" aria-pressed={st === 'on'} onClick={() => setAction(t.key, 'on')} style={triStyle(st === 'on', C.on)}>Turn on</button>
                      <button type="button" aria-pressed={st === 'off'} onClick={() => setAction(t.key, 'off')} style={triStyle(st === 'off', C.off)}>Turn off</button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          </Advanced>
          );
        })}
      </Step>

      <div style={{ paddingLeft: 34 }}>
        <Advanced
          title="Conditions and name"
          summary={conditionSummary}
          defaultOpen={Boolean(editing && (editing.name || Object.keys(editing.condition).length))}
        >
          {presenceKind ? (
            <>
              <Label>Time of day</Label>
              <Choice<WindowMode>
                size="sm"
                value={draft.windowMode}
                onChange={windowMode => set({ windowMode })}
                options={[
                  { value: 'any', label: 'Any time' },
                  { value: 'dark', label: 'After dark' },
                  { value: 'after', label: 'After…' },
                  { value: 'before', label: 'Before…' },
                  { value: 'between', label: 'Between…' },
                ]}
              />
              {draft.windowMode === 'dark' && (
                <div style={{ color: C.muted, fontSize: 13 }}>Between sunset and sunrise, following the seasons.</div>
              )}
              {draft.windowMode !== 'any' && draft.windowMode !== 'dark' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', color: C.muted, fontSize: 13, fontWeight: 600 }}>
                  {draft.windowMode !== 'before' && <EdgeInput label="From" value={draft.from} onChange={from => set({ from })} />}
                  {draft.windowMode === 'between' && <span>and</span>}
                  {draft.windowMode !== 'after' && <EdgeInput label="Until" value={draft.to} onChange={to => set({ to })} />}
                  {draft.windowMode === 'after' && <span>until midnight</span>}
                  {draft.windowMode === 'before' && <span>from midnight</span>}
                </div>
              )}
              <Label>Days</Label>
              <Choice<'all' | 'some'>
                size="sm"
                value={draft.onlySomeDays ? 'some' : 'all'}
                onChange={v => set({ onlySomeDays: v === 'some' })}
                options={[{ value: 'all', label: 'Every day' }, { value: 'some', label: 'Only on…' }]}
              />
              {draft.onlySomeDays && <DayPicker days={draft.condDays} onChange={condDays => set({ condDays })} />}
            </>
          ) : (
            <>
              <Label>Who&apos;s home</Label>
              <Choice<Draft['presence']>
                size="sm"
                value={draft.presence}
                onChange={presence => set({ presence })}
                options={[
                  { value: 'any', label: "Doesn't matter" },
                  { value: 'someone_home', label: 'Someone is home' },
                  { value: 'nobody_home', label: 'Nobody is home' },
                ]}
              />
            </>
          )}
          <Label>Name</Label>
          <TextInput value={draft.name} maxLength={80} placeholder="e.g. Porch light at dusk" onChange={e => set({ name: e.target.value })} />
        </Advanced>
      </div>
    </Sheet>
  );
}
