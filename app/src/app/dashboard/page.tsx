'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Reorder } from 'framer-motion';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import DraggableRoom from '@/components/DraggableRoom';
import HomeCommands from '@/components/HomeCommands';
import { HealthNotice } from '@/components/DeviceHealth';
import { AddRoomButton, DeleteRoomSheet, HiddenRoomsToggle, HomeSkeleton, NewRoomSheet } from '@nexora/ui/components/HomeRooms';
import { useStillConnecting } from '@nexora/ui/lib/connecting';
import {
  DeviceDashboard, getDeviceDashboard, getTemplate, listAllIntegrationDevices,
  listDevices, listTemplates, reorderHome, setRoomHidden, sortRoomDevices,
  IntegrationDevice, ManagedDevice, Template, TemplateComponent, useGetUser,
} from '@/lib/api';
import { apiErrorMessage } from '@nexora/ui/lib/apiError';
import {
  ActionState, applyActions, applyCommand, buildCatalog, Command,
  flattenCatalog, listCommands, roomActions,
} from '@/lib/commands';
import { AC_CMD_SUFFIX, acStateEntries } from '@/lib/ac';
import { useMqtt } from '@/hooks/useMqtt';
import { activeOta, otaStateTopic } from '@/lib/otaState';
import { useIsWide } from '@/hooks/useIsWide';
import { useDeviceTransport } from '@/lib/transport';
import { FORCE_CONNECTED, PING_INTERVAL_MS, PONG_TIMEOUT_MS, STATUS_TICK_MS } from '@/lib/deviceConstants';

export default function DashboardPage() {
  const router = useRouter();
  const { user, isLoading } = useGetUser();
  const { connected, messages, timestamps, publish } = useMqtt(user?.id, user?.mqtt_secret, user?.mqtt_broker, user?.mqtt_port, user?.mqtt_tls, user?.mqtt_url);
  const { localDevices, stateUpdates, sendCommand } = useDeviceTransport(user?.id, user?.mqtt_secret, publish);
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), STATUS_TICK_MS);
    return () => clearInterval(id);
  }, []);

  const [rooms, setRooms] = useState<Template[]>([]);
  const [dashboards, setDashboards] = useState<Record<string, DeviceDashboard>>({});
  // Rooms whose devices exist but whose controls couldn't be fetched.
  const [boardErrors, setBoardErrors] = useState<Set<string>>(new Set());
  const [managedDevices, setManagedDevices] = useState<ManagedDevice[]>([]);
  // Silent devices read as "connecting" until they've had a chance to answer:
  // the first pings go out once the broker is up and the device list is known.
  const stillConnecting = useStillConnecting(connected && managedDevices.some(d => d.template_id));
  // Last-known server state per device id — seed for widgets before live data arrives.
  const [deviceSeedStates, setDeviceSeedStates] = useState<Record<string, Record<string, string>>>({});
  const [fallbackComponents, setFallbackComponents] = useState<Record<string, TemplateComponent[]>>({});
  const [intDevices, setIntDevices] = useState<IntegrationDevice[]>([]);
  const [optimisticStates, setOptimisticStates] = useState<Record<string, string>>({});
  const [commandedStates, setCommandedStates] = useState<Record<string, string>>({});
  const [lanMessages, setLanMessages] = useState<Record<string, string>>({});
  const [commands, setCommands] = useState<Command[]>([]);
  const [commandsPos, setCommandsPos] = useState(0);
  const [appliedCmdId, setAppliedCmdId] = useState<string | null>(null);
  const appliedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  // Room management lives on the home page (there's no separate Rooms page).
  const [newRoomOpen, setNewRoomOpen] = useState(false);
  const [deletingRoom, setDeletingRoom] = useState<Template | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const hiddenIds = useMemo(() => new Set(user?.hidden_room_ids ?? []), [user?.hidden_room_ids]);
  const hiddenCount = rooms.filter(r => hiddenIds.has(r.id)).length;

  const loadDashboardData = () => Promise.all([listTemplates(), listDevices(), listAllIntegrationDevices().catch(() => [] as IntegrationDevice[])])
    .then(async ([tmpls, devices, intDevs]) => {
      setIntDevices(intDevs);
      setRooms(tmpls);
      // Oldest-first so each room's board is its default device — matching the
      // firmware default-target rule used by the room editor and backend.
      const sorted = sortRoomDevices(devices);
      setManagedDevices(sorted);
      const results = await Promise.allSettled(
        sorted.map(d => getDeviceDashboard(d.id))
      );
      const boardMap: Record<string, DeviceDashboard> = {};
      const seedMap: Record<string, Record<string, string>> = {};
      const failed = new Set<string>();
      results.forEach((r, i) => {
        if (r.status === 'rejected') {
          if (sorted[i].template_id) failed.add(sorted[i].template_id!);
        } else {
          const board = r.value;
          seedMap[board.device.id] = board.states;
          const tid = board.device.template_id;
          if (tid && !boardMap[tid]) {
            boardMap[tid] = board;
          }
        }
      });
      // A refetch that failed keeps the room's controls from the last good load
      // instead of flipping the room to "no device".
      setDashboards(prev => {
        const next = { ...boardMap };
        failed.forEach(tid => { if (!next[tid] && prev[tid]) next[tid] = prev[tid]; });
        return next;
      });
      // Any room with devices that still has no controls failed to load, whether
      // a request was rejected or the answer didn't match the room (moved device).
      setBoardErrors(new Set(sorted.flatMap(d => (d.template_id && !boardMap[d.template_id] ? [d.template_id] : []))));
      setDeviceSeedStates(prev => ({ ...prev, ...seedMap }));
      // For rooms with no device, fetch components so we can render them grayed out.
      const unassigned = tmpls.filter(t => !boardMap[t.id]);
      const tmplResults = await Promise.allSettled(unassigned.map(t => getTemplate(t.id)));
      const compMap: Record<string, TemplateComponent[]> = {};
      tmplResults.forEach(r => {
        if (r.status === 'fulfilled') compMap[r.value.template.id] = r.value.components;
      });
      setFallbackComponents(compMap);
    });

  const loadCommands = () =>
    listCommands().then(setCommands).catch(e => console.error('[commands] load failed', e));

  // Merge LAN state updates into local message cache and clear commanded state for
  // keys the device just confirmed — LAN is authoritative.
  useEffect(() => {
    if (!stateUpdates || !user) return;
    const { deviceId, entries } = stateUpdates;
    const topicPrefix = `home/${user.id}/devices/${deviceId}`;
    setLanMessages(prev => ({
      ...prev,
      ...Object.fromEntries(
        Object.entries(entries).map(([k, v]) => [`${topicPrefix}/${k}`, v])
      ),
    }));
    setCommandedStates(prev => {
      const next = { ...prev };
      for (const k of Object.keys(entries)) delete next[`${deviceId}/${k}`];
      return next;
    });
  }, [stateUpdates, user?.id]);

  // containerRef is on a permanent outer wrapper so ResizeObserver always
  // observes the same element, regardless of which layout branch renders.
  const isWide = useIsWide(560);

  useEffect(() => {
    if (!user) return;
    loadDashboardData()
      .then(() => setLoadError(''))
      .catch(e => setLoadError(apiErrorMessage(e, 'Could not load your home')))
      .finally(() => setLoading(false));
  }, [user]);

  useEffect(() => {
    if (!user) return;
    setCommandsPos(user.home_commands_position ?? 0);
    loadCommands();
  }, [user]);

  useEffect(() => {
    if (!user) return;
    const reload = () => {
      loadDashboardData();
      loadCommands();
    };
    window.addEventListener('nexora:sync-complete', reload);
    return () => window.removeEventListener('nexora:sync-complete', reload);
  }, [user]);

  useEffect(() => () => { if (appliedTimer.current) clearTimeout(appliedTimer.current); }, []);

  const getState = (deviceId: string, topicSuffix: string) =>
    // Priority: fresh LAN > what we just commanded > MQTT (may be stale retained) > seed
    lanMessages[`home/${user?.id}/devices/${deviceId}/${topicSuffix}`]
    ?? commandedStates[`${deviceId}/${topicSuffix}`]
    ?? messages[`home/${user?.id}/devices/${deviceId}/${topicSuffix}`]
    ?? optimisticStates[`${deviceId}/${topicSuffix}`]
    ?? deviceSeedStates[deviceId]?.[topicSuffix];

  const isDeviceUpdating = (deviceId: string) =>
    Boolean(user) && activeOta(messages[otaStateTopic(user!.id, deviceId)])?.phase === 'deploying';

  const getDeviceStatus = (deviceId: string): 'online' | 'offline' => {
    if (FORCE_CONNECTED) return 'online';
    if (localDevices.has(deviceId)) return 'online';
    const pongTs = timestamps[`home/${user?.id}/devices/${deviceId}/pong`];
    if (!pongTs) return 'offline';
    return (Date.now() - pongTs < PONG_TIMEOUT_MS) ? 'online' : 'offline';
  };

  const isDeviceConnecting = (deviceId: string) =>
    stillConnecting && getDeviceStatus(deviceId) !== 'online';

  // Ping every device assigned to a room (not just each room's board device).
  const deviceIds = useMemo(
    () => managedDevices.filter(d => d.template_id).map(d => d.id),
    [managedDevices]
  );

  const roomDevicesByTemplate = useMemo(() => {
    const map: Record<string, ManagedDevice[]> = {};
    for (const d of managedDevices) {
      if (!d.template_id) continue;
      (map[d.template_id] ??= []).push(d); // managedDevices is already oldest-first
    }
    return map;
  }, [managedDevices]);
  useEffect(() => {
    if (!user || !connected || deviceIds.length === 0) return;
    deviceIds.forEach(id => publish(`home/${user.id}/devices/${id}/ping`, '1'));
  }, [connected, deviceIds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!user || deviceIds.length === 0) return;
    const interval = setInterval(() => {
      if (connected) deviceIds.forEach(id => publish(`home/${user.id}/devices/${id}/ping`, '1'));
    }, PING_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [deviceIds.join(','), connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleCommand = (deviceId: string, cmdSuffix: string, value: string) => {
    if (!user) return;
    sendCommand(deviceId, cmdSuffix, value);
    // AC sends its whole state as one JSON ac_cmd — expand it into the individual
    // state topics so the UI reflects every field immediately.
    if (cmdSuffix.endsWith(`/${AC_CMD_SUFFIX}`)) {
      const topicPrefix = cmdSuffix.slice(0, -(AC_CMD_SUFFIX.length + 1));
      const entries = acStateEntries(`${deviceId}/${topicPrefix}`, value);
      setOptimisticStates(prev => ({ ...prev, ...entries }));
      setCommandedStates(prev => ({ ...prev, ...entries }));
      return;
    }
    const stateSuffix = cmdSuffix.endsWith('_cmd') ? cmdSuffix.slice(0, -4) : 'state';
    setOptimisticStates(prev => ({ ...prev, [`${deviceId}/${stateSuffix}`]: value }));
    setCommandedStates(prev => ({ ...prev, [`${deviceId}/${stateSuffix}`]: value }));
  };

  // Hidden rooms stay out of the way unless "Show hidden rooms" is on.
  const roomBoards = useMemo(() =>
    rooms
      .filter(r => showHidden || !hiddenIds.has(r.id))
      .map(r => ({ room: r, board: dashboards[r.id] ?? null })),
    [rooms, dashboards, showHidden, hiddenIds]
  );

  const toggleHidden = (roomId: string, hidden: boolean) => {
    setRoomHidden(roomId, hidden).catch(e => console.error('[home] hide room failed', e));
  };

  const intDevicesByRoom = useMemo(() => {
    const byRoom: Record<string, IntegrationDevice[]> = {};
    for (const dev of intDevices) {
      if (dev.room_id) {
        if (!byRoom[dev.room_id]) byRoom[dev.room_id] = [];
        byRoom[dev.room_id].push(dev);
      }
    }
    return byRoom;
  }, [intDevices]);

  // ── Custom commands pinned to home ──────────────────────────────────────────
  const catalog = useMemo(
    () => flattenCatalog(buildCatalog(rooms, dashboards, roomDevicesByTemplate)),
    [rooms, dashboards, roomDevicesByTemplate]
  );
  const homeCommands = useMemo(() => commands.filter(c => c.show_on_home), [commands]);

  const runCommand = (cmd: Command) => {
    if (!user) return;
    // Route through handleCommand so each action publishes AND updates the
    // optimistic state — the same as tapping the widgets, so the UI reflects
    // the change immediately (and emulates the device echo locally).
    applyCommand(cmd, catalog, handleCommand, getState);
    setAppliedCmdId(cmd.id);
    if (appliedTimer.current) clearTimeout(appliedTimer.current);
    appliedTimer.current = setTimeout(() => setAppliedCmdId(null), 900);
  };

  // Per-room "All on" / "All off" — applies to every controllable device in the room.
  const runRoomAction = (roomId: string, target: ActionState) => {
    if (!user) return;
    applyActions(roomActions(catalog, roomId, target), catalog, handleCommand, getState);
  };

  // ── Home layout: rooms + the (optional) commands block, all draggable ───────
  // The commands block is interleaved among the rooms at `commandsPos`.
  type HomeItem =
    | { key: 'commands'; kind: 'commands' }
    | { key: string; kind: 'room'; room: Template; board: DeviceDashboard | null };

  const homeItems: HomeItem[] = useMemo(() => {
    const roomItems: HomeItem[] = roomBoards.map(({ room, board }) => ({ key: room.id, kind: 'room', room, board }));
    if (homeCommands.length === 0) return roomItems;
    const idx = Math.min(Math.max(commandsPos, 0), roomItems.length);
    const items = [...roomItems];
    items.splice(idx, 0, { key: 'commands', kind: 'commands' });
    return items;
  }, [roomBoards, homeCommands.length, commandsPos]);

  const handleReorder = (newKeys: string[]) => {
    const commandsIdx = newKeys.indexOf('commands');
    const roomIds = newKeys.filter(k => k !== 'commands');
    const byId = new Map(rooms.map(r => [r.id, r] as const));
    const reordered = roomIds.map(id => byId.get(id)).filter((r): r is Template => Boolean(r));
    const rest = rooms.filter(r => !roomIds.includes(r.id));
    setRooms([...reordered, ...rest]);
    if (commandsIdx >= 0) setCommandsPos(commandsIdx);
    // Persist the full home order; append any rooms not currently displayed.
    const persistKeys = [...newKeys, ...rest.map(r => r.id)];
    reorderHome(persistKeys).catch(e => console.error('[home] reorder failed', e));
  };

  const homeLayout = (layout: 'wide' | 'narrow') => (
    <Reorder.Group
      axis="y"
      as="div"
      values={homeItems.map(it => it.key)}
      onReorder={handleReorder}
      style={{ listStyle: 'none', margin: 0, padding: 0 }}
    >
      {homeItems.map(it => it.kind === 'commands' ? (
        <HomeCommands key="commands" commands={homeCommands} layout={layout} appliedId={appliedCmdId} onRun={runCommand} />
      ) : (() => {
        const roomDevs = roomDevicesByTemplate[it.room.id] ?? [];
        const isDevConnected = (devId: string) =>
          FORCE_CONNECTED || localDevices.has(devId) || (connected && getDeviceStatus(devId) === 'online');
        // Room dot: green when at least one of the room's devices is reachable.
        const devOnline = roomDevs.some(d => FORCE_CONNECTED || getDeviceStatus(d.id) === 'online');
        return (
          <DraggableRoom
            key={it.room.id}
            room={it.room}
            board={it.board}
            fallbackComponents={fallbackComponents[it.room.id]}
            intDevices={intDevicesByRoom[it.room.id]}
            roomDevices={roomDevs}
            deviceConnected={isDevConnected}
            deviceUpdating={isDeviceUpdating}
            deviceConnecting={isDeviceConnecting}
            boardError={!it.board && boardErrors.has(it.room.id)}
            onRetry={() => { loadDashboardData().catch(() => {}); }}
            layout={layout}
            online={devOnline}
            connected={roomDevs.some(d => isDevConnected(d.id))}
            getState={getState}
            onCommand={handleCommand}
            onRoomAction={runRoomAction}
            onEditRoom={(roomId) => router.push(`/rooms/view?id=${roomId}`)}
            hidden={hiddenIds.has(it.room.id)}
            onToggleHidden={toggleHidden}
            onDeleteRoom={setDeletingRoom}
          />
        );
      })())}
    </Reorder.Group>
  );

  const emptyState = loadError ? (
    <div style={{ padding: '18px 20px', border: '2px solid #3a1e1e', borderRadius: 12, background: '#1b1217' }}>
      <p style={{ color: '#ef7a6e', margin: '0 0 12px', fontSize: 14 }}>{loadError}</p>
      <button
        onClick={() => {
          setLoading(true);
          loadDashboardData()
            .then(() => setLoadError(''))
            .catch(e => setLoadError(apiErrorMessage(e, 'Could not load your home')))
            .finally(() => setLoading(false));
        }}
        style={{ background: '#a78bfa', color: '#0e0f13', border: 'none', borderRadius: 10, padding: '8px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
      >Retry</button>
    </div>
  ) : (
    <div style={{
      padding: '56px 24px', border: '2px dashed #2c313c',
      borderRadius: 12, textAlign: 'center',
    }}>
      <p style={{ color: '#9aa1ad', margin: '0 0 6px', fontSize: 15, fontWeight: 700 }}>Welcome to Nexora</p>
      <p style={{ color: '#6f7787', fontSize: 13.5, margin: '0 auto 16px', maxWidth: 380 }}>
        Create a room to start adding controls, or connect a brand you already use.
      </p>
      <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
        <button onClick={() => setNewRoomOpen(true)} style={{ background: '#a78bfa', color: '#0e0f13', border: 'none', borderRadius: 10, padding: '9px 18px', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
          Create a room
        </button>
        <NextLink href="/integrations" style={{ border: '2px solid #2c313c', color: '#c6cad4', borderRadius: 10, padding: '7px 16px', fontSize: 14, fontWeight: 700, textDecoration: 'none' }}>
          Connect an integration
        </NextLink>
      </div>
    </div>
  );

  // Single permanent outer wrapper — ResizeObserver always observes this element.
  return (
    <div style={{ background: '#0e0f13', width: '100%' }}>
      {(isLoading || loading) ? (
        isWide ? (
          <>
            <NavBar />
            <div style={{ padding: 24 }}><HomeSkeleton wide /></div>
          </>
        ) : (
          <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ flex: 1, overflow: 'hidden', padding: 'calc(20px + env(safe-area-inset-top, 0px)) 16px' }}>
              <HomeSkeleton wide={false} />
            </div>
            <MobileTabBar />
          </div>
        )
      ) : !user ? null : isWide ? (
        // ── Wide layout (≥560px) ──────────────────────────────────────────────
        <div style={{ minHeight: '100dvh' }}>
          <NavBar />
          <div style={{ padding: 24 }}>
            <HealthNotice />
            {homeLayout('wide')}
            {rooms.length === 0 && emptyState}
            <HiddenRoomsToggle count={hiddenCount} showing={showHidden} onToggle={() => setShowHidden(v => !v)} />
          </div>
        </div>
      ) : (
        // ── Narrow layout (<560px) ───────────────────────────────────────────
        <div style={{
          height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
        }}>
          <div style={{
            flex: 1,
            overflowY: 'auto',
            padding: 'calc(20px + env(safe-area-inset-top, 0px)) 16px calc(18px + env(safe-area-inset-bottom, 0px))',
          }}>
            <HealthNotice />
            {homeLayout('narrow')}
            {rooms.length === 0 && <div style={{ paddingTop: homeCommands.length ? 0 : 16 }}>{emptyState}</div>}
            <HiddenRoomsToggle count={hiddenCount} showing={showHidden} onToggle={() => setShowHidden(v => !v)} />
            {/* Room for the "+" so it never covers the last room's controls. */}
            {hiddenCount === 0 && <div style={{ height: 72 }} />}
          </div>
          <MobileTabBar />
        </div>
      )}
      {user && !isLoading && !loading && <AddRoomButton wide={isWide} onClick={() => setNewRoomOpen(true)} />}
      <NewRoomSheet
        open={newRoomOpen}
        onClose={() => setNewRoomOpen(false)}
        onCreated={room => { setNewRoomOpen(false); router.push(`/rooms/view?id=${room.id}`); }}
      />
      <DeleteRoomSheet
        room={deletingRoom}
        onClose={() => setDeletingRoom(null)}
        onDeleted={() => {
          const id = deletingRoom?.id;
          setDeletingRoom(null);
          setRooms(prev => prev.filter(r => r.id !== id));
          loadDashboardData().catch(() => {});
        }}
      />
    </div>
  );
}
