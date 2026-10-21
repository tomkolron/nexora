'use client';

// Device page (/devices/view?id=…): status, room, what the firmware contains,
// rename / move, and — on the Code tab — the device's firmware source with
// Build & Update. Shared by the web app and the Tauri app; each passes in its
// own MQTT connection because the two connect differently.

import { useEffect, useState, type CSSProperties } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { useIsWide } from '@/hooks/useIsWide';
import {
  ManagedDevice, Template, TemplateComponent, User,
  getTemplate, listDevices, listTemplates, resolveComponentDevice, sortRoomDevices, updateDevice,
} from '@/lib/api';
import { FORCE_CONNECTED, PING_INTERVAL_MS, PONG_TIMEOUT_MS, STATUS_TICK_MS } from '@/lib/deviceConstants';
import { DEVICE_STATUS_COLOR, DEVICE_STATUS_LABEL, activeOta, deviceStatus, otaStateTopic } from '@/lib/otaState';
import { useStillConnecting } from '../lib/connecting';
import { apiErrorMessage } from '../lib/apiError';
import DeviceFirmwarePanel from './DeviceFirmwarePanel';
import { CodeIcon, EditIcon, IconButton } from './IconButton';

export interface DeviceMqtt {
  messages: Record<string, string>;
  timestamps: Record<string, number>;
  connected: boolean;
  publish: (topic: string, message: string) => void;
}

export interface DeviceDetailProps {
  user: User | undefined;
  mqtt: DeviceMqtt;
  /** True when the device is reachable over the LAN (Tauri app only). */
  isLocal?: (deviceId: string) => boolean;
}

const card: CSSProperties = {
  background: '#15171d', border: '2px solid #2c313c', borderRadius: 14, padding: '16px 18px',
};
const sectionLabel: CSSProperties = {
  fontSize: 11, fontWeight: 800, letterSpacing: '0.06em', color: '#6f7787', margin: '0 0 10px',
};
const primaryBtn: CSSProperties = {
  background: '#a78bfa', color: '#16181f', border: 'none', borderRadius: 11, padding: '10px 16px',
  fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
};
const ghostBtn: CSSProperties = {
  background: 'transparent', border: '2px solid #2c313c', borderRadius: 10, padding: '7px 13px',
  color: '#c6cad4', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
};
const field: CSSProperties = {
  width: '100%', boxSizing: 'border-box', background: '#1b1e26', border: '2px solid #2c313c',
  borderRadius: 10, padding: '10px 12px', color: '#f4f5f8', fontSize: 14, fontFamily: 'inherit', outline: 'none',
};

type Tab = 'overview' | 'code';

export default function DeviceDetail({ user, mqtt, isLocal }: DeviceDetailProps) {
  const { messages, timestamps, connected, publish } = mqtt;
  const stillConnecting = useStillConnecting(connected);
  const searchParams = useSearchParams();
  const router = useRouter();
  const id = searchParams.get('id') ?? '';
  const tab: Tab = searchParams.get('tab') === 'code' ? 'code' : 'overview';
  const setTab = (t: Tab) =>
    router.replace(`/devices/view?id=${id}${t === 'code' ? '&tab=code' : ''}`, { scroll: false });
  const isWide = useIsWide();

  const [device, setDevice] = useState<ManagedDevice | null>(null);
  const [rooms, setRooms] = useState<Template[]>([]);
  const [components, setComponents] = useState<TemplateComponent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = async () => {
    setLoadError('');
    try {
      const [devs, tmpl] = await Promise.all([listDevices(), listTemplates()]);
      const dev = devs.find(d => d.id === id) ?? null;
      setDevice(dev);
      setRooms(tmpl);
      if (dev?.template_id) {
        // Components build into this device when pinned to it, or when unpinned
        // and this is the room's default (oldest) device.
        const roomDevices = sortRoomDevices(devs.filter(d => d.template_id === dev.template_id));
        const room = await getTemplate(dev.template_id);
        setComponents(room.components.filter(c => resolveComponentDevice(c, roomDevices)?.id === dev.id));
      } else {
        setComponents([]);
      }
    } catch (e) {
      setLoadError(apiErrorMessage(e, 'Could not load the device'));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Opened straight from a link on a fresh start, the local copy may still be
  // syncing: load again once it has.
  useEffect(() => {
    const again = () => { load(); };
    window.addEventListener('nexora:sync-complete', again);
    return () => window.removeEventListener('nexora:sync-complete', again);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Online status (ping → pong) ──────────────────────────────────────────
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick(n => n + 1), STATUS_TICK_MS);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!user || !connected || !id) return;
    const ping = () => publish(`home/${user.id}/devices/${id}/ping`, '1');
    ping();
    const t = setInterval(ping, PING_INTERVAL_MS);
    return () => clearInterval(t);
  }, [user?.id, connected, id]); // eslint-disable-line react-hooks/exhaustive-deps

  const pongTs = user ? timestamps[`home/${user.id}/devices/${id}/pong`] : undefined;
  const online = FORCE_CONNECTED || Boolean(isLocal?.(id)) || Boolean(pongTs && Date.now() - pongTs < PONG_TIMEOUT_MS);
  const status = deviceStatus(online, user ? activeOta(messages[otaStateTopic(user.id, id)]) : null, stillConnecting);
  const fwVersion = user ? messages[`home/${user.id}/devices/${id}/fw`] : undefined;

  // ── Rename / move ────────────────────────────────────────────────────────
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [editRoomId, setEditRoomId] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const startEdit = () => {
    if (!device) return;
    setEditName(device.name); setEditRoomId(device.template_id ?? ''); setSaveError(''); setEditing(true);
  };
  const save = async () => {
    if (!device || !editName.trim()) return;
    setSaving(true); setSaveError('');
    try {
      await updateDevice(device.id, editName.trim(), editRoomId || null);
      setEditing(false);
      await load();
    } catch (e) {
      setSaveError(apiErrorMessage(e, 'Could not save'));
    } finally {
      setSaving(false);
    }
  };

  // Edit from the devices list lands here with ?edit=1: start in the form.
  const wantsEdit = searchParams.get('edit') === '1';
  useEffect(() => {
    if (!wantsEdit || !device) return;
    startEdit();
    router.replace(`/devices/view?id=${id}`, { scroll: false });
  }, [wantsEdit, device?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const room = device?.template_id ? rooms.find(r => r.id === device.template_id) : undefined;
  const goBack = () => router.push('/devices');

  // ── Pieces ───────────────────────────────────────────────────────────────
  const statusPill = (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999,
      fontSize: 11, fontWeight: 800, letterSpacing: '0.06em', flexShrink: 0,
      background: '#1b1e26', color: DEVICE_STATUS_COLOR[status],
    }}>
      <span className={status === 'connecting' ? 'nx-pulse' : undefined} style={{ width: 7, height: 7, borderRadius: '50%', background: DEVICE_STATUS_COLOR[status] }} />
      {DEVICE_STATUS_LABEL[status]}
    </span>
  );

  const header = (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0,
      padding: isWide ? '15px 22px' : 'calc(13px + env(safe-area-inset-top, 0px)) 16px 12px',
      borderBottom: '2px solid #21242c',
    }}>
      {!isWide && (
        <button onClick={goBack} aria-label="Back to devices" style={{ background: 'transparent', border: 'none', color: '#9aa1ad', fontSize: 18, cursor: 'pointer', padding: 0, flexShrink: 0 }}>←</button>
      )}
      <span style={{ fontSize: isWide ? 20 : 18, fontWeight: 800, color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
        {device?.name ?? (loading ? 'Device' : 'Device not found')}
      </span>
      {device && statusPill}
      <div style={{ flex: 1 }} />
      {isWide && (
        <button onClick={goBack} style={{ background: 'transparent', border: 'none', color: '#9aa1ad', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>← Devices</button>
      )}
    </div>
  );

  const tabBar = (
    <div style={{ display: 'flex', gap: 26, padding: isWide ? '0 22px' : '0 16px', borderBottom: '2px solid #21242c', flexShrink: 0 }}>
      {([['overview', 'Overview'], ['code', 'Code']] as const).map(([key, label]) => {
        const active = tab === key;
        return (
          <button
            key={key}
            onClick={() => setTab(key)}
            style={{
              background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'inherit',
              fontSize: isWide ? 14 : 13, fontWeight: 800, padding: isWide ? '14px 0' : '11px 0',
              color: active ? '#fff' : '#6b7280',
              borderBottom: `3px solid ${active ? '#a78bfa' : 'transparent'}`, marginBottom: -2,
            }}
          >{label}</button>
        );
      })}
    </div>
  );

  const infoRow = (label: string, value: React.ReactNode) => (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, padding: '7px 0', borderBottom: '1px solid #1f2229' }}>
      <span style={{ width: 92, flexShrink: 0, fontSize: 12.5, color: '#6f7787', fontWeight: 700 }}>{label}</span>
      <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, color: '#c6cad4', fontWeight: 600, overflowWrap: 'anywhere' }}>{value}</span>
    </div>
  );

  const overview = device && (
    <div style={{ display: 'grid', gap: 14, maxWidth: 760 }}>
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <p style={{ ...sectionLabel, margin: 0 }}>DETAILS</p>
          {!editing && <IconButton icon={EditIcon} label="Edit name and room" tone="accent" onClick={startEdit} />}
        </div>
        {editing ? (
          <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
            <label style={{ display: 'grid', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: '#9aa1ad' }}>Name</span>
              <input value={editName} onChange={e => setEditName(e.target.value)} onKeyDown={e => e.key === 'Enter' && save()} autoFocus style={field} />
            </label>
            <label style={{ display: 'grid', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: '#9aa1ad' }}>Room</span>
              <select value={editRoomId} onChange={e => setEditRoomId(e.target.value)} style={field}>
                <option value="">Unassigned</option>
                {rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </label>
            {saveError && <div style={{ color: '#ef7a6e', fontSize: 13 }}>{saveError}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={save} disabled={saving || !editName.trim()} style={{ ...primaryBtn, opacity: saving || !editName.trim() ? 0.6 : 1 }}>{saving ? 'Saving…' : 'Save'}</button>
              <button onClick={() => setEditing(false)} disabled={saving} style={ghostBtn}>Cancel</button>
            </div>
          </div>
        ) : (
          <div style={{ marginTop: 6 }}>
            {infoRow('Room', room
              ? <button onClick={() => router.push(`/rooms/view?id=${room.id}`)} style={{ background: 'none', border: 'none', padding: 0, color: '#c4b5fd', fontWeight: 700, fontSize: 13.5, cursor: 'pointer', fontFamily: 'inherit' }}>{room.name} →</button>
              : <span style={{ color: '#e3b341' }}>Unassigned</span>)}
            {infoRow('Status', <span style={{ color: DEVICE_STATUS_COLOR[status] }}>{DEVICE_STATUS_LABEL[status].toLowerCase()}{!connected && !stillConnecting && ' (not connected to the broker)'}</span>)}
            {infoRow('Firmware', fwVersion ?? <span style={{ color: '#6f7787' }}>unknown — reported once the device is online</span>)}
            {infoRow('Device ID', <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{device.id}</span>)}
          </div>
        )}
      </div>

      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
          <p style={{ ...sectionLabel, margin: 0 }}>
            {components.length ? `COMPONENTS IN FIRMWARE · ${components.length}` : 'COMPONENTS IN FIRMWARE'}
          </p>
          {room && (
            <IconButton icon={EditIcon} label={`Edit components in ${room.name}`} href={`/rooms/view?id=${room.id}`} />
          )}
        </div>
        {!room ? (
          <div style={{ color: '#8a919d', fontSize: 13, lineHeight: 1.5 }}>
            Assign this device to a room, then add components (lights, sensors, …) in the room to build them into its firmware.
            <div style={{ marginTop: 12 }}><button onClick={startEdit} style={primaryBtn}>Assign to a room</button></div>
          </div>
        ) : components.length === 0 ? (
          <div style={{ color: '#8a919d', fontSize: 13, lineHeight: 1.5 }}>
            No components build into this device yet. Add them from the room’s layout.
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {components.map(c => (
              <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderRadius: 10, background: '#1b1e26', border: '2px solid #2c313c' }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 700, color: '#e8eaf0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.label}</span>
                <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '0.05em', color: '#8a919d' }}>{c.component_type.toUpperCase()}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ ...card, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: '#f4f5f8' }}>Firmware code</div>
          <div style={{ fontSize: 12.5, color: '#8a919d', marginTop: 3 }}>View or edit the sketch, sync components and push an update over the air.</div>
        </div>
        <button onClick={() => setTab('code')} style={{ ...primaryBtn, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
          <CodeIcon size={15} aria-hidden /> Edit code
        </button>
      </div>
    </div>
  );

  let body: React.ReactNode;
  if (loading) {
    body = <div style={{ color: '#6f7787', fontSize: 14 }}>Loading device…</div>;
  } else if (loadError) {
    body = (
      <div style={{ ...card, maxWidth: 520 }}>
        <div style={{ color: '#ef7a6e', fontSize: 14, marginBottom: 12 }}>{loadError}</div>
        <button onClick={() => { setLoading(true); load(); }} style={primaryBtn}>Retry</button>
      </div>
    );
  } else if (!device) {
    body = (
      <div style={{ border: '2px dashed #2c313c', borderRadius: 14, padding: '34px 18px', textAlign: 'center', maxWidth: 520 }}>
        <div style={{ color: '#c6cad4', fontSize: 15, fontWeight: 800, marginBottom: 6 }}>Device not found</div>
        <div style={{ color: '#7b8290', fontSize: 13, marginBottom: 16 }}>It may have been deleted.</div>
        <button onClick={goBack} style={primaryBtn}>All devices</button>
      </div>
    );
  } else if (tab === 'code' && user) {
    body = (
      <DeviceFirmwarePanel
        user={user} device={device} online={online}
        messages={messages} timestamps={timestamps} connected={connected} publish={publish}
        isWide={isWide}
      />
    );
  } else {
    body = overview;
  }

  return (
    <div style={{
      background: '#0e0f13', width: '100%',
      ...(isWide ? { minHeight: '100dvh' } : { height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
    }}>
      {isWide && <NavBar />}
      {header}
      {device && tabBar}
      <div style={isWide
        ? { padding: 22 }
        : { flex: 1, overflowY: 'auto', padding: '16px 16px calc(16px + env(safe-area-inset-bottom, 0px))' }}
      >{body}</div>
      {!isWide && <MobileTabBar />}
    </div>
  );
}
