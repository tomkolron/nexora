'use client';
// One room on Home: its name, how much is on, "Turn all off", rename in place,
// the ⋯ menu (rename, add device, hide, delete), then its tiles. While Home is
// in "Edit layout" mode a grip on the left drags the room up or down.

import { useEffect, useRef, useState } from 'react';
import { Reorder, useDragControls } from 'framer-motion';
import { Eye, EyeOff, GripVertical, Pencil, Plus, Trash2 } from 'lucide-react';
import DeviceWidget from '@/components/DeviceWidget';
import { IntegrationDeviceTile, applyIntegrationCommand, parseLightState } from '@/components/IntegrationDeviceTile';
import { TimerCorner } from './DeviceTimers';
import { DeviceDashboard, IntegrationDevice, ManagedDevice, Template, TemplateComponent, resolveComponentDevice, sendIntegrationDeviceCommand } from '@/lib/api';
import { ActionState } from '@/lib/commands';
import { readAcState } from '@/lib/ac';
import { HomeMenu, type MenuItem } from './HomeMenu';
import { IconButton, MoreIcon } from './IconButton';
import { usePopover } from '../lib/homeUi';
import { FONT, T } from '../tokens';

const CONTROLLABLE = ['toggle', 'ac', 'tv', 'dimmer'];
/** Tiles that get a timer — what the server can switch on/off (see execute.rs). */
const TIMEABLE = ['toggle', 'dimmer', 'tv'];
const TIMEABLE_INTEGRATION = ['light', 'switch'];
/** Read-only tiles: they send no commands, so they stay usable while connecting. */
const READ_ONLY = ['gauge', 'sensor'];

type Props = {
  room: Template;
  board: DeviceDashboard | null;
  /** Components to show grayed out when no device is attached. */
  fallbackComponents?: TemplateComponent[];
  /** Integration devices assigned to this room. */
  intDevices?: IntegrationDevice[];
  /** All ESP32 devices in this room, oldest first (index 0 = default target).
   *  When provided, each widget routes its commands/state to the device its
   *  component is assigned to instead of the single board device. */
  roomDevices?: ManagedDevice[];
  /** Per-device connectivity — falls back to the room-level `connected`. */
  deviceConnected?: (deviceId: string) => boolean;
  /** True while a firmware update is being pushed to the device. */
  deviceUpdating?: (deviceId: string) => boolean;
  /** True while the page is still waiting to hear from a silent device. */
  deviceConnecting?: (deviceId: string) => boolean;
  /** The room's devices exist but their controls couldn't be loaded. */
  boardError?: boolean;
  onRetry?: () => void;
  layout: 'wide' | 'narrow';
  online: boolean;
  connected: boolean;
  getState: (deviceId: string, topicSuffix: string) => string | undefined;
  onCommand: (deviceId: string, cmdSuffix: string, value: string) => void;
  onRoomAction: (roomId: string, target: ActionState) => void;
  /** Opens the room's page, where devices and controls are added. */
  onEditRoom?: (roomId: string) => void;
  onRename?: (roomId: string, name: string) => void;
  /** Hidden from the home page (shown because "Show hidden rooms" is on). */
  hidden?: boolean;
  onToggleHidden?: (roomId: string, hidden: boolean) => void;
  onDeleteRoom?: (room: Template) => void;
  /** Home is in "Edit layout" mode: show the drag grip. */
  reorderable?: boolean;
};

/** Placeholder tiles while a room's controls load. */
export function TileSkeletons({ count }: { count: number; wide?: boolean }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} style={{ height: 148, borderRadius: 16, background: T.surface, border: `1px solid ${T.border}` }} />
      ))}
    </>
  );
}

export function tileGrid(wide: boolean): React.CSSProperties {
  return wide
    ? { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', alignItems: 'stretch' }
    : { display: 'grid', gap: 10, gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', alignItems: 'stretch' };
}

const sortByGrid = (cs: TemplateComponent[]) =>
  [...cs].sort((a, b) => a.grid_y !== b.grid_y ? a.grid_y - b.grid_y : a.grid_x - b.grid_x);

function RoomName({ name, editing, onSave, onCancel }: {
  name: string; editing: boolean; onSave: (name: string) => void; onCancel: () => void;
}) {
  const [draft, setDraft] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing) return;
    setDraft(name);
    requestAnimationFrame(() => input.current?.select());
  }, [editing, name]);
  // An empty name reverts.
  const save = () => (draft.trim() && draft.trim() !== name ? onSave(draft.trim()) : onCancel());
  if (!editing) {
    return (
      <h2 style={{
        margin: 0, fontFamily: FONT.display, fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', color: T.text,
        lineHeight: 1.15, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      }}>{name}</h2>
    );
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <input
        ref={input}
        value={draft}
        maxLength={60}
        aria-label="Room name"
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') onCancel(); }}
        style={{
          width: 240, maxWidth: '60vw', boxSizing: 'border-box', padding: '4px 10px', borderRadius: 8,
          background: T.bg, border: `1px solid ${T.range}`, color: T.text, outline: 'none',
          fontFamily: FONT.display, fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em',
        }}
      />
      <button type="button" onClick={save} style={{
        padding: '7px 12px', borderRadius: 8, border: 'none', background: T.accent, color: T.inkOnAccent,
        fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
      }}>Done</button>
    </div>
  );
}

export default function DraggableRoom({ room, board, fallbackComponents, intDevices = [], roomDevices, deviceConnected, deviceUpdating, deviceConnecting, boardError = false, onRetry, layout, online, connected, getState, onCommand, onRoomAction, onEditRoom, onRename, hidden = false, onToggleHidden, onDeleteRoom, reorderable = false }: Props) {
  const controls = useDragControls();
  const [menuOpen, setMenuOpen] = usePopover(`room:${room.id}`);
  const [renaming, setRenaming] = useState(false);
  const [intOptimistic, setIntOptimistic] = useState<Record<string, string | null>>({});
  const isWide = layout === 'wide';

  const sortedComponents = board ? sortByGrid(board.components) : [];
  const devFor = (c: TemplateComponent) => (roomDevices?.length ? resolveComponentDevice(c, roomDevices)?.id : undefined) ?? board?.device.id ?? '';

  // "1 of 2 on" counts what Turn all on/off would switch.
  const controllable = sortedComponents.filter(c => CONTROLLABLE.includes(c.component_type));
  const onCount = controllable.filter(c => {
    const s = (suffix: string) => getState(devFor(c), suffix);
    switch (c.component_type) {
      case 'toggle': return s(c.topic_suffix) === 'ON';
      case 'dimmer': return (parseInt(s(c.topic_suffix) ?? '0', 10) || 0) > 0;
      case 'tv': return s(`${c.topic_suffix}/power`) === 'ON';
      case 'ac': return readAcState(f => s(`${c.topic_suffix}/${f}`)).power === 'ON';
      default: return false;
    }
  }).length;

  // Per-device breakdown when available (multi-device rooms) — otherwise fall
  // back to the single `online` boolean the caller computed.
  const deviceTotal = roomDevices?.length ?? 0;
  const devicesOnline = (deviceTotal > 0 && deviceConnected)
    ? roomDevices!.filter(d => deviceConnected(d.id)).length
    : 0;
  // An update outranks connectivity: the device is rebooting, not gone.
  const updating = deviceTotal > 0 && Boolean(deviceUpdating) && roomDevices!.some(d => deviceUpdating!(d.id));
  // Nothing has answered yet, but the page is still connecting: don't call it offline.
  const connecting = !updating && deviceTotal > 0 && devicesOnline === 0 && Boolean(deviceConnecting)
    && roomDevices!.some(d => deviceConnecting!(d.id));
  const health = updating ? 'Updating'
    : connecting ? 'Connecting…'
    : deviceTotal > 0 && devicesOnline === 0 ? 'Offline'
    : deviceTotal > 1 && devicesOnline < deviceTotal ? `${devicesOnline} of ${deviceTotal} controllers online`
    : deviceTotal === 0 && !online && board ? 'Offline'
    : null;

  const handleIntCommand = (dev: IntegrationDevice) => async (command: string, params?: Record<string, unknown>) => {
    const stateKey = `${dev.integration_id}:${dev.external_id}`;
    const current = stateKey in intOptimistic ? intOptimistic[stateKey] : dev.state;
    const next = applyIntegrationCommand(current, command, params);
    setIntOptimistic(p => ({ ...p, [stateKey]: next }));
    try {
      await sendIntegrationDeviceCommand(dev.integration_id, dev.external_id, command, params);
    } catch {
      setIntOptimistic(p => ({ ...p, [stateKey]: current }));
    }
  };

  const menu: MenuItem[] = [
    ...(onRename ? [{ key: 'rename', label: 'Rename room', icon: Pencil, onSelect: () => setRenaming(true) }] : []),
    ...(onEditRoom ? [{ key: 'add', label: 'Add device', icon: Plus, onSelect: () => onEditRoom(room.id) }] : []),
    ...(onToggleHidden ? [{
      key: 'hide', label: hidden ? 'Show on Home' : 'Hide from Home', icon: hidden ? Eye : EyeOff,
      onSelect: () => onToggleHidden(room.id, !hidden),
    }] : []),
    ...(onDeleteRoom ? [{ key: 'delete', label: 'Delete room', icon: Trash2, danger: true, onSelect: () => onDeleteRoom(room) }] : []),
  ];

  const anyOn = onCount > 0;
  const header = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', minHeight: 32 }}>
      {reorderable && (
        // Only the grip starts a drag, so tiles stay tappable.
        <span
          onPointerDown={(e) => controls.start(e)}
          aria-label="Drag to reorder room"
          style={{ display: 'flex', cursor: 'grab', touchAction: 'none', color: T.muted2, marginLeft: -4 }}
        >
          <GripVertical size={18} strokeWidth={1.75} aria-hidden />
        </span>
      )}
      <RoomName
        name={room.name}
        editing={renaming}
        onSave={name => { setRenaming(false); onRename?.(room.id, name); }}
        onCancel={() => setRenaming(false)}
      />
      {!renaming && (
        <span style={{ fontFamily: FONT.mono, fontSize: 12, color: T.muted, whiteSpace: 'nowrap' }}>
          {controllable.length > 0 && `${onCount} of ${controllable.length} on`}
          {health && (
            <span className={connecting ? 'nx-pulse' : undefined} style={{ color: health === 'Updating' ? T.warn : T.reconnecting }}>
              {controllable.length > 0 ? ' · ' : ''}{health}
            </span>
          )}
        </span>
      )}
      {hidden && (
        <span style={{ fontSize: 12, fontWeight: 500, color: T.muted, background: T.surface2, borderRadius: 6, padding: '2px 8px' }}>Hidden</span>
      )}
      <span style={{ flex: 1 }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        {controllable.length > 0 && (
          <button
            type="button"
            disabled={!connected}
            onClick={() => onRoomAction(room.id, anyOn ? 'off' : 'on')}
            style={{
              padding: '6px 10px', borderRadius: 8, border: 'none', background: 'transparent', fontFamily: 'inherit',
              fontSize: 13, fontWeight: 500, color: T.text2, cursor: connected ? 'pointer' : 'default', opacity: connected ? 1 : 0.45,
            }}
            className="nx-menu-item"
          >{anyOn ? 'Turn all off' : 'Turn all on'}</button>
        )}
        {onRename && <IconButton icon={Pencil} label={`Rename ${room.name}`} size={32} onClick={() => setRenaming(true)} />}
        {menu.length > 0 && (
          <div style={{ position: 'relative' }}>
            <IconButton icon={MoreIcon} label="Room actions" size={32} pressed={menuOpen} onClick={() => setMenuOpen(!menuOpen)} />
            <HomeMenu open={menuOpen} onClose={() => setMenuOpen(false)} items={menu} wide={isWide} title={isWide ? undefined : room.name} />
          </div>
        )}
      </div>
    </div>
  );

  const fallbackGrid = (dim: boolean) => (fallbackComponents ?? []).length > 0 && (
    <div className={dim ? undefined : 'nx-pulse'} style={{ ...tileGrid(isWide), opacity: dim ? 0.35 : 1, pointerEvents: 'none' }}>
      {sortByGrid(fallbackComponents ?? []).map(c => (
        <DeviceWidget key={c.id} component={c} state={undefined} connected={false} onCommand={() => {}} layout={layout} />
      ))}
    </div>
  );

  // Integration devices assigned to this room, after its own tiles.
  const intTiles = intDevices.map(dev => {
            const stateKey = `${dev.integration_id}:${dev.external_id}`;
            const effectiveState = stateKey in intOptimistic ? intOptimistic[stateKey] : dev.state;
            const ls = dev.device_type === 'light' ? parseLightState(effectiveState) : null;
            return (
              <IntegrationDeviceTile
                key={stateKey}
                dev={dev}
                effectiveState={effectiveState}
                onCommand={handleIntCommand(dev)}
                corner={TIMEABLE_INTEGRATION.includes(dev.device_type) ? (
                  <TimerCorner
                    target={{ kind: 'integration_device', id: dev.id }}
                    name={dev.name}
                    isOn={ls ? ls.on : effectiveState === 'ON'}
                    wide={isWide}
                  />
                ) : undefined}
              />
            );
          });

  const note = (children: React.ReactNode) => (
    <p style={{ fontFamily: FONT.mono, fontSize: 12, color: T.faint, margin: 0 }}>{children}</p>
  );

  return (
    <Reorder.Item
      value={room.id}
      dragListener={false}
      dragControls={controls}
      as="section"
      style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 14 }}
    >
      {header}

      {!board && deviceTotal > 0 ? (
        // The room has devices; their controls are still loading (or failed to).
        <>
          {boardError && note(<>
            Couldn&apos;t load this room&apos;s controls.{' '}
            {onRetry && (
              <button onClick={onRetry} style={{ background: 'none', border: 'none', padding: 0, color: T.accent, font: 'inherit', cursor: 'pointer' }}>
                Try again
              </button>
            )}
          </>)}
          {(fallbackComponents ?? []).length > 0
            ? fallbackGrid(boardError)
            : !boardError && <div className="nx-pulse" style={tileGrid(isWide)}><TileSkeletons count={2} /></div>}
        </>
      ) : !board && intDevices.length > 0 ? (
        <div style={tileGrid(isWide)}>{intTiles}</div>
      ) : !board ? (
        <>
          {note(<>
            No device attached.{' '}
            <a href="/devices" style={{ color: T.accent, textDecoration: 'none' }}>Add one →</a>
          </>)}
          {fallbackGrid(true)}
        </>
      ) : board.components.length === 0 && intDevices.length === 0 ? (
        note('Nothing in this room yet.')
      ) : (
        <div style={tileGrid(isWide)}>
          {sortedComponents.map(c => {
            const devId = devFor(c);
            const live = deviceConnected ? deviceConnected(devId) : connected;
            // Still connecting: show the last known state rather than greyed out
            // as if offline; controls pulse and aren't tappable yet. Read-only
            // tiles (gauges, sensors) aren't wrapped: they send no commands, and
            // a sensor's history stays openable. Controls always are wrapped, so
            // a reconnect doesn't remount them.
            const waiting = !live && Boolean(deviceConnecting?.(devId));
            const tile = (
              <DeviceWidget
                key={c.id}
                component={c}
                state={getState(devId, c.topic_suffix)}
                getState={(suffix) => getState(devId, suffix)}
                connected={live || waiting}
                onCommand={(cmd, val) => onCommand(devId, cmd, val)}
                layout={layout}
                deviceId={devId}
                timerTarget={TIMEABLE.includes(c.component_type) ? { kind: 'component', id: c.id } : undefined}
              />
            );
            if (READ_ONLY.includes(c.component_type)) return tile;
            return (
              <div
                key={c.id}
                className={waiting ? 'nx-pulse' : undefined}
                style={{ display: 'flex', flexDirection: 'column', minWidth: 0, ...(waiting ? { pointerEvents: 'none' } : {}) }}
                aria-busy={waiting || undefined}
                // inert (no taps, no keyboard) while waiting; React 18 has no prop for it.
                ref={el => { el?.toggleAttribute('inert', waiting); }}
              >
                {tile}
              </div>
            );
          })}
          {intTiles}
        </div>
      )}
    </Reorder.Item>
  );
}
