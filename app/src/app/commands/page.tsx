'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { useIsWide } from '@/hooks/useIsWide';
import CommandModal from '@/components/CommandModal';
import { CommandGlyph } from '@/components/CommandIcons';
import {
  DeviceDashboard, ManagedDevice, getDeviceDashboard, listDevices, listTemplates,
  sortRoomDevices, Template, useGetUser,
} from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';
import {
  applyCommand, buildCatalog, Command, CommandInput, commandSummary,
  createCommand, deleteCommand, flattenCatalog, listCommands, updateCommand,
} from '@/lib/commands';

export default function CommandsPage() {
  const { user, isLoading } = useGetUser();
  const { messages, publish } = useMqtt(user?.id, user?.mqtt_secret, user?.mqtt_broker, user?.mqtt_port, user?.mqtt_tls, user?.mqtt_url);

  const [rooms, setRooms] = useState<Template[]>([]);
  const [dashboards, setDashboards] = useState<Record<string, DeviceDashboard>>({});
  const [managedDevices, setManagedDevices] = useState<ManagedDevice[]>([]);
  const [deviceSeedStates, setDeviceSeedStates] = useState<Record<string, Record<string, string>>>({});
  const [loading, setLoading] = useState(true);

  const [commands, setCommands] = useState<Command[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Command | null>(null);
  const [appliedId, setAppliedId] = useState<string | null>(null);
  const appliedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Responsive split (matches the rest of the app).
  const isWide = useIsWide(560);

  const loadCatalog = () => Promise.all([listTemplates(), listDevices()])
    .then(async ([tmpls, devices]) => {
      setRooms(tmpls);
      // Oldest-first so each room's board is its default device (matches dashboard).
      const sorted = sortRoomDevices(devices);
      setManagedDevices(sorted);
      const results = await Promise.allSettled(sorted.map(d => getDeviceDashboard(d.id)));
      const boardMap: Record<string, DeviceDashboard> = {};
      const seedMap: Record<string, Record<string, string>> = {};
      results.forEach(r => {
        if (r.status === 'fulfilled') {
          const board = r.value;
          seedMap[board.device.id] = board.states;
          const tid = board.device.template_id;
          if (tid && !boardMap[tid]) boardMap[tid] = board;
        }
      });
      setDashboards(boardMap);
      setDeviceSeedStates(seedMap);
    });

  const loadCommands = () =>
    listCommands().then(setCommands).catch(e => console.error('[commands] load failed', e));

  // Load rooms + device dashboards (so we know what's controllable, like the home page).
  useEffect(() => {
    if (!user) return;
    loadCatalog().finally(() => setLoading(false));
  }, [user]);

  // Load persisted commands from the backend once we know the user.
  useEffect(() => {
    if (!user) return;
    loadCommands();
  }, [user]);

  useEffect(() => {
    if (!user) return;
    const reload = () => {
      loadCatalog();
      loadCommands();
    };
    window.addEventListener('nexora:sync-complete', reload);
    return () => window.removeEventListener('nexora:sync-complete', reload);
  }, [user]);

  useEffect(() => () => { if (appliedTimer.current) clearTimeout(appliedTimer.current); }, []);

  const roomDevicesByTemplate = useMemo(() => {
    const map: Record<string, ManagedDevice[]> = {};
    for (const d of managedDevices) {
      if (!d.template_id) continue;
      (map[d.template_id] ??= []).push(d); // managedDevices is already oldest-first
    }
    return map;
  }, [managedDevices]);

  const catalog = useMemo(
    () => buildCatalog(rooms, dashboards, roomDevicesByTemplate),
    [rooms, dashboards, roomDevicesByTemplate]
  );
  const flatCatalog = useMemo(() => flattenCatalog(catalog), [catalog]);

  const getState = (deviceId: string, topicSuffix: string): string | undefined =>
    messages[`home/${user?.id}/devices/${deviceId}/${topicSuffix}`]
    ?? deviceSeedStates[deviceId]?.[topicSuffix];

  const sendCommand = (deviceId: string, cmdSuffix: string, value: string) => {
    if (!user) return;
    publish(`home/${user.id}/devices/${deviceId}/${cmdSuffix}`, value);
  };

  const handleRun = (cmd: Command) => {
    if (!user) return;
    applyCommand(cmd, flatCatalog, sendCommand, getState);
    setAppliedId(cmd.id);
    if (appliedTimer.current) clearTimeout(appliedTimer.current);
    appliedTimer.current = setTimeout(() => setAppliedId(null), 900);
  };

  const handleNew = () => { setEditing(null); setModalOpen(true); };
  const handleEdit = (cmd: Command) => { setEditing(cmd); setModalOpen(true); };

  const handleRemove = (id: string) => {
    const prev = commands;
    setCommands(prev.filter(c => c.id !== id)); // optimistic
    deleteCommand(id).catch(e => {
      console.error('[commands] delete failed', e);
      setCommands(prev); // roll back
    });
  };

  const handleSave = async (data: CommandInput) => {
    const editingCmd = editing;
    setModalOpen(false);
    setEditing(null);
    try {
      if (editingCmd) {
        await updateCommand(editingCmd.id, data);
        setCommands(prev => prev.map(c => (c.id === editingCmd.id ? { ...c, ...data } : c)));
      } else {
        const created = await createCommand(data);
        setCommands(prev => [...prev, created]);
      }
    } catch (e) {
      console.error('[commands] save failed', e);
    }
  };

  // ── Pieces ──────────────────────────────────────────────────────────────────
  const newCommandBtn = (
    <button onClick={handleNew} style={{
      background: '#a78bfa', color: '#16181f', border: 'none', borderRadius: 12,
      padding: '12px 18px', fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
      whiteSpace: 'nowrap',
    }}>+ New command</button>
  );

  const emptyState = (
    <div style={{
      border: '2px dashed #2c313c', borderRadius: 16,
      padding: isWide ? '52px 24px' : '40px 20px', textAlign: 'center',
    }}>
      <p style={{ color: '#c6cad4', margin: '0 0 8px', fontSize: 15, fontWeight: 800 }}>No commands yet</p>
      <p style={{ color: '#6f7787', fontSize: 13, margin: 0 }}>
        {isWide ? 'Create one to control multiple rooms at once.' : 'Tap New command to create one.'}
      </p>
    </div>
  );

  const secondaryBtn = (text: string, onClick: () => void, textColor: string): React.ReactNode => (
    <button onClick={onClick} style={{
      padding: '11px 16px', borderRadius: 11, border: '2px solid #2c313c',
      background: '#1b1e26', color: textColor, fontSize: 14, fontWeight: 700,
      cursor: 'pointer', fontFamily: 'inherit',
    }}>{text}</button>
  );

  const renderCard = (cmd: Command, layout: 'wide' | 'narrow') => {
    const applied = appliedId === cmd.id;

    if (layout === 'wide') {
      return (
        <div key={cmd.id} style={{
          background: '#15171d', border: '2px solid #2c313c', borderRadius: 16,
          padding: 18, display: 'flex', flexDirection: 'column',
          gap: 16,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 13, minWidth: 0 }}>
            <span style={{
              width: 48, height: 48, borderRadius: 14, background: cmd.color, flexShrink: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              <CommandGlyph icon={cmd.icon} size={23} color="#16181f" />
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
              <span style={{
                fontSize: 16, fontWeight: 800, color: '#fff',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}>{cmd.name}</span>
              <span style={{ fontSize: 13, fontWeight: 600, color: '#8a919d' }}>{commandSummary(cmd)}</span>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 9 }}>
            <button onClick={() => handleRun(cmd)} style={{
              flex: 1, padding: '11px 0', borderRadius: 11, border: 'none',
              fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
              background: applied ? 'rgba(52,210,123,0.16)' : '#a78bfa',
              color: applied ? '#34d27b' : '#16181f',
              transition: 'background 0.15s ease, color 0.15s ease',
            }}>{applied ? 'Applied ✓' : 'Run'}</button>
            {secondaryBtn('Edit', () => handleEdit(cmd), '#c6cad4')}
            {secondaryBtn('Remove', () => handleRemove(cmd.id), '#ef7a6e')}
          </div>
        </div>
      );
    }

    return (
      <div key={cmd.id} style={{
        background: '#15171d', border: '2px solid #2c313c', borderRadius: 14,
        padding: 14, display: 'flex', flexDirection: 'column', gap: 10,
        minWidth: 0, height: '100%',
      }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
          <span style={{
            width: 42, height: 42, borderRadius: 12, background: cmd.color, flexShrink: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <CommandGlyph icon={cmd.icon} size={21} color="#16181f" />
          </span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
            <span style={{
              fontSize: 15, fontWeight: 800, color: '#fff',
              lineHeight: 1.2, overflow: 'hidden',
              textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
            }}>
              {cmd.name}
            </span>
            <span style={{ fontSize: 11, fontWeight: 600, color: '#8a919d', lineHeight: 1.4 }}>
              {commandSummary(cmd)}
            </span>
          </div>
        </div>
        <button onClick={() => handleRun(cmd)} style={{
          width: '100%', padding: '10px 0', borderRadius: 11, border: 'none',
          fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
          background: applied ? 'rgba(52,210,123,0.16)' : '#a78bfa',
          color: applied ? '#34d27b' : '#16181f',
          transition: 'background 0.15s ease, color 0.15s ease',
        }}>{applied ? 'Applied ✓' : 'Run'}</button>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => handleEdit(cmd)} style={{
            flex: 1, padding: '10px 0', borderRadius: 10, border: '2px solid #2c313c',
            background: '#1b1e26', color: '#c6cad4', fontSize: 12, fontWeight: 700,
            cursor: 'pointer', fontFamily: 'inherit',
          }}>Edit</button>
          <button onClick={() => handleRemove(cmd.id)} style={{
            flex: 1, padding: '10px 0', borderRadius: 10, border: '2px solid #2c313c',
            background: '#1b1e26', color: '#ef7a6e', fontSize: 12, fontWeight: 700,
            cursor: 'pointer', fontFamily: 'inherit',
          }}>Remove</button>
        </div>
      </div>
    );
  };

  const cardGrid = (
    <div style={{
      display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 14,
    }}>
      {commands.map(cmd => renderCard(cmd, 'wide'))}
    </div>
  );

  const header = (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginBottom: 20 }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.16em', color: '#7b8290', marginBottom: 6 }}>CROSS-ROOM</div>
        <h2 style={{ fontSize: 24, fontWeight: 800, letterSpacing: '-0.01em', color: '#fff', margin: '0 0 8px' }}>Custom commands</h2>
        <p style={{ fontSize: 14, color: '#8a919d', lineHeight: 1.5, maxWidth: 520, margin: 0 }}>
          One tap sets devices across every room. Run, edit, or remove your commands here.
        </p>
      </div>
      {newCommandBtn}
    </div>
  );

  return (
    <div style={{ background: '#0e0f13', width: '100%' }}>
      {(isLoading || loading) ? (
        <>
          <NavBar />
          <div style={{ padding: 24, color: '#6f7787' }}>Loading…</div>
        </>
      ) : !user ? null : isWide ? (
        // ── Wide layout ───────────────────────────────────────────────────────
        <div style={{ minHeight: '100dvh' }}>
          <NavBar />
          <div style={{ padding: 24 }}>
            {header}
            {commands.length === 0 ? emptyState : cardGrid}
          </div>
        </div>
      ) : (
        // ── Narrow layout ─────────────────────────────────────────────────────
        <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{
            flex: 1,
            overflowY: 'auto',
            padding: 'calc(20px + env(safe-area-inset-top, 0px)) 14px calc(18px + env(safe-area-inset-bottom, 0px))',
          }}>
            <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.16em', color: '#7b8290', marginBottom: 5 }}>CROSS-ROOM</div>
            <h2 style={{ fontSize: 21, fontWeight: 800, letterSpacing: '-0.01em', color: '#fff', margin: '0 0 16px' }}>Custom commands</h2>
            {commands.length === 0 ? (
              <>
                {emptyState}
                <button onClick={handleNew} style={{
                  width: '100%', marginTop: 13, padding: '13px 0', borderRadius: 13,
                  background: 'transparent', border: '2px dashed #3a4150', color: '#a78bfa',
                  fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
                }}>+ New command</button>
              </>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {commands.map(cmd => renderCard(cmd, 'narrow'))}
                <button onClick={handleNew} style={{
                  padding: '12px 0', borderRadius: 12,
                  background: 'transparent', border: '2px dashed #3a4150', color: '#a78bfa',
                  fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
                }}>+ New command</button>
              </div>
            )}
          </div>
          <MobileTabBar />
        </div>
      )}

      <CommandModal
        open={modalOpen}
        editing={editing}
        catalog={catalog}
        layout={isWide ? 'wide' : 'narrow'}
        onSave={handleSave}
        onClose={() => { setModalOpen(false); setEditing(null); }}
      />
    </div>
  );
}
