'use client';
// The Automations page body, shared by the web app and the desktop/mobile app
// (each wraps it in its own NavBar / MobileTabBar).
//
//   Automations tab — one card per rule, written as a sentence, with an
//                     on/off switch, "Test now", Edit and Delete.
//   People tab      — whose phones count, the Wi-Fi watcher, leaving delay.

import { useEffect, useMemo, useState } from 'react';
import { ManagedDevice, useGetUser } from '@/lib/api';
import { canAuthor, canManage } from '../lib/home';
import { useHomePeople } from '../lib/people';
import {
  apiError, Automation, browserTimezone, deleteAutomation, describeAutomation,
  describeInstant, isTimer, listServerDevices, loadSwitchTargets, runAutomation,
  setAutomationEnabled, SwitchTarget, useAutomations, useAutomationSettings, usePeople, usesSun,
} from '../lib/automations';
import AutomationBuilder, { BuilderPreset } from './AutomationBuilder';
import { C, Note, Switch, useWide } from './AutomationUI';
import { PageHeader } from './PageHeader';
import { CalendarClock, LogIn, LogOut, Sunset, Timer } from 'lucide-react';
import SunLocation from './SunLocation';
import { alpha, FONT, T } from '../tokens';
import { AddFab, EditIcon, IconButton, TrashIcon } from './IconButton';
import { useIsWide } from '@/hooks/useIsWide';
import PresencePanel from './PresencePanel';
import { confirmAction } from './ConfirmDialog';

type Tab = 'rules' | 'people';

const EXAMPLES: { title: string; hint: string; preset: BuilderPreset }[] = [
  { title: 'When I get home', hint: 'Turn lights on as you walk in', preset: { kind: 'arrive' } },
  { title: 'When everyone leaves', hint: 'Make sure nothing is left on', preset: { kind: 'leave' } },
  { title: 'At a set time', hint: 'Every evening, weekdays, or just once', preset: { kind: 'time', repeat: 'weekly' } },
  { title: 'At sunset', hint: 'Porch light on as it gets dark, all year', preset: { kind: 'sun', sunEvent: 'sunset' } },
];

export default function AutomationsView() {
  const { user } = useGetUser();
  // Guests of a shared home see automations but can't change them (lib/home).
  const author = canAuthor(user);
  const { people: homePeople } = useHomePeople(Boolean(user?.home?.shared));
  const wide = useWide();
  // Same breakpoint as the page's tab bar, so the "+" sits above it.
  const pageWide = useIsWide();
  const { automations, reload, isLoading, error: loadError } = useAutomations();
  const { people, reload: reloadPeople } = usePeople();
  const [targets, setTargets] = useState<SwitchTarget[]>([]);
  const [devices, setDevices] = useState<ManagedDevice[]>([]);
  const { settings, reload: reloadSettings } = useAutomationSettings();
  const [tab, setTab] = useState<Tab>('rules');
  const [builder, setBuilder] = useState<{ open: boolean; editing: Automation | null; preset?: BuilderPreset }>({ open: false, editing: null });
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<string | null>(null);

  useEffect(() => {
    loadSwitchTargets().then(setTargets).catch(e => setError(apiError(e)));
    listServerDevices().then(setDevices).catch(() => {});
  }, []);

  const tz = settings?.timezone;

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
  const remove = async (a: Automation) => {
    if (!(await confirmAction({ title: 'Delete this automation?', message: 'It stops running right away.' }))) return;
    act(() => deleteAutomation(a.id));
  };
  const test = (a: Automation) => act(async () => {
    await runAutomation(a.id);
    setTested(a.id);
    setTimeout(() => setTested(t => (t === a.id ? null : t)), 1500);
  });

  const openNew = (preset?: BuilderPreset) => setBuilder({ open: true, editing: null, preset });

  const status = (a: Automation): { head: string; color: string; tail: string } => {
    const last = a.last_fired_at ? ` · last ran ${describeInstant(a.last_fired_at, undefined, false, tz)}` : '';
    if (!a.enabled) return { head: 'Paused', color: C.muted, tail: last };
    if (settings && !settings.location && usesSun(a)) return { head: 'Needs location', color: C.warn, tail: ' · share it below to follow the sun' };
    if (a.next_fire_at) return { head: 'Armed', color: C.on, tail: ` · next ${describeInstant(a.next_fire_at, undefined, false, tz)}` };
    if (!isTimer(a)) return { head: 'Armed', color: C.on, tail: last };
    return { head: 'Not scheduled', color: C.warn, tail: '' };
  };

  const iconFor = (a: Automation) =>
    a.trigger.type === 'arrive' ? LogIn : a.trigger.type === 'leave' ? LogOut : a.trigger.type === 'once' ? Timer : a.trigger.type === 'sun' ? Sunset : CalendarClock;

  const row = (a: Automation, i: number) => {
    const d = describeAutomation(a, people, byKey, undefined, false, tz);
    const st = status(a);
    const Icon = iconFor(a);
    const ran = tested === a.id;
    return (
      <div key={a.id} style={{
        display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', padding: '18px 20px',
        borderTop: i === 0 ? 'none' : `1px solid ${T.hairline}`,
      }}>
        <span style={{
          width: 40, height: 40, borderRadius: 12, background: T.chip, color: T.text2, flexShrink: 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}><Icon size={18} strokeWidth={1.75} aria-hidden /></span>
        <div style={{ flex: '1 1 240px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 15, fontWeight: 600, color: T.text }}>{a.name || d.when}</span>
          <span style={{ fontSize: 14, color: T.text2, lineHeight: 1.45 }}>{a.name ? `${d.when} → ${d.then}` : d.then}</span>
          <span style={{ fontFamily: FONT.mono, fontSize: 12, color: T.muted }}>
            <span style={{ color: st.color }}>{st.head}</span>{st.tail}
          </span>
        </div>
        {author && <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }}>
          <button type="button" onClick={() => test(a)} style={{
            padding: '8px 12px', borderRadius: 8, border: 'none', cursor: 'pointer', fontFamily: 'inherit',
            fontSize: 13, fontWeight: 500, minWidth: 74,
            background: ran ? alpha(T.online, 0.14) : T.surface2, color: ran ? T.online : T.text,
          }}>{ran ? 'Ran' : 'Run now'}</button>
          <IconButton icon={EditIcon} label="Edit automation" size={32} onClick={() => setBuilder({ open: true, editing: a })} />
          <IconButton icon={TrashIcon} label="Delete automation" tone="danger" size={32} onClick={() => remove(a)} />
          <Switch on={a.enabled} label={a.enabled ? 'Pause this automation' : 'Turn this automation on'} onChange={v => toggle(a, v)} />
        </div>}
      </div>
    );
  };

  const section = (title: string, hint: string, items: Automation[]) => items.length > 0 && (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontFamily: FONT.display, fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', color: T.text }}>{title}</h2>
        <span style={{ fontFamily: FONT.mono, fontSize: 12, color: T.faint }}>{hint}{tz ? ` · ${tz}` : ''}</span>
      </div>
      <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 16 }}>
        {items.map(row)}
      </div>
    </section>
  );

  const tabBtn = (t: Tab, label: string, count: number) => {
    const active = tab === t;
    return (
      <button key={t} type="button" role="tab" aria-selected={active} onClick={() => setTab(t)} style={{
        padding: '0 0 12px', border: 'none', borderBottom: `2px solid ${active ? T.accent : 'transparent'}`, marginBottom: -1,
        background: 'transparent', cursor: 'pointer', fontFamily: 'inherit', fontSize: 15,
        fontWeight: active ? 600 : 500, color: active ? T.text : T.muted, display: 'flex', alignItems: 'baseline', gap: 8,
      }}>
        {label}
        <span style={{ fontFamily: FONT.mono, fontSize: 12, color: T.muted, fontWeight: 400 }}>{count}</span>
      </button>
    );
  };

  const homeCount = people.filter(p => p.is_home).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: wide ? 36 : 28 }}>
      <PageHeader
        title="Automations"
        wide={pageWide}
        description={<>These run on the hub, even with the app closed.{people.length > 0 && ` ${homeCount === 0 ? 'Nobody is' : `${homeCount} of ${people.length} ${people.length === 1 ? 'person is' : 'people are'}`} home right now.`}</>}
      />

      <div role="tablist" style={{ display: 'flex', gap: 24, borderBottom: `1px solid ${T.hairline}` }}>
        {tabBtn('rules', 'Automations', automations.length)}
        {tabBtn('people', 'People', people.length)}
      </div>

      {error && <Note tone="error">{error}</Note>}

      {tab === 'rules' ? (
        isLoading ? (
          <div style={{ color: C.faint }}>Loading…</div>
        ) : loadError && automations.length === 0 ? (
          <Note tone="error">Couldn’t reach the Nexora server, which runs automations. Check your connection.</Note>
        ) : automations.length === 0 ? (
          <div style={{ border: `1px dashed ${T.borderStrong}`, borderRadius: 16, padding: wide ? '32px 24px' : '24px 16px' }}>
            <p style={{ fontFamily: FONT.display, color: T.text, margin: '0 0 6px', fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', textAlign: 'center' }}>No automations yet</p>
            {!author ? (
              <p style={{ color: C.faint, fontSize: 13, margin: 0, textAlign: 'center' }}>The home’s owner or a member can set some up.</p>
            ) : (<>
            <p style={{ color: C.faint, fontSize: 13, margin: '0 0 18px', textAlign: 'center' }}>Start from one of these:</p>
            <div style={{ display: 'grid', gap: 10, gridTemplateColumns: wide ? 'repeat(2, 1fr)' : '1fr' }}>
              {EXAMPLES.map(x => (
                <button key={x.title} type="button" onClick={() => openNew(x.preset)} style={{
                  textAlign: 'left', padding: 14, borderRadius: 14, border: `1px solid ${C.border}`, background: C.card,
                  cursor: 'pointer', fontFamily: 'inherit',
                }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>{x.title}</div>
                  <div style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>{x.hint}</div>
                </button>
              ))}
            </div>
            <p style={{ color: C.faint, fontSize: 12, margin: '16px 0 0', textAlign: 'center' }}>
              Tip: for a quick “turn off in 30 min”, tap the clock on any light on the Home screen.
            </p>
            </>)}
          </div>
        ) : (
          <>
            {section('Arrive and leave', 'when phones join or leave Wi-Fi', presenceRules)}
            {section('Timers and schedules', 'at a time of day or by the sun', timers)}
            {(settings?.location || automations.some(usesSun)) && <SunLocation settings={settings} canEdit={canManage(user)} />}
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
          onChanged={() => { reloadPeople(); reloadSettings(); }}
          fabWide={pageWide}
          canEdit={author}
          canConfigure={canManage(user)}
          members={homePeople?.members ?? []}
          onlyMine={canManage(user) ? undefined : user?.id}
        />
      )}
      {tab === 'rules' && author && <AddFab label="New automation" onClick={() => openNew()} wide={pageWide} />}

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
        canShareLocation={canManage(user)}
      />
    </div>
  );
}
