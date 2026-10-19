'use client';
// The Automations page body, shared by the web app and the desktop/mobile app
// (each wraps it in its own NavBar / MobileTabBar).
//
//   Automations tab — one card per rule, written as a sentence, with an
//                     on/off switch, "Test now", Edit and Delete.
//   People tab      — whose phones count, the Wi-Fi watcher, leaving delay.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ManagedDevice } from '@/lib/api';
import {
  apiError, Automation, browserTimezone, deleteAutomation, describeAutomation, describeCountdown,
  describeInstant, getAutomationSettings, isTimer, listServerDevices, loadSwitchTargets, runAutomation,
  saveAutomationSettings, setAutomationEnabled, SwitchTarget, useAutomations, useAutomationSettings, usePeople,
} from '../lib/automations';
import AutomationBuilder, { BuilderPreset } from './AutomationBuilder';
import { Button, C, Note, Switch, useWide } from './AutomationUI';
import PresencePanel from './PresencePanel';

type Tab = 'rules' | 'people';

const EXAMPLES: { title: string; hint: string; preset: BuilderPreset }[] = [
  { title: 'When I get home', hint: 'Turn lights on as you walk in', preset: { kind: 'arrive' } },
  { title: 'When everyone leaves', hint: 'Make sure nothing is left on', preset: { kind: 'leave' } },
  { title: 'At a set time', hint: 'Every evening, weekdays, or just once', preset: { kind: 'time', repeat: 'weekly' } },
];

export default function AutomationsView() {
  const wide = useWide();
  const { automations, reload, isLoading, error: loadError } = useAutomations();
  const { people, reload: reloadPeople } = usePeople();
  const [targets, setTargets] = useState<SwitchTarget[]>([]);
  const [devices, setDevices] = useState<ManagedDevice[]>([]);
  const { settings, setSettings } = useAutomationSettings();
  const [tab, setTab] = useState<Tab>('rules');
  const [builder, setBuilder] = useState<{ open: boolean; editing: Automation | null; preset?: BuilderPreset }>({ open: false, editing: null });
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<string | null>(null);

  const loadSettings = useCallback(() => getAutomationSettings().then(s => {
    // First visit (or a server still on UTC): adopt this browser's timezone,
    // so "18:00" means 6 PM where the user lives.
    const tz = browserTimezone();
    if (s.timezone === 'UTC' && tz !== 'UTC') return saveAutomationSettings({ timezone: tz }).then(setSettings);
    setSettings(s);
  }).catch(e => setError(apiError(e))), []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadSwitchTargets().then(setTargets).catch(e => setError(apiError(e)));
    listServerDevices().then(setDevices).catch(() => {});
    loadSettings();
  }, [loadSettings]);

  const tz = settings?.timezone;
  const deviceTz = browserTimezone();
  const adoptDeviceTz = () => saveAutomationSettings({ timezone: deviceTz }).then(setSettings).then(() => reload()).catch(e => setError(apiError(e)));

  const byKey = useMemo(() => Object.fromEntries(targets.map(t => [t.key, t])), [targets]);
  const timers = automations.filter(isTimer);
  const presenceRules = automations.filter(a => !isTimer(a));

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(apiError(e));
    }
    reload();
  };

  const toggle = (a: Automation, on: boolean) => act(() => setAutomationEnabled(a.id, on));
  const remove = (a: Automation) => {
    if (!window.confirm('Delete this automation?')) return;
    act(() => deleteAutomation(a.id));
  };
  const test = (a: Automation) => act(async () => {
    await runAutomation(a.id);
    setTested(a.id);
    setTimeout(() => setTested(t => (t === a.id ? null : t)), 1500);
  });

  const openNew = (preset?: BuilderPreset) => setBuilder({ open: true, editing: null, preset });

  const status = (a: Automation): { text: string; color: string } => {
    if (!a.enabled) return { text: 'Off', color: C.faint };
    if (a.next_fire_at) return { text: `Next: ${describeInstant(a.next_fire_at, undefined, undefined, tz)} · ${describeCountdown(a.next_fire_at)}`, color: C.accent };
    if (!isTimer(a)) {
      const last = a.last_fired_at ? ` · last ran ${describeInstant(a.last_fired_at, undefined, undefined, tz)}` : '';
      return { text: `Waiting${last}`, color: C.on };
    }
    return { text: 'Not scheduled', color: C.warn };
  };

  const card = (a: Automation) => {
    const d = describeAutomation(a, people, byKey, undefined, undefined, tz);
    const s = status(a);
    return (
      <div key={a.id} style={{
        background: C.card, border: `2px solid ${a.enabled ? C.border : '#22252d'}`, borderRadius: 16, padding: 16,
        display: 'flex', flexDirection: 'column', gap: 12, opacity: a.enabled ? 1 : 0.7,
      }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {a.name && <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.08em', color: C.faint, marginBottom: 4, textTransform: 'uppercase' }}>{a.name}</div>}
            <div style={{ fontSize: 15, fontWeight: 800, color: C.text, lineHeight: 1.35 }}>{d.when}</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: C.body, marginTop: 4, lineHeight: 1.35 }}>
              <span style={{ color: C.accent }}>→ </span>{d.then}
            </div>
          </div>
          <Switch on={a.enabled} label={a.enabled ? 'Turn this automation off' : 'Turn this automation on'} onChange={v => toggle(a, v)} />
        </div>
        <div style={{ fontSize: 12, fontWeight: 700, color: s.color }}>{s.text}</div>
        <div style={{ display: 'flex', gap: 8, marginTop: 'auto' }}>
          <Button small onClick={() => test(a)}>{tested === a.id ? 'Sent ✓' : 'Test now'}</Button>
          <Button small onClick={() => setBuilder({ open: true, editing: a })}>Edit</Button>
          <div style={{ flex: 1 }} />
          <Button small kind="danger" onClick={() => remove(a)}>Delete</Button>
        </div>
      </div>
    );
  };

  const section = (title: string, hint: string, items: Automation[]) => items.length > 0 && (
    <div style={{ marginBottom: 22 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10 }}>
        <span style={{ fontSize: 13, fontWeight: 800, letterSpacing: '0.12em', color: '#7b8290' }}>{title}</span>
        <span style={{ fontSize: 12, color: C.faint }}>{hint}</span>
      </div>
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: wide ? 'repeat(auto-fill, minmax(360px, 1fr))' : '1fr' }}>
        {items.map(card)}
      </div>
    </div>
  );

  const tabBtn = (t: Tab, label: string) => (
    <button key={t} type="button" onClick={() => setTab(t)} aria-pressed={tab === t} style={{
      padding: '9px 16px', borderRadius: 11, border: 'none', cursor: 'pointer', fontFamily: 'inherit',
      fontSize: 14, fontWeight: 800, background: tab === t ? C.raised : 'transparent', color: tab === t ? C.text : C.faint,
    }}>{label}</button>
  );

  const homeCount = people.filter(p => p.is_home).length;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginBottom: 16 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.16em', color: '#7b8290', marginBottom: 6 }}>RUNS BY ITSELF</div>
          <h2 style={{ fontSize: wide ? 24 : 21, fontWeight: 800, letterSpacing: '-0.01em', color: C.text, margin: '0 0 8px' }}>Automations</h2>
          <p style={{ fontSize: 14, color: C.muted, lineHeight: 1.5, maxWidth: 560, margin: 0 }}>
            Timers and rules that switch your lights for you — even when the app is closed.
            {people.length > 0 && ` ${homeCount === 0 ? 'Nobody is' : `${homeCount} of ${people.length} ${people.length === 1 ? 'person is' : 'people are'}`} home right now.`}
          </p>
        </div>
        {tab === 'rules' && <Button kind="primary" onClick={() => openNew()}>+ New automation</Button>}
      </div>

      <div style={{ display: 'flex', gap: 4, marginBottom: 18, padding: 4, borderRadius: 14, background: C.card, border: `2px solid ${C.border}`, width: 'fit-content' }}>
        {tabBtn('rules', `Automations${automations.length ? ` (${automations.length})` : ''}`)}
        {tabBtn('people', `People${people.length ? ` (${people.length})` : ''}`)}
      </div>

      {error && <div style={{ marginBottom: 14 }}><Note tone="error">{error}</Note></div>}
      {tz && tz !== deviceTz && (
        <div style={{ marginBottom: 14 }}>
          <Note tone="warn">
            Times here are in {tz.replace(/_/g, ' ')} (your home&apos;s timezone), but this device is set to{' '}
            {deviceTz.replace(/_/g, ' ')}.{' '}
            <button onClick={adoptDeviceTz} style={{ background: 'none', border: 'none', padding: 0, color: C.accent, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>
              Use {deviceTz.replace(/_/g, ' ')} instead
            </button>
          </Note>
        </div>
      )}

      {tab === 'rules' ? (
        isLoading ? (
          <div style={{ color: C.faint }}>Loading…</div>
        ) : loadError && automations.length === 0 ? (
          <Note tone="error">Couldn’t reach the Nexora server, which runs automations. Check your connection.</Note>
        ) : automations.length === 0 ? (
          <div style={{ border: '2px dashed #2c313c', borderRadius: 16, padding: wide ? '32px 24px' : '24px 16px' }}>
            <p style={{ color: C.body, margin: '0 0 6px', fontSize: 15, fontWeight: 800, textAlign: 'center' }}>No automations yet</p>
            <p style={{ color: C.faint, fontSize: 13, margin: '0 0 18px', textAlign: 'center' }}>Start from one of these:</p>
            <div style={{ display: 'grid', gap: 10, gridTemplateColumns: wide ? 'repeat(3, 1fr)' : '1fr' }}>
              {EXAMPLES.map(x => (
                <button key={x.title} type="button" onClick={() => openNew(x.preset)} style={{
                  textAlign: 'left', padding: 14, borderRadius: 14, border: `2px solid ${C.border}`, background: C.card,
                  cursor: 'pointer', fontFamily: 'inherit',
                }}>
                  <div style={{ fontSize: 14, fontWeight: 800, color: C.text }}>{x.title}</div>
                  <div style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>{x.hint}</div>
                </button>
              ))}
            </div>
            <p style={{ color: C.faint, fontSize: 12, margin: '16px 0 0', textAlign: 'center' }}>
              Tip: for a quick “turn off in 30 min”, tap the clock on any light on the Home screen.
            </p>
          </div>
        ) : (
          <>
            {section('ARRIVE & LEAVE', 'when phones join or leave your Wi-Fi', presenceRules)}
            {section('TIMERS & SCHEDULES', 'at a time of day', timers)}
            {presenceRules.length > 0 && people.length === 0 && (
              <Note tone="warn">Arrive / leave rules need at least one phone. Add one on the People tab.</Note>
            )}
          </>
        )
      ) : (
        <PresencePanel
          people={people}
          settings={settings}
          devices={devices}
          onChanged={() => { reloadPeople(); loadSettings(); }}
        />
      )}

      <AutomationBuilder
        open={builder.open}
        editing={builder.editing}
        preset={builder.preset}
        targets={targets}
        people={people}
        timezone={settings?.timezone ?? browserTimezone()}
        onClose={() => setBuilder({ open: false, editing: null })}
        onSaved={() => { setBuilder({ open: false, editing: null }); reload(); }}
        onManagePeople={() => { setBuilder({ open: false, editing: null }); setTab('people'); }}
      />
    </div>
  );
}
