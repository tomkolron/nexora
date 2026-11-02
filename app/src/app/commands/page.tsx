'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { useIsWide } from '@/hooks/useIsWide';
import MobileHeader from '@/components/MobileHeader';
import { AddFab, EditIcon, IconButton, TrashIcon } from '@nexora/ui/components/IconButton';
import { PageHeader } from '@nexora/ui/components/PageHeader';
import { confirmAction } from '@nexora/ui/components/ConfirmDialog';
import { alpha, FONT, T } from '@nexora/ui/tokens';
import CommandModal from '@/components/CommandModal';
import { CommandGlyph } from '@/components/CommandIcons';
import {
  DeviceDashboard, ManagedDevice, getDeviceDashboard, listDevices, listTemplates,
  sortRoomDevices, Template, useGetUser,
} from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';
import {
  applyCommand, buildCatalog, Command, CommandInput, commandDetail,
  createCommand, deleteCommand, flattenCatalog, listCommands, updateCommand,
} from '@/lib/commands';
import { canAuthor, homeIdOf } from '@nexora/ui/lib/home';

export default function CommandsPage() {
  const { user, isLoading } = useGetUser();
  const { messages, publish } = useMqtt(user?.id, user?.mqtt_secret, user?.mqtt_broker, user?.mqtt_port, user?.mqtt_tls, user?.mqtt_url, homeIdOf(user));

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
  const isWide = useIsWide();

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
    messages[`home/${homeIdOf(user)}/devices/${deviceId}/${topicSuffix}`]
    ?? deviceSeedStates[deviceId]?.[topicSuffix];

  const sendCommand = (deviceId: string, cmdSuffix: string, value: string) => {
    if (!user) return;
    publish(`home/${homeIdOf(user)}/devices/${deviceId}/${cmdSuffix}`, value);
  };

  const handleRun = (cmd: Command) => {
    if (!user) return;
    applyCommand(cmd, flatCatalog, sendCommand, getState);
    setAppliedId(cmd.id);
    if (appliedTimer.current) clearTimeout(appliedTimer.current);
    appliedTimer.current = setTimeout(() => setAppliedId(null), 1000);
  };

  // Guests of a shared home run commands but can't change them (lib/home).
  const author = canAuthor(user);
  const handleNew = () => { setEditing(null); setModalOpen(true); };
  const handleEdit = (cmd: Command) => { setEditing(cmd); setModalOpen(true); };

  const handleRemove = async (id: string) => {
    const name = commands.find(c => c.id === id)?.name;
    if (!(await confirmAction({ title: name ? `Delete ${name}?` : 'Delete this command?' }))) return;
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
  const emptyState = (
    <div style={{ border: `1px dashed ${T.borderStrong}`, borderRadius: 16, padding: isWide ? '52px 24px' : '40px 20px', textAlign: 'center' }}>
      <p style={{ fontFamily: FONT.display, color: T.text, margin: '0 0 6px', fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em' }}>No commands yet</p>
      <p style={{ color: T.muted, fontSize: 15, margin: 0 }}>
        {author
          ? 'Tap + to make one that sets devices in several rooms at once.'
          : 'The home’s owner or a member can make some.'}
      </p>
    </div>
  );

  const renderCard = (cmd: Command) => {
    const done = appliedId === cmd.id;
    return (
      <div key={cmd.id} style={{
        background: T.surface, border: `1px solid ${T.border}`, borderRadius: 16, padding: 20,
        display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <span style={{
            width: 48, height: 48, borderRadius: 14, background: T.border, flexShrink: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <CommandGlyph icon={cmd.icon} size={22} color={T.text} />
          </span>
          <span style={{ flex: 1 }} />
          {author && <IconButton icon={EditIcon} label={`Edit ${cmd.name}`} onClick={() => handleEdit(cmd)} />}
          {author && <IconButton icon={TrashIcon} label={`Delete ${cmd.name}`} tone="danger" onClick={() => handleRemove(cmd.id)} />}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <span style={{
            fontFamily: FONT.display, fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', color: T.text,
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          }}>{cmd.name}</span>
          <span style={{ fontSize: 14, color: T.muted }}>{commandDetail(cmd, flatCatalog)}</span>
        </div>
        <button type="button" onClick={() => handleRun(cmd)} style={{
          width: '100%', padding: 11, borderRadius: 10, border: 'none', fontSize: 14, fontWeight: 600,
          cursor: 'pointer', fontFamily: 'inherit', transition: 'background 0.15s ease, color 0.15s ease',
          background: done ? alpha(T.accent, 0.16) : T.border, color: done ? T.accent : T.text,
        }}>{done ? 'Done' : 'Run'}</button>
      </div>
    );
  };

  const inner: React.CSSProperties = {
    maxWidth: 1160, margin: '0 auto', boxSizing: 'border-box',
    padding: isWide ? '40px 40px 112px' : '8px 16px 88px',
    display: 'flex', flexDirection: 'column', gap: isWide ? 36 : 28,
  };

  const body = (
    <>
      <PageHeader title="Commands" description="One tap sets devices across every room." wide={isWide} />
      {(isLoading || loading) ? (
        <div className="nx-pulse" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12 }}>
          {[0, 1, 2].map(i => <div key={i} style={{ height: 210, borderRadius: 16, background: T.surface, border: `1px solid ${T.border}` }} />)}
        </div>
      ) : commands.length === 0 ? emptyState : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12 }}>
          {commands.map(renderCard)}
        </div>
      )}
    </>
  );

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
          <main style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}><div style={inner}>{body}</div></main>
          <MobileTabBar />
        </div>
      )}

      {user && author && !isLoading && !loading && <AddFab label="New command" onClick={handleNew} wide={isWide} />}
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
