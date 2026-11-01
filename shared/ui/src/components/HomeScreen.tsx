'use client';
// The Home page body, shared by the web app and the desktop/mobile app. Each
// page owns the data (rooms, live device state, commands) and hands it in;
// this lays it out: greeting, room filter, the rooms and the Commands row
// (all draggable), the hidden-rooms switch and the "+" for a new room.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Reorder } from 'framer-motion';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import MobileHeader from '@/components/MobileHeader';
import HomeCommands from '@/components/HomeCommands';
import { HealthNotice } from '@/components/DeviceHealth';
import { Template, User } from '@/lib/api';
import { Command } from '@/lib/commands';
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
  /** Where the Commands row sits among the rooms (0 = above them all). */
  commandsPosition: number;
  hiddenRoomNames: string[];
  showHidden: boolean;
  onToggleShowHidden: () => void;
  lightsOn: number;
  /** The new order: room ids, with 'commands' where the Commands row is. */
  onReorder: (keys: string[]) => void;
  /** Omitted for accounts that can't add rooms (shared-home members). */
  onAddRoom?: () => void;
  /** Sheets the page owns (new room, delete room). */
  children?: ReactNode;
  /** A suggestion under the health notice (the app's home-screen widget card). */
  notice?: ReactNode;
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
  commandsPosition, hiddenRoomNames, showHidden, onToggleShowHidden, lightsOn, onReorder, onAddRoom, children, notice,
}: Props) {
  const [filter, setFilter] = useState<string>('all');
  // /dashboard?room=<id> opens on that room (setup ends there). It may not
  // have synced in yet, so it stays picked until it shows up.
  const wanted = useRef<string | null>(null);
  useEffect(() => {
    const room = new URLSearchParams(window.location.search).get('room');
    if (room) {
      wanted.current = room;
      setFilter(room);
    }
  }, []);
  const [now, setNow] = useState(() => new Date());
  const { people } = usePeople(Boolean(user));
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  // A room that went away (deleted, hidden) can't stay picked.
  useEffect(() => {
    if (filter === 'all') return;
    if (rooms.some(r => r.id === filter)) {
      if (filter === wanted.current) wanted.current = null;
    } else if (filter !== wanted.current) {
      setFilter('all');
    }
  }, [rooms, filter]);

  const firstName = user?.name?.split(' ')[0] ?? '';
  const presence = presenceLine(people);
  const all = filter === 'all';
  const shown = all ? rooms : rooms.filter(r => r.id === filter);
  const byId = new Map(rooms.map(r => [r.id, r] as const));
  // The Commands row is one more draggable item among the rooms (only when
  // all rooms are shown and there are commands to show).
  const items = shown.map(r => r.id);
  if (all && commands.length > 0) items.splice(Math.min(Math.max(commandsPosition, 0), items.length), 0, 'commands');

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
      {notice}
      {rooms.length > 1 && (
        <div style={{ display: 'flex', gap: 8, overflowX: 'auto', margin: isWide ? 0 : '0 -16px', padding: isWide ? '0 0 2px' : '0 16px 2px', scrollbarWidth: 'none' }}>
          {chip('all', 'All rooms')}
          {rooms.map(r => chip(r.id, r.name))}
        </div>
      )}
      {rooms.length === 0 ? emptyState : (
        <Reorder.Group
          axis="y"
          as="div"
          values={items}
          onReorder={all ? onReorder : () => {}}
          style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: isWide ? 36 : 28 }}
        >
          {items.map(key => key === 'commands' ? (
            <HomeCommands key="commands" commands={commands} appliedId={appliedCommandId} onRun={onRunCommand} />
          ) : renderRoom(byId.get(key)!, { reorderable: all }))}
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
      {user && !loading && onAddRoom && <AddRoomButton wide={isWide} onClick={onAddRoom} />}
      {children}
    </div>
  );
}
