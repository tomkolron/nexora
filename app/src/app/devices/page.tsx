'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Box, Button, FormControl, FormLabel, Input, Modal, ModalBody,
  ModalCloseButton, ModalContent, ModalFooter, ModalHeader,
  ModalOverlay, Select, useDisclosure,
} from '@chakra-ui/react';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import {
  ManagedDevice, Template, IntegrationDevice,
  buildFirmware, createDevice, decommissionDevice, deleteDevice, listDevices, listTemplates,
  triggerOta, updateDevice, listAllIntegrationDevices, assignIntegrationDeviceRoom,
  sendIntegrationDeviceCommand,
  useGetUser,
} from '@/lib/api';
import { IntegrationDeviceTile, applyIntegrationCommand } from '@/components/IntegrationDeviceTile';
import { DeviceIssues, DeviceVitals, healthBorder, useDeviceHealth } from '@/components/DeviceHealth';
import { useMqtt } from '@/hooks/useMqtt';
import { DEVICE_STATUS_COLOR, DEVICE_STATUS_LABEL, activeOta, deviceStatus, otaStateTopic, type DeviceStatus } from '@/lib/otaState';
import { useLocalDevices } from '@/hooks/useLocalDevices';
import { PONG_TIMEOUT_MS, PING_INTERVAL_MS, FORCE_CONNECTED } from '@/lib/deviceConstants';
import {
  bleConnect, loadProvWifi, saveProvWifi, isBleAvailable, BleSession,
  SSID_CHAR, PASS_CHAR, CMIT_CHAR, DID_CHAR, MUSR_CHAR, MPAS_CHAR, BRKR_CHAR, MPRT_CHAR,
} from '@/lib/ble';
import { isNative } from '@/lib/mobileSession';
import { useIsWide } from '@/hooks/useIsWide';

type ProvPhase = 'idle' | 'scanning' | 'connected' | 'sending' | 'done' | 'error';

export default function DevicesPage() {
  const { user } = useGetUser();
  const { messages, timestamps, connected, publish } = useMqtt(user?.id, user?.mqtt_secret, user?.mqtt_broker, user?.mqtt_port, user?.mqtt_tls, user?.mqtt_url);
  const { localDevices } = useLocalDevices(user?.id, user?.mqtt_secret);

  const [devices, setDevices] = useState<ManagedDevice[]>([]);
  const [rooms, setRooms] = useState<Template[]>([]);
  const [intDevices, setIntDevices] = useState<IntegrationDevice[]>([]);
  const [intOptimistic, setIntOptimistic] = useState<Record<string, string | null>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const router = useRouter();

  // Create modal
  const { isOpen: isCreateOpen, onOpen: onCreateOpen, onClose: onCreateClose } = useDisclosure();
  const [newName, setNewName] = useState('');
  const [newRoomId, setNewRoomId] = useState('');
  const [creating, setCreating] = useState(false);

  // Edit modal
  const { isOpen: isEditOpen, onOpen: onEditOpen, onClose: onEditClose } = useDisclosure();
  const [editingDevice, setEditingDevice] = useState<ManagedDevice | null>(null);
  const [editName, setEditName] = useState('');
  const [editRoomId, setEditRoomId] = useState('');
  const [saving, setSaving] = useState(false);

  // BLE provisioning
  const { isOpen: isProvOpen, onOpen: onProvOpen, onClose: onProvClose } = useDisclosure();
  const [provDevice, setProvDevice] = useState<ManagedDevice | null>(null);
  const [provPhase, setProvPhase] = useState<ProvPhase>('idle');
  const [provDeviceName, setProvDeviceName] = useState('');
  const [provSsid, setProvSsid] = useState('');
  const [provPass, setProvPass] = useState('');
  const [provError, setProvError] = useState('');
  const [provGatt, setProvGatt] = useState<BleSession | null>(null);
  const [provBuildId, setProvBuildId] = useState('');
  const [provFwStatus, setProvFwStatus] = useState<'idle' | 'building' | 'deploying' | 'done' | 'error'>('idle');

  // Confirm modal (replaces browser confirm() for decommission + delete)
  type ConfirmAction = { type: 'decommission' | 'delete'; device: ManagedDevice };
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);

  const isWide = useIsWide(560);
  const { overview: health, byId: healthById, refresh: refreshHealth } = useDeviceHealth();

  const load = async () => {
    try {
      const [devs, tmpl, intDevs] = await Promise.all([
        listDevices(), listTemplates(), listAllIntegrationDevices().catch(() => [] as IntegrationDevice[]),
      ]);
      setDevices(devs);
      setRooms(tmpl);
      setIntDevices(intDevs);
      setLoadError('');
    } catch (e) {
      setLoadError((e as Error).message || 'Could not load devices');
    }
  };

  useEffect(() => { load().finally(() => setLoading(false)); }, []);

  useEffect(() => {
    window.addEventListener('nexora:sync-complete', load);
    return () => window.removeEventListener('nexora:sync-complete', load);
  }, []);

  // Ping all known devices so they respond with a pong (used for online status).
  useEffect(() => {
    if (!connected || !user || devices.length === 0) return;
    const pingAll = () => {
      for (const d of devices) {
        publish(`home/${user.id}/devices/${d.id}/ping`, '1');
      }
    };
    pingAll();
    const timer = setInterval(pingAll, PING_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [connected, user, devices]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset BLE state when prov modal closes; pre-fill WiFi when it opens.
  useEffect(() => {
    if (!isProvOpen) {
      setProvPhase('idle'); setProvGatt(null); setProvError('');
      setProvBuildId(''); setProvFwStatus('idle');
      return;
    }
    loadProvWifi().then(({ ssid, pass }) => { setProvSsid(ssid); setProvPass(pass); });
  }, [isProvOpen]);

  // Listen for async firmware build completion after provision.
  useEffect(() => {
    if (!provBuildId || !user || !provDevice) return;
    const msg = messages[`home/${user.id}/builds/${provBuildId}`];
    if (!msg) return;
    try {
      const result = JSON.parse(msg) as { status: string; build_id?: string };
      if (result.status === 'success' && result.build_id) {
        setProvBuildId('');
        setProvFwStatus('deploying');
        triggerOta(provDevice.id, result.build_id)
          .then(() => setProvFwStatus('done'))
          .catch(() => setProvFwStatus('error'));
      } else if (result.status === 'failed') {
        setProvBuildId('');
        setProvFwStatus('error');
      }
    } catch { /* ignore malformed */ }
  }, [messages, provBuildId, user, provDevice]); // eslint-disable-line react-hooks/exhaustive-deps

  const roomName = (id: string | null) => {
    if (!id) return null;
    return rooms.find(r => r.id === id)?.name ?? '—';
  };

  const isOnline = (deviceId: string) => {
    if (FORCE_CONNECTED) return true;
    if (!user) return false;
    if (localDevices.has(deviceId)) return true;
    const pongTs = timestamps[`home/${user.id}/devices/${deviceId}/pong`];
    if (!pongTs) return false;
    return Date.now() - pongTs < PONG_TIMEOUT_MS;
  };

  const handleCreate = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    try {
      await createDevice(newName.trim(), newRoomId || null);
      setNewName(''); setNewRoomId('');
      onCreateClose();
      await load();
    } finally {
      setCreating(false);
    }
  };

  const openEdit = (d: ManagedDevice) => {
    setEditingDevice(d);
    setEditName(d.name);
    setEditRoomId(d.template_id ?? '');
    onEditOpen();
  };

  const handleSave = async () => {
    if (!editingDevice || !editName.trim()) return;
    setSaving(true);
    try {
      await updateDevice(editingDevice.id, editName.trim(), editRoomId || null);
      onEditClose();
      await load();
    } finally {
      setSaving(false);
    }
  };

  const handleDecommission = (d: ManagedDevice) => setConfirmAction({ type: 'decommission', device: d });
  const handleDelete = (d: ManagedDevice) => setConfirmAction({ type: 'delete', device: d });

  const handleConfirmOk = async () => {
    if (!confirmAction) return;
    setConfirmLoading(true);
    try {
      if (confirmAction.type === 'decommission') {
        await decommissionDevice(confirmAction.device.id);
        await load();
      } else {
        await deleteDevice(confirmAction.device.id);
        setDevices(prev => prev.filter(x => x.id !== confirmAction.device.id));
      }
    } finally {
      setConfirmLoading(false);
      setConfirmAction(null);
    }
  };

  // BLE provisioning
  async function doProvSend(session: BleSession, ssid: string, pass: string) {
    if (!user || !provDevice) return;
    try {
      await saveProvWifi(ssid, pass);
      await session.write(SSID_CHAR, ssid, true);
      await session.write(PASS_CHAR, pass);
      await session.write(DID_CHAR, provDevice.id);
      await session.write(MUSR_CHAR, user.id);
      await session.write(MPAS_CHAR, user.mqtt_secret);
      if (user.mqtt_broker) await session.write(BRKR_CHAR, user.mqtt_broker, true);
      if (user.mqtt_port) await session.write(MPRT_CHAR, String(user.mqtt_port), true);
      await session.write(CMIT_CHAR, '1', true);
      setProvPhase('done');
      // Kick off a firmware build so the freshly provisioned device gets its sketch.
      setProvFwStatus('building');
      buildFirmware(provDevice.id, {})
        .then(r => setProvBuildId(r.build_id))
        .catch(() => setProvFwStatus('error'));
    } catch (e) {
      setProvError((e as Error).message ?? String(e));
      setProvPhase('error');
    }
  }

  async function provScan() {
    setProvPhase('scanning'); setProvError('');
    try {
      const session = await bleConnect();
      setProvDeviceName(session.deviceName);
      setProvGatt(session);
      if (isNative()) {
        const { ssid, pass } = await loadProvWifi();
        if (ssid) {
          setProvSsid(ssid); setProvPass(pass);
          setProvPhase('sending');
          await doProvSend(session, ssid, pass);
          return;
        }
      }
      setProvPhase('connected');
    } catch (e) {
      const msg = (e as Error).message ?? String(e);
      if (msg.toLowerCase().includes('cancel') || msg.includes('No device') || msg.includes('User cancelled'))
        setProvPhase('idle');
      else { setProvError(msg); setProvPhase('error'); }
    }
  }

  async function provSend() {
    if (!provGatt) return;
    setProvPhase('sending'); setProvError('');
    await doProvSend(provGatt, provSsid, provPass);
  }

  const onlineDot = (status: DeviceStatus) => (
    <span style={{
      width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
      background: status === 'updating' ? DEVICE_STATUS_COLOR.updating : status === 'online' ? '#6bd089' : '#3a4150',
      display: 'inline-block',
    }} />
  );

  const btnStyle = (variant: 'neutral' | 'yellow' | 'red' | 'purple'): React.CSSProperties => ({
    background: variant === 'purple' ? '#a78bfa' : 'transparent',
    border: `2px solid ${variant === 'purple' ? '#a78bfa' : '#2c313c'}`,
    borderRadius: 9,
    color: variant === 'neutral' ? '#9aa1ad' : variant === 'yellow' ? '#e3b341' : variant === 'red' ? '#8a919d' : '#16181f',
    fontSize: 12, fontWeight: 700, cursor: 'pointer',
    padding: '5px 11px', fontFamily: 'inherit',
  });

  return (
    <div style={{
      background: '#0e0f13',
      ...(isWide ? { minHeight: '100dvh' } : { height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
    }}>
      {isWide && <NavBar />}

      <div style={{ flex: 1, overflowY: isWide ? undefined : 'auto' }}>
        <div style={{
          padding: isWide
            ? '28px 28px'
            : 'calc(24px + env(safe-area-inset-top, 0px)) 16px calc(18px + env(safe-area-inset-bottom, 0px))',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
            <div>
              <div style={{ fontSize: isWide ? 22 : 19, fontWeight: 800, color: '#fff' }}>Devices</div>
              <div style={{ fontSize: 13, color: '#6f7787', marginTop: 3 }}>
                Physical ESP32 devices — attach one or more to a room.
              </div>
            </div>
            <button onClick={onCreateOpen} style={{ background: '#a78bfa', color: '#16181f', border: 'none', borderRadius: 12, padding: '10px 18px', fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
              + Add device
            </button>
          </div>

          <DeviceIssues issues={health?.issues ?? []} onChanged={refreshHealth} />

          {loading ? (
            <div style={{ color: '#6f7787' }}>Loading…</div>
          ) : loadError && devices.length === 0 ? (
            <div style={{ padding: '18px 20px', border: '2px solid #3a1e1e', borderRadius: 12, background: '#1b1217' }}>
              <p style={{ color: '#ef7a6e', margin: '0 0 12px', fontSize: 14 }}>{loadError}</p>
              <button onClick={() => { setLoading(true); load().finally(() => setLoading(false)); }} style={btnStyle('purple')}>Retry</button>
            </div>
          ) : devices.length === 0 ? (
            <div style={{ padding: '64px 24px', border: '2px dashed #2c313c', borderRadius: 12, textAlign: 'center' }}>
              <p style={{ color: '#9aa1ad', margin: '0 0 6px', fontSize: 15, fontWeight: 700 }}>No devices yet</p>
              <p style={{ color: '#6f7787', margin: '0 auto 14px', fontSize: 13, maxWidth: 360 }}>
                Add an ESP32, then set up its Wi‑Fi over Bluetooth. Smart-home brands like Hue or Govee are added from Integrations.
              </p>
              <button onClick={onCreateOpen} style={{ background: '#a78bfa', color: '#0e0f13', border: 'none', borderRadius: 10, padding: '10px 20px', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
                Add your first device
              </button>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: isWide ? 'repeat(auto-fill, minmax(300px, 1fr))' : '1fr', gap: 12 }}>
              {devices.map(d => {
                const status = deviceStatus(isOnline(d.id), user ? activeOta(messages[otaStateTopic(user.id, d.id)]) : null);
                const rName = roomName(d.template_id);
                const h = healthById.get(d.id);
                return (
                  <div key={d.id} style={{ background: '#15171d', border: `2px solid ${healthBorder(h) ?? '#2c313c'}`, borderRadius: 14, padding: '14px 16px 13px' }}>
                    {/* Name row */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      {onlineDot(status)}
                      <button
                        onClick={() => router.push(`/devices/view?id=${d.id}`)}
                        style={{ background: 'none', border: 'none', padding: 0, fontSize: 15, fontWeight: 800, color: '#f4f5f8', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      >{d.name}</button>
                      <div style={{
                        marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 5,
                        padding: '2px 8px', borderRadius: 999, fontSize: 10, fontWeight: 800, letterSpacing: '0.06em',
                        background: status === 'updating' ? 'rgba(234,179,8,0.12)' : status === 'online' ? 'rgba(107,208,137,0.1)' : '#1b1e26',
                        color: status === 'updating' ? DEVICE_STATUS_COLOR.updating : status === 'online' ? '#6bd089' : '#6f7787', flexShrink: 0,
                      }}>
                        {DEVICE_STATUS_LABEL[status]}
                      </div>
                    </div>
                    {/* Room */}
                    <div style={{ fontSize: 12, color: '#6f7787', marginBottom: 3 }}>
                      Room:{' '}
                      {rName
                        ? <span style={{ color: '#9aa1ad', fontWeight: 700 }}>{rName}</span>
                        : <span style={{ color: '#e3b341', fontWeight: 700 }}>Unassigned</span>
                      }
                    </div>
                    {/* UUID */}
                    <div style={{ fontSize: 10, color: '#3a4150', fontFamily: 'monospace', marginBottom: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={d.id}>{d.id}</div>
                    <DeviceVitals d={h} online={status === 'online'} />
                    {/* Action buttons on their own row */}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button onClick={() => router.push(`/devices/view?id=${d.id}`)} style={btnStyle('purple')}>Open</button>
                      <button onClick={() => openEdit(d)} style={btnStyle('neutral')}>Edit</button>
                      <button onClick={() => { setProvDevice(d); onProvOpen(); }} title="Send Wi‑Fi and account credentials over Bluetooth" style={btnStyle('neutral')}>Wi‑Fi setup</button>
                      {d.template_id && (
                        <button onClick={() => handleDecommission(d)} style={btnStyle('yellow')}>Decommission</button>
                      )}
                      <button onClick={() => handleDelete(d)} aria-label={`Delete ${d.name}`} title="Delete" style={btnStyle('red')}>✕</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {/* Integration devices section */}
          {intDevices.length > 0 && (
            <div style={{ marginTop: 36 }}>
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: isWide ? 18 : 16, fontWeight: 800, color: '#fff' }}>Connected via Integrations</div>
                <div style={{ fontSize: 13, color: '#6f7787', marginTop: 3 }}>
                  Devices discovered through cloud integrations. Assign them to rooms to control from the room view.
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: isWide ? 'repeat(auto-fill, minmax(300px, 1fr))' : '1fr', gap: 12 }}>
                {intDevices.map(dev => {
                  const stateKey = `${dev.integration_id}:${dev.external_id}`;
                  const effectiveState = stateKey in intOptimistic ? intOptimistic[stateKey] : dev.state;

                  const handleCommand = async (command: string, params?: Record<string, unknown>) => {
                    const next = applyIntegrationCommand(effectiveState, command, params);
                    setIntOptimistic(p => ({ ...p, [stateKey]: next }));
                    try {
                      await sendIntegrationDeviceCommand(dev.integration_id, dev.external_id, command, params);
                    } catch {
                      setIntOptimistic(p => ({ ...p, [stateKey]: effectiveState }));
                    }
                  };

                  const roomSelector = (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#6f7787', flexShrink: 0 }}>Room:</span>
                      <select
                        value={dev.room_id ?? ''}
                        onChange={async e => {
                          const roomId = e.target.value || null;
                          const prevRoom = dev.room_id;
                          setIntDevices(prev => prev.map(d =>
                            d.id === dev.id ? { ...d, room_id: roomId } : d
                          ));
                          try {
                            await assignIntegrationDeviceRoom(dev.integration_id, dev.external_id, roomId);
                          } catch {
                            setIntDevices(prev => prev.map(d =>
                              d.id === dev.id ? { ...d, room_id: prevRoom } : d
                            ));
                          }
                        }}
                        style={{
                          flex: 1, background: '#1b1e26', border: '2px solid #2c313c', borderRadius: 8,
                          color: dev.room_id ? '#9aa1ad' : '#e3b341', fontSize: 12, fontWeight: 700,
                          padding: '4px 8px', fontFamily: 'inherit', cursor: 'pointer',
                        }}
                      >
                        <option value="">Unassigned</option>
                        {rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                      </select>
                    </div>
                  );

                  return (
                    <IntegrationDeviceTile
                      key={stateKey}
                      dev={dev}
                      effectiveState={effectiveState}
                      onCommand={handleCommand}
                      footer={roomSelector}
                    />
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {!isWide && <MobileTabBar />}

      {/* Create device modal */}
      <Modal isOpen={isCreateOpen} onClose={onCreateClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Add device</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <FormControl mb={4} isRequired>
              <FormLabel>Device name</FormLabel>
              <Input placeholder="e.g. Living Room ESP32" value={newName} onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleCreate()} autoFocus />
            </FormControl>
            <FormControl>
              <FormLabel>Room (optional)</FormLabel>
              <Select placeholder="Unassigned" value={newRoomId} onChange={e => setNewRoomId(e.target.value)}>
                {rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </Select>
            </FormControl>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="purple" mr={3} onClick={handleCreate} isLoading={creating} isDisabled={!newName.trim()}>Add</Button>
            <Button variant="ghost" onClick={onCreateClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Edit device modal */}
      <Modal isOpen={isEditOpen} onClose={onEditClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Edit device</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <FormControl mb={4} isRequired>
              <FormLabel>Device name</FormLabel>
              <Input value={editName} onChange={e => setEditName(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleSave()} autoFocus />
            </FormControl>
            <FormControl>
              <FormLabel>Room (optional)</FormLabel>
              <Select placeholder="Unassigned" value={editRoomId} onChange={e => setEditRoomId(e.target.value)}>
                {rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </Select>
            </FormControl>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="purple" mr={3} onClick={handleSave} isLoading={saving} isDisabled={!editName.trim()}>Save</Button>
            <Button variant="ghost" onClick={onEditClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Confirm modal for decommission / delete */}
      {confirmAction && (
        <>
          <div
            onClick={() => !confirmLoading && setConfirmAction(null)}
            style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(8,9,12,0.72)' }}
          />
          <div style={{
            position: 'fixed', zIndex: 61,
            top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
            width: 'calc(100% - 40px)', maxWidth: 380,
            background: '#15171d', border: '2px solid #2c313c', borderRadius: 18, padding: 24,
            boxShadow: '0 20px 60px rgba(0,0,0,0.7)',
          }}>
            <div style={{ fontSize: 17, fontWeight: 800, color: '#f4f5f8', marginBottom: 10 }}>
              {confirmAction.type === 'decommission' ? 'Decommission device?' : 'Delete device?'}
            </div>
            <div style={{ fontSize: 13.5, color: '#9aa1ad', lineHeight: 1.6, marginBottom: 22 }}>
              {confirmAction.type === 'decommission' ? (
                <>
                  <span style={{ color: '#f4f5f8', fontWeight: 700 }}>{confirmAction.device.name}</span> will be
                  detached from its room and its stored WiFi + MQTT credentials erased. The device will restart
                  into BLE provisioning mode.
                </>
              ) : (
                <>
                  <span style={{ color: '#f4f5f8', fontWeight: 700 }}>{confirmAction.device.name}</span> will be
                  permanently removed. This cannot be undone.
                </>
              )}
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                onClick={() => setConfirmAction(null)}
                disabled={confirmLoading}
                style={{
                  background: 'transparent', border: '2px solid #2c313c', borderRadius: 11,
                  color: '#9aa1ad', fontSize: 14, fontWeight: 700, padding: '10px 18px',
                  cursor: 'pointer', fontFamily: 'inherit',
                }}
              >Cancel</button>
              <button
                onClick={handleConfirmOk}
                disabled={confirmLoading}
                style={{
                  background: confirmAction.type === 'delete' ? '#ef4444' : '#e3b341',
                  border: 'none', borderRadius: 11,
                  color: confirmAction.type === 'delete' ? '#fff' : '#16181f',
                  fontSize: 14, fontWeight: 800, padding: '10px 18px',
                  cursor: confirmLoading ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
                  opacity: confirmLoading ? 0.6 : 1,
                }}
              >
                {confirmLoading
                  ? (confirmAction.type === 'decommission' ? 'Decommissioning…' : 'Deleting…')
                  : (confirmAction.type === 'decommission' ? 'Decommission' : 'Delete')
                }
              </button>
            </div>
          </div>
        </>
      )}

      {/* BLE provisioning modal */}
      <Modal isOpen={isProvOpen} onClose={onProvClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Wi‑Fi setup{provDevice ? ` — ${provDevice.name}` : ''}</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Box fontSize="sm" color="#8a919d" mb={3}>
              Push WiFi credentials and identity to <Box as="span" color="white" fontWeight="bold">{provDevice?.name ?? 'device'}</Box> via Bluetooth.
            </Box>
            {(provPhase === 'idle' || provPhase === 'scanning') && (
              <>
                <Box fontSize="sm" color="#8a919d" mb={3}>
                  Power on the Nexora device. Its LED glows solid while waiting.
                  {!isNative() && <> The browser will show a picker — select the entry starting with{' '}
                  <Box as="span" fontFamily="monospace" color="white">Nexora </Box>
                  followed by 6 hex digits.</>}
                </Box>
                <Button colorScheme="purple" onClick={provScan} isLoading={provPhase === 'scanning'} loadingText="Scanning…" isDisabled={!isBleAvailable()} width="100%">
                  Scan for Nexora devices
                </Button>
                {!isBleAvailable() && (
                  <Box fontSize="xs" color="#ef7a6e" mt={2}>Web Bluetooth requires Chrome or Edge on desktop/Android.</Box>
                )}
              </>
            )}
            {provPhase === 'sending' && (
              <Box fontSize="sm" color="#8a919d">Sending credentials to {provDeviceName}…</Box>
            )}
            {provPhase === 'connected' && (
              <>
                <Box fontSize="sm" color="green.300" fontWeight="medium" mb={3}>✓ Connected to {provDeviceName}</Box>
                <FormControl isRequired mb={3}>
                  <FormLabel>Wi-Fi SSID</FormLabel>
                  <Input value={provSsid} onChange={e => setProvSsid(e.target.value)} placeholder="Your network name" autoFocus />
                </FormControl>
                <FormControl mb={2}>
                  <FormLabel>Wi-Fi password</FormLabel>
                  <Input type="password" value={provPass} onChange={e => setProvPass(e.target.value)} placeholder="Password" />
                </FormControl>
                <Box fontSize="xs" color="#6f7787">Device ID and MQTT credentials are sent automatically.</Box>
              </>
            )}
            {provPhase === 'done' && (
              <Box>
                <Box fontSize="sm" color="green.300" fontWeight="medium" mb={2}>✓ Wi‑Fi sent!</Box>
                <Box fontSize="sm" color="#8a919d" mb={3}>
                  Credentials sent to <Box as="span" color="white">{provDeviceName}</Box>.
                  The device will restart and connect within a few seconds.
                </Box>
                {provFwStatus === 'building' && (
                  <Box fontSize="sm" color="#e3b341">⟳ Building firmware…</Box>
                )}
                {provFwStatus === 'deploying' && (
                  <Box fontSize="sm" color="#e3b341">⟳ Deploying firmware to device…</Box>
                )}
                {provFwStatus === 'done' && (
                  <Box fontSize="sm" color="green.300">✓ Firmware deployed — device will update on next boot.</Box>
                )}
                {provFwStatus === 'error' && (
                  <Box fontSize="sm" color="#ef7a6e">Firmware build failed. Open the device and use Build &amp; Update on its Code tab to retry.</Box>
                )}
              </Box>
            )}
            {provPhase === 'error' && (
              <Box fontSize="sm" color="#ef7a6e">{provError}</Box>
            )}
          </ModalBody>
          <ModalFooter>
            {provPhase === 'connected' && (
              <Button colorScheme="purple" mr={3} onClick={provSend} isDisabled={!provSsid.trim()}>Send to device</Button>
            )}
            {provPhase === 'done' && (
              <Button colorScheme="purple" mr={3} onClick={() => { setProvPhase('idle'); setProvGatt(null); setProvDeviceName(''); }}>
                Set up another
              </Button>
            )}
            {provPhase === 'error' && (
              <Button variant="ghost" mr={3} onClick={() => setProvPhase('idle')}>Try again</Button>
            )}
            <Button variant="ghost" onClick={onProvClose}>{provPhase === 'done' ? 'Close' : 'Cancel'}</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
