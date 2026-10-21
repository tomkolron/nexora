'use client';
import { useState } from 'react';
import { Reorder, useDragControls } from 'framer-motion';
import DeviceWidget from '@/components/DeviceWidget';
import { IntegrationDeviceTile, applyIntegrationCommand } from '@/components/IntegrationDeviceTile';
import { TimerAnchor } from './DeviceTimers';
import { DeviceDashboard, IntegrationDevice, ManagedDevice, Template, TemplateComponent, resolveComponentDevice, sendIntegrationDeviceCommand } from '@/lib/api';
import { ActionState } from '@/lib/commands';
import { DEVICE_STATUS_COLOR } from '@/lib/otaState';
import { EditIcon, IconButton } from './IconButton';

const CONTROLLABLE = ['toggle', 'ac', 'tv', 'dimmer'];
/** Tiles that get a timer badge — what the server can switch on/off (see execute.rs). */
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
  onEditRoom?: (roomId: string) => void;
  /** Hidden from the home page (shown because "Show hidden rooms" is on). */
  hidden?: boolean;
  onToggleHidden?: (roomId: string, hidden: boolean) => void;
  onDeleteRoom?: (room: Template) => void;
};

function GripIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden style={{ display: 'block' }}>
      <g fill="#6f7787">
        {[4, 8, 12].map(y => (
          <g key={y}>
            <circle cx={6} cy={y} r={1.4} />
            <circle cx={10} cy={y} r={1.4} />
          </g>
        ))}
      </g>
    </svg>
  );
}

function DotsIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden style={{ display: 'block' }}>
      <g fill="#9aa1ad">
        <circle cx={8} cy={3} r={1.5} />
        <circle cx={8} cy={8} r={1.5} />
        <circle cx={8} cy={13} r={1.5} />
      </g>
    </svg>
  );
}

/** Placeholder tiles while a room's controls load. */
export function TileSkeletons({ count, wide }: { count: number; wide: boolean }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} style={{
          height: wide ? 76 : 118, borderRadius: 14, background: '#15171d', border: '2px solid #2c313c',
        }} />
      ))}
    </>
  );
}

export default function DraggableRoom({ room, board, fallbackComponents, intDevices = [], roomDevices, deviceConnected, deviceUpdating, deviceConnecting, boardError = false, onRetry, layout, online, connected, getState, onCommand, onRoomAction, onEditRoom, hidden = false, onToggleHidden, onDeleteRoom }: Props) {
  const controls = useDragControls();
  const [menuOpen, setMenuOpen] = useState(false);
  const [intOptimistic, setIntOptimistic] = useState<Record<string, string | null>>({});
  const isWide = layout === 'wide';

  const sortedComponents = board ? [...board.components].sort((a, b) =>
    a.grid_y !== b.grid_y ? a.grid_y - b.grid_y : a.grid_x - b.grid_x
  ) : [];
  const hasControllable = board ? board.components.some(c => CONTROLLABLE.includes(c.component_type)) : false;
  const hasMenu = hasControllable || Boolean(onToggleHidden) || Boolean(onDeleteRoom);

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
  const statusColor = updating
    ? DEVICE_STATUS_COLOR.updating
    : connecting
      ? DEVICE_STATUS_COLOR.connecting
      : deviceTotal > 0
      ? (devicesOnline === deviceTotal ? '#34d27b' : devicesOnline > 0 ? '#f5c144' : '#6f7787')
      : (online ? '#34d27b' : '#6f7787');

  const runRoom = (target: ActionState) => {
    setMenuOpen(false);
    onRoomAction(room.id, target);
  };

  const menuAction = (f: () => void) => () => {
    setMenuOpen(false);
    f();
  };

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

  const menuItem = (label: string, dotColor: string, onClick: () => void, disabled = false) => (
    <button
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      style={{
        display: 'flex', alignItems: 'center', gap: 9, width: '100%', textAlign: 'left',
        padding: '9px 12px', borderRadius: 8, border: 'none', background: 'transparent',
        color: disabled ? '#6f7787' : '#e8eaf0', fontSize: 13, fontWeight: 700,
        cursor: disabled ? 'default' : 'pointer', fontFamily: 'inherit', opacity: disabled ? 0.55 : 1,
      }}
    >
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: dotColor, flexShrink: 0 }} />
      {label}
    </button>
  );

  return (
    <Reorder.Item
      value={room.id}
      dragListener={false}
      dragControls={controls}
      as="div"
      style={{ marginBottom: isWide ? 22 : 18, listStyle: 'none', opacity: hidden ? 0.55 : 1 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: isWide ? 9 : 8, marginBottom: isWide ? 12 : 10 }}>
        {/* Drag handle — only this starts a reorder, so widgets stay tappable. */}
        <span
          onPointerDown={(e) => controls.start(e)}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'grab', touchAction: 'none', padding: 2, marginLeft: -2, flexShrink: 0,
          }}
          aria-label="Drag to reorder room"
        >
          <GripIcon />
        </span>
        <span style={{ fontSize: isWide ? 16 : 15, fontWeight: 800, color: '#ffffff' }}>{room.name}</span>
        <div className={connecting ? 'nx-pulse' : undefined} style={{
          width: isWide ? 9 : 8, height: isWide ? 9 : 8, borderRadius: '50%', flexShrink: 0,
          background: statusColor,
        }} />
        {connecting && (
          <span style={{ fontSize: 11, fontWeight: 700, color: '#9aa1ad', flexShrink: 0 }}>Connecting…</span>
        )}
        {deviceTotal > 1 && !connecting && (
          <span style={{ fontSize: 11, fontWeight: 700, color: '#9aa1ad', flexShrink: 0 }}>
            {devicesOnline}/{deviceTotal}
          </span>
        )}
        {updating && (
          <span style={{ fontSize: 10.5, fontWeight: 800, color: DEVICE_STATUS_COLOR.updating, flexShrink: 0 }}>
            UPDATING
          </span>
        )}
        {hidden && (
          <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '0.05em', color: '#9aa1ad', background: '#1b1e26', borderRadius: 999, padding: '2px 8px', flexShrink: 0 }}>
            HIDDEN
          </span>
        )}

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        {onEditRoom && (
          <IconButton icon={EditIcon} label={`Edit ${room.name}`} size={30} onClick={() => onEditRoom(room.id)} />
        )}
        {hasMenu && (
          <div style={{ position: 'relative', flexShrink: 0 }}>
            <button
              onClick={() => setMenuOpen(v => !v)}
              aria-label="Room actions"
              style={{
                width: 30, height: 30, borderRadius: 9, border: '2px solid #2c313c',
                background: '#1b1e26', cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontFamily: 'inherit',
              }}
            >
              <DotsIcon />
            </button>
            {menuOpen && (
              <>
                <div onClick={() => setMenuOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
                <div style={{
                  position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 41,
                  minWidth: 150, padding: 4, background: '#1b1e26', border: '2px solid #2c313c',
                  borderRadius: 12, boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
                }}>
                  {hasControllable && menuItem('All on', '#34d27b', () => runRoom('on'), !connected)}
                  {hasControllable && menuItem('All off', '#ef7a6e', () => runRoom('off'), !connected)}
                  {onToggleHidden && menuItem(hidden ? 'Show on home' : 'Hide from home', '#9aa1ad', menuAction(() => onToggleHidden(room.id, !hidden)))}
                  {onDeleteRoom && menuItem('Delete room', '#ef4444', menuAction(() => onDeleteRoom(room)))}
                </div>
              </>
            )}
          </div>
        )}
        </div>
      </div>

      {!board && deviceTotal > 0 ? (
        // The room has devices; their controls are still loading (or failed to).
        <>
          {boardError ? (
            <p style={{ fontSize: isWide ? 13 : 12, color: '#6f7787', margin: '0 0 10px' }}>
              Couldn&apos;t load this room&apos;s controls.{' '}
              {onRetry && (
                <button onClick={onRetry} style={{ background: 'none', border: 'none', padding: 0, color: '#a78bfa', font: 'inherit', cursor: 'pointer' }}>
                  Try again
                </button>
              )}
            </p>
          ) : null}
          <div className={boardError ? undefined : 'nx-pulse'} style={{
            display: 'grid', gap: isWide ? 12 : 10, alignItems: 'start', pointerEvents: 'none',
            opacity: boardError ? 0.35 : 1,
            gridTemplateColumns: isWide
              ? 'repeat(auto-fit, minmax(320px, 1fr))'
              : 'repeat(2, minmax(0, 1fr))',
          }}>
            {(fallbackComponents ?? []).length > 0
              ? [...(fallbackComponents ?? [])].sort((a, b) => a.grid_y !== b.grid_y ? a.grid_y - b.grid_y : a.grid_x - b.grid_x).map(c => (
                <DeviceWidget key={c.id} component={c} state={undefined} connected={false} onCommand={() => {}} layout={layout} />
              ))
              : !boardError && <TileSkeletons count={2} wide={isWide} />}
          </div>
        </>
      ) : !board ? (
        <>
          <p style={{ fontSize: isWide ? 13 : 12, color: '#6f7787', margin: '0 0 10px' }}>
            No device attached.{' '}
            <a href="/devices" style={{ color: '#a78bfa', textDecoration: 'none' }}>Add one →</a>
          </p>
          {(fallbackComponents ?? []).length > 0 && (
             <div style={{
               display: 'grid', gap: isWide ? 12 : 10, opacity: 0.35, pointerEvents: 'none',
               alignItems: 'start',
               gridTemplateColumns: isWide
                 ? 'repeat(auto-fit, minmax(320px, 1fr))'
                 : 'repeat(2, minmax(0, 1fr))',
             }}>
              {[...(fallbackComponents ?? [])].sort((a, b) => a.grid_y !== b.grid_y ? a.grid_y - b.grid_y : a.grid_x - b.grid_x).map(c => (
                <DeviceWidget key={c.id} component={c} state={undefined} connected={false} onCommand={() => {}} layout={layout} />
              ))}
            </div>
          )}
        </>
      ) : board.components.length === 0 ? (
        <p style={{ fontSize: isWide ? 14 : 13, color: '#6f7787', margin: 0 }}>
          {isWide ? 'No components in this room yet.' : 'No components yet.'}
        </p>
      ) : (
         <div style={{
           display: 'grid', gap: isWide ? 12 : 10, alignItems: 'start',
           gridTemplateColumns: isWide
             ? 'repeat(auto-fit, minmax(320px, 1fr))'
             : 'repeat(2, minmax(0, 1fr))',
         }}>
          {sortedComponents.map(c => {
            const devId = (roomDevices?.length
              ? resolveComponentDevice(c, roomDevices)?.id
              : undefined) ?? board.device.id;
            const live = deviceConnected ? deviceConnected(devId) : connected;
            // Still connecting: show the last known state rather than greyed out
            // as if offline; controls pulse and aren't tappable yet. Read-only
            // tiles (gauges, sensors) aren't wrapped: they send no commands, and
            // a gauge's history stays openable. Controls always are wrapped, so
            // a reconnect doesn't remount them.
            const waiting = !live && Boolean(deviceConnecting?.(devId));
            const readOnly = READ_ONLY.includes(c.component_type);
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
              />
            );
            const widget = readOnly ? tile : (
              <div
                key={c.id}
                className={waiting ? 'nx-pulse' : undefined}
                style={waiting ? { pointerEvents: 'none' } : undefined}
                aria-busy={waiting || undefined}
                // inert (no taps, no keyboard) while waiting; React 18 has no prop for it.
                ref={el => { el?.toggleAttribute('inert', waiting); }}
              >
                {tile}
              </div>
            );
            return TIMEABLE.includes(c.component_type) ? (
              <TimerAnchor key={c.id} target={{ kind: 'component', id: c.id }} name={c.label} layout={layout}>
                {widget}
              </TimerAnchor>
            ) : widget;
          })}
        </div>
      )}

      {/* Integration devices assigned to this room */}
      {intDevices.length > 0 && (
        <div style={{ marginTop: board && board.components.length > 0 ? 10 : 0 }}>
          {(board && board.components.length > 0) && (
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', color: '#565e6c', textTransform: 'uppercase', marginBottom: 8 }}>
              Integrations
            </div>
          )}
           <div style={{
             display: 'grid', gap: isWide ? 12 : 10, alignItems: 'start',
             gridTemplateColumns: isWide
               ? 'repeat(auto-fit, minmax(220px, 1fr))'
               : 'repeat(2, minmax(0, 1fr))',
           }}>
            {intDevices.map(dev => {
              const stateKey = `${dev.integration_id}:${dev.external_id}`;
              const effectiveState = stateKey in intOptimistic ? intOptimistic[stateKey] : dev.state;
              const tile = (
                <IntegrationDeviceTile
                  key={stateKey}
                  dev={dev}
                  effectiveState={effectiveState}
                  onCommand={handleIntCommand(dev)}
                />
              );
              return TIMEABLE_INTEGRATION.includes(dev.device_type) ? (
                <TimerAnchor key={stateKey} target={{ kind: 'integration_device', id: dev.id }} name={dev.name} layout="narrow">
                  {tile}
                </TimerAnchor>
              ) : tile;
            })}
          </div>
        </div>
      )}
    </Reorder.Item>
  );
}
