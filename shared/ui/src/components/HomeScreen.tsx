'use client';
// The Home page body, shared by the web app and the desktop/mobile app. Each
// page owns the data (rooms, live device state, commands) and hands it in;
// this lays it out: greeting, room filter, the Commands row, the rooms, the
// hidden-rooms switch and the "+" for a new room.

import { useEffect, useState, type ReactNode } from 'react';
import { Reorder } from 'framer-motion';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import MobileHeader from '@/components/MobileHeader';
import HomeCommands from '@/components/HomeCommands';
import CommandModal from '@/components/CommandModal';
import { HealthNotice } from '@/components/DeviceHealth';
import { Template, User } from '@/lib/api';
import { CatalogRoom, Command, CommandInput } from '@/lib/commands';
import { usePeople } from '../lib/automations';
import { AddRoomButton, HiddenRoomsToggle, HomeSkeleton } from './HomeRooms';
import { clock, FONT, T } from '../tokens';

export type RoomRenderOptions = { reorderable: boolean };

type Props = {
  user: User | undefined;
  isWide: boolean;
  loading: boolean;
  /** Rooms to list, in home order (hidden ones only while they're shown). */
  rooms: Template[];
  renderRoom: (room: Template, opts: RoomRenderOptions) => ReactNode;
  /** Shown instead of the rooms when there are none (welcome or load error). */
  emptyState: ReactNode;
  commands: Command[];
  appliedCommandId: string | null;
  onRunCommand: (cmd: Command) => void;
  catalog: CatalogRoom[];
  onCreateCommand: (data: CommandInput) => void;
  hiddenRoomNames: string[];
  showHidden: boolean;
  onToggleShowHidden: () => void;
  lightsOn: number;
  onReorder: (roomIds: string[]) => void;
  onAddRoom: () => void;
  /** Sheets the page owns (new room, delete room). */
  children?: ReactNode;
};

function greeting(d: Date): string {
  const h = d.getHours();
  return h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

/** "Tom is home" / "Tom and Dana are home" / "Nobody's home", or null without people. */
function presenceLine(people: { name: string; is_home: boolean }[]): string | null {
  if (people.length === 0) return null;
  const home = people.filter(p => p.is_home).map(p => p.name);
  if (home.length === 0) return "Nobody's home";
  if (home.length === 1) return `${home[0]} is home`;
  if (home.length === 2) return `${home[0]} and ${home[1]} are home`;
  return `${home.length} people are home`;
}

export default function HomeScreen({
  user, isWide, loading, rooms, renderRoom, emptyState, commands, appliedCommandId, onRunCommand,
  catalog, onCreateCommand, hiddenRoomNames, showHidden, onToggleShowHidden, lightsOn, onReorder, onAddRoom, children,
}: Props) {
  const [filter, setFilter] = useState<string>('all');
  const [editLayout, setEditLayout] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const { people } = usePeople(Boolean(user));
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  // A room that went away (deleted, hidden) can't stay picked.
  useEffect(() => {
    if (filter !== 'all' && !rooms.some(r => r.id === filter)) setFilter('all');
  }, [rooms, filter]);

  const firstName = user?.name?.split(' ')[0] ?? '';
  const presence = presenceLine(people);
  const shown = filter === 'all' ? rooms : rooms.filter(r => r.id === filter);

  const header = (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
      <div style={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <h1 style={{
          margin: 0, fontFamily: FONT.display, fontSize: isWide ? 40 : 30, fontWeight: 600,
          letterSpacing: '-0.035em', lineHeight: 1.05, color: T.text,
        }}>{greeting(now)}{firstName ? `, ${firstName}` : ''}</h1>
        {/* Wraps between phrases, never inside one. */}
        <span style={{ display: 'flex', flexWrap: 'wrap', columnGap: 8, rowGap: 2, fontFamily: FONT.mono, fontSize: 13, color: T.muted }}>
          <span style={{ whiteSpace: 'nowrap' }}>
            {now.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')} · {clock(now)}
          </span>
          <span style={{ whiteSpace: 'nowrap' }}>· <span style={{ color: T.accent }}>{lightsOn} light{lightsOn === 1 ? '' : 's'} on</span></span>
          {presence && <span style={{ whiteSpace: 'nowrap' }}>· {presence}</span>}
        </span>
      </div>
      {rooms.length > 1 && (
        <button
          type="button"
          onClick={() => setEditLayout(v => !v)}
          aria-pressed={editLayout}
          className="nx-menu-item"
          style={{
            padding: '10px 14px', borderRadius: 10, border: 'none', fontFamily: 'inherit', fontSize: 14, fontWeight: 500, cursor: 'pointer',
            background: editLayout ? T.accent : 'transparent', color: editLayout ? T.inkOnAccent : T.text2,
          }}
        >{editLayout ? 'Done' : 'Edit layout'}</button>
      )}
    </div>
  );

  const chip = (key: string, label: string) => {
    const sel = filter === key;
    return (
      <button
        key={key}
        type="button"
        aria-pressed={sel}
        onClick={() => setFilter(key)}
        style={{
          padding: '8px 14px', borderRadius: 999, flexShrink: 0, cursor: 'pointer', fontFamily: 'inherit',
          fontSize: 13.5, fontWeight: 500, whiteSpace: 'nowrap',
          background: sel ? T.border : 'transparent', border: `1px solid ${sel ? T.range : T.border}`,
          color: sel ? T.text : T.muted,
        }}
      >{label}</button>
    );
  };

  const body = loading ? (
    <HomeSkeleton wide={isWide} />
  ) : (
    <>
      {header}
      <HealthNotice />
      {rooms.length > 1 && (
        <div style={{ display: 'flex', gap: 8, overflowX: 'auto', margin: isWide ? 0 : '0 -16px', padding: isWide ? '0 0 2px' : '0 16px 2px', scrollbarWidth: 'none' }}>
          {chip('all', 'All rooms')}
          {rooms.map(r => chip(r.id, r.name))}
        </div>
      )}
      {filter === 'all' && rooms.length > 0 && (
        <HomeCommands commands={commands} appliedId={appliedCommandId} onRun={onRunCommand} onNew={() => setBuilderOpen(true)} />
      )}
      {rooms.length === 0 ? emptyState : (
        <Reorder.Group
          axis="y"
          as="div"
          values={shown.map(r => r.id)}
          onReorder={filter === 'all' ? onReorder : () => {}}
          style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: isWide ? 36 : 28 }}
        >
          {shown.map(r => renderRoom(r, { reorderable: editLayout && filter === 'all' }))}
        </Reorder.Group>
      )}
      {filter === 'all' && <HiddenRoomsToggle names={hiddenRoomNames} showing={showHidden} onToggle={onToggleShowHidden} />}
    </>
  );

  const inner: React.CSSProperties = {
    maxWidth: 1160, margin: '0 auto', boxSizing: 'border-box',
    padding: isWide ? '40px 40px 112px' : '8px 16px 88px',
    display: 'flex', flexDirection: 'column', gap: isWide ? 36 : 28,
  };

  return (
    <div style={{ background: T.bg, width: '100%' }}>
      {isWide ? (
        <div style={{ minHeight: '100dvh' }}>
          <NavBar />
          <main style={inner}>{body}</main>
        </div>
      ) : (
        <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <MobileHeader />
          <main style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
            <div style={inner}>{body}</div>
          </main>
          <MobileTabBar />
        </div>
      )}
      {user && !loading && <AddRoomButton wide={isWide} onClick={onAddRoom} />}
      <CommandModal
        open={builderOpen}
        editing={null}
        catalog={catalog}
        layout={isWide ? 'wide' : 'narrow'}
        onSave={data => { setBuilderOpen(false); onCreateCommand(data); }}
        onClose={() => setBuilderOpen(false)}
      />
      {children}
    </div>
  );
}
