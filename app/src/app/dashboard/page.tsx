'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import DraggableRoom from '@/components/DraggableRoom';
import { DeleteRoomSheet, NewRoomSheet } from '@nexora/ui/components/HomeRooms';
import HomeScreen, { RoomRenderOptions } from '@nexora/ui/components/HomeScreen';
import { Button } from '@nexora/ui/components/AutomationUI';
import { FONT, T } from '@nexora/ui/tokens';
import { useStillConnecting } from '@nexora/ui/lib/connecting';
import {
  DeviceDashboard, getDeviceDashboard, getTemplate, listAllIntegrationDevices,
  listDevices, listTemplates, reorderHome, setRoomHidden, sortRoomDevices, updateTemplate,
  IntegrationDevice, ManagedDevice, Template, TemplateComponent, useGetUser,
} from '@/lib/api';
import { apiErrorMessage } from '@nexora/ui/lib/apiError';
import {
  ActionState, applyActions, applyCommand, buildCatalog, Command, CommandInput, createCommand,
  flattenCatalog, isDeviceOn, isLight, listCommands, roomActions,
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
  const isWide = useIsWide();

  useEffect(() => {
    if (!user) return;
    loadDashboardData()
      .then(() => setLoadError(''))
      .catch(e => setLoadError(apiErrorMessage(e, 'Could not load your home')))
      .finally(() => setLoading(false));
  }, [user]);

  useEffect(() => {
    if (!user) return;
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
  const catalogRooms = useMemo(
    () => buildCatalog(rooms, dashboards, roomDevicesByTemplate),
    [rooms, dashboards, roomDevicesByTemplate]
  );
  const catalog = useMemo(() => flattenCatalog(catalogRooms), [catalogRooms]);
  const homeCommands = useMemo(() => commands.filter(c => c.show_on_home), [commands]);

  const runCommand = (cmd: Command) => {
    if (!user) return;
    // Route through handleCommand so each action publishes AND updates the
    // optimistic state — the same as tapping the widgets, so the UI reflects
    // the change immediately (and emulates the device echo locally).
    applyCommand(cmd, catalog, handleCommand, getState);
    setAppliedCmdId(cmd.id);
    if (appliedTimer.current) clearTimeout(appliedTimer.current);
    appliedTimer.current = setTimeout(() => setAppliedCmdId(null), 1000);
  };

  // Per-room "All on" / "All off" — applies to every controllable device in the room.
  const runRoomAction = (roomId: string, target: ActionState) => {
    if (!user) return;
    applyActions(roomActions(catalog, roomId, target), catalog, handleCommand, getState);
  };

  const renameRoom = (roomId: string, name: string) => {
    const prev = rooms;
    setRooms(rs => rs.map(r => (r.id === roomId ? { ...r, name } : r)));
    updateTemplate(roomId, name).catch(e => {
      console.error('[home] rename failed', e);
      setRooms(prev);
    });
  };

  const createHomeCommand = (data: CommandInput) => {
    createCommand(data)
      .then(created => setCommands(prev => [...prev, created]))
      .catch(e => console.error('[commands] save failed', e));
  };

  // The Commands row sits above the rooms; the saved order keeps it first.
  const handleReorder = (roomIds: string[]) => {
    const byId = new Map(rooms.map(r => [r.id, r] as const));
    const reordered = roomIds.map(id => byId.get(id)).filter((r): r is Template => Boolean(r));
    const rest = rooms.filter(r => !roomIds.includes(r.id));
    setRooms([...reordered, ...rest]);
    reorderHome(['commands', ...roomIds, ...rest.map(r => r.id)]).catch(e => console.error('[home] reorder failed', e));
  };

  const lightsOn = Object.values(catalog).filter(d => isLight(d) && isDeviceOn(d, getState)).length;

  const renderRoom = (room: Template, { reorderable }: RoomRenderOptions) => {
    const board = dashboards[room.id] ?? null;
    const roomDevs = roomDevicesByTemplate[room.id] ?? [];
    const isDevConnected = (devId: string) =>
      FORCE_CONNECTED || localDevices.has(devId) || (connected && getDeviceStatus(devId) === 'online');
    // Room status: online when at least one of the room's devices is reachable.
    const devOnline = roomDevs.some(d => FORCE_CONNECTED || getDeviceStatus(d.id) === 'online');
    return (
      <DraggableRoom
        key={room.id}
        room={room}
        board={board}
        fallbackComponents={fallbackComponents[room.id]}
        intDevices={intDevicesByRoom[room.id]}
        roomDevices={roomDevs}
        deviceConnected={isDevConnected}
        deviceUpdating={isDeviceUpdating}
        deviceConnecting={isDeviceConnecting}
        boardError={!board && boardErrors.has(room.id)}
        onRetry={() => { loadDashboardData().catch(() => {}); }}
        layout={isWide ? 'wide' : 'narrow'}
        online={devOnline}
        connected={roomDevs.some(d => isDevConnected(d.id))}
        getState={getState}
        onCommand={handleCommand}
        onRoomAction={runRoomAction}
        onEditRoom={(roomId) => router.push(`/rooms/view?id=${roomId}`)}
        onRename={renameRoom}
        hidden={hiddenIds.has(room.id)}
        onToggleHidden={toggleHidden}
        onDeleteRoom={setDeletingRoom}
        reorderable={reorderable}
      />
    );
  };

  const emptyState = loadError ? (
    <div style={{ padding: '18px 20px', border: `1px solid ${T.border}`, borderRadius: 16, background: T.surface }}>
      <p style={{ fontFamily: FONT.mono, color: T.danger, margin: '0 0 12px', fontSize: 13 }}>{loadError}</p>
      <Button
        kind="primary"
        small
        onClick={() => {
          setLoading(true);
          loadDashboardData()
            .then(() => setLoadError(''))
            .catch(e => setLoadError(apiErrorMessage(e, 'Could not load your home')))
            .finally(() => setLoading(false));
        }}
      >Retry</Button>
    </div>
  ) : (
    <div style={{ padding: '56px 24px', border: `1px dashed ${T.borderStrong}`, borderRadius: 16, textAlign: 'center' }}>
      <p style={{ fontFamily: FONT.display, color: T.text, margin: '0 0 6px', fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em' }}>Welcome to Nexora</p>
      <p style={{ color: T.muted, fontSize: 15, margin: '0 auto 18px', maxWidth: 380 }}>
        Create a room to start adding controls, or connect a brand you already use.
      </p>
      <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
        <Button kind="primary" onClick={() => setNewRoomOpen(true)}>Create a room</Button>
        <NextLink href="/integrations" style={{ border: `1px solid ${T.border}`, background: T.surface2, color: T.text, borderRadius: 10, padding: '11px 16px', fontSize: 14, fontWeight: 600, textDecoration: 'none' }}>
          Connect an integration
        </NextLink>
      </div>
    </div>
  );

  return (
    <HomeScreen
      user={user}
      isWide={isWide}
      loading={isLoading || loading}
      rooms={roomBoards.map(rb => rb.room)}
      renderRoom={renderRoom}
      emptyState={emptyState}
      commands={homeCommands}
      appliedCommandId={appliedCmdId}
      onRunCommand={runCommand}
      catalog={catalogRooms}
      onCreateCommand={createHomeCommand}
      hiddenRoomNames={rooms.filter(r => hiddenIds.has(r.id)).map(r => r.name)}
      showHidden={showHidden}
      onToggleShowHidden={() => setShowHidden(v => !v)}
      lightsOn={lightsOn}
      onReorder={handleReorder}
      onAddRoom={() => setNewRoomOpen(true)}
    >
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
    </HomeScreen>
  );
}
