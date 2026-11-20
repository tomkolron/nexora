'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Box, Button, FormControl, FormLabel, Input, Modal, ModalBody,
  ModalCloseButton, ModalFooter, ModalHeader,
  ModalOverlay, Select, Text, useDisclosure,
} from '@chakra-ui/react';
import NextLink from 'next/link';
import SheetModalContent from '@nexora/ui/components/SheetModalContent';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import MobileHeader from '@/components/MobileHeader';
import DevicesList from '@nexora/ui/components/DevicesList';
import { PageHeader } from '@nexora/ui/components/PageHeader';
import {
  ManagedDevice, Template, IntegrationDevice,
  buildFirmware, createDevice, decommissionDevice, deleteDevice, listDevices, listTemplates,
  triggerOta, listAllIntegrationDevices, assignIntegrationDeviceRoom,
  sendIntegrationDeviceCommand,
  useGetUser,
} from '@/lib/api';
import { IntegrationDeviceTile, applyIntegrationCommand } from '@/components/IntegrationDeviceTile';
import { AddFab, EditIcon, FabSpacer, TrashIcon, UnplugIcon, WifiIcon } from '@nexora/ui/components/IconButton';
import { Sheet } from '@nexora/ui/components/AutomationUI';
import { DeviceIssues, useDeviceHealth } from '@/components/DeviceHealth';
import { useMqtt } from '@/hooks/useMqtt';
import { activeOta, deviceStatus, otaStateTopic } from '@/lib/otaState';
import { useStillConnecting } from '@nexora/ui/lib/connecting';
import { useLocalDevices } from '@/hooks/useLocalDevices';
import { PONG_TIMEOUT_MS, PING_INTERVAL_MS, FORCE_CONNECTED } from '@/lib/deviceConstants';
import {
  bleConnect, easyConnectStatus, loadProvWifi, saveProvWifi, isBleAvailable, BleSession,
  SSID_CHAR, PASS_CHAR, CMIT_CHAR, DID_CHAR, MUSR_CHAR, MPAS_CHAR, BRKR_CHAR, MPRT_CHAR, LANK_CHAR,
} from '@/lib/ble';
import { isNative } from '@/lib/mobileSession';
import { useIsWide } from '@/hooks/useIsWide';
import { homeIdOf, lanKeysOf } from '@nexora/ui/lib/home';
import { fetchDeviceLogin } from '@nexora/ui/lib/deviceLogin';
import { useManagersOnly } from '@nexora/ui/lib/homeGuard';
import { shareWifiWithEasyConnect } from '@nexora/ui/lib/easyConnect';

type ProvPhase = 'idle' | 'scanning' | 'connected' | 'sending' | 'done' | 'error';

export default function DevicesPage() {
  const { user } = useGetUser();
  // Rooms and devices are managed by the home's owner and admins.
  useManagersOnly();
  const { messages, timestamps, connected, publish } = useMqtt(user?.id, user?.mqtt_secret, user?.mqtt_broker, user?.mqtt_port, user?.mqtt_tls, user?.mqtt_url, homeIdOf(user));
  const { localDevices } = useLocalDevices(homeIdOf(user), lanKeysOf(user));

  const [devices, setDevices] = useState<ManagedDevice[]>([]);
  // Pings start once the broker is up and the list is loaded; silent devices are "connecting" until then.
  const stillConnecting = useStillConnecting(connected && devices.length > 0);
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
  /** Bluetooth name from a wall panel's setup QR (/devices?add=<name>, or the
   *  com.nexora.app://add deep link): Add device opens for it, and Wi-Fi setup
   *  then connects to that unit rather than the nearest one. */
  const [pendingBle, setPendingBle] = useState('');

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
  /** This phone can share its Wi-Fi with Easy Connect (Android 10+), or why not. */
  const [provEasy, setProvEasy] = useState(false);
  const [provEasyReason, setProvEasyReason] = useState<string | null>(null);
  /** How the Wi-Fi got there, for the done message. */
  const [provShared, setProvShared] = useState(false);

  // Confirm modal (replaces browser confirm() for decommission + delete)
  type ConfirmAction = { type: 'decommission' | 'delete'; device: ManagedDevice };
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);

  const isWide = useIsWide();
  // The table needs ~820px of column: the viewport minus the sidebar and padding.
  const tableWide = useIsWide(1144);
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
        publish(`home/${homeIdOf(user)}/devices/${d.id}/ping`, '1');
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
      setProvBuildId(''); setProvFwStatus('idle'); setProvShared(false);
      return;
    }
    loadProvWifi().then(({ ssid, pass }) => { setProvSsid(ssid); setProvPass(pass); });
    easyConnectStatus().then(({ supported, reason }) => {
      setProvEasy(supported);
      setProvEasyReason(supported ? null : reason);
    });
  }, [isProvOpen]);

  // Listen for async firmware build completion after provision.
  useEffect(() => {
    if (!provBuildId || !user || !provDevice) return;
    const msg = messages[`home/${homeIdOf(user)}/builds/${provBuildId}`];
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

  const isOnline = (deviceId: string) => {
    if (FORCE_CONNECTED) return true;
    if (!user) return false;
    if (localDevices.has(deviceId)) return true;
    const pongTs = timestamps[`home/${homeIdOf(user)}/devices/${deviceId}/pong`];
    if (!pongTs) return false;
    return Date.now() - pongTs < PONG_TIMEOUT_MS;
  };

  const handleCreate = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const created = await createDevice(newName.trim(), newRoomId || null);
      setNewName(''); setNewRoomId('');
      onCreateClose();
      await load();
      // From a panel's QR: straight on to its Wi-Fi.
      if (pendingBle) { setProvDevice(created); onProvOpen(); }
    } finally {
      setCreating(false);
    }
  };

  // A wall panel's setup QR: open Add device for it once (then drop the
  // parameter, so a reload doesn't open it again).
  useEffect(() => {
    const ble = new URLSearchParams(window.location.search).get('add');
    if (!ble) return;
    setPendingBle(ble);
    setNewName('Wall panel');
    setNewRoomId('');
    onCreateOpen();
    window.history.replaceState(null, '', window.location.pathname);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // With a single room there's nothing to choose: new devices go in it.
  const openCreate = () => {
    setNewName('');
    setNewRoomId(rooms.length === 1 ? rooms[0].id : '');
    onCreateOpen();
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
  /** The device's identity: its own login, not the owner's (it reaches only
   *  its own topics), and where to connect. */
  async function writeProvIdentity(session: BleSession) {
    if (!user || !provDevice) throw new Error('No device');
    await session.write(DID_CHAR, provDevice.id);
    const login = await fetchDeviceLogin(provDevice.id);
    await session.write(MUSR_CHAR, login.user);
    await session.write(MPAS_CHAR, login.secret);
    await session.write(LANK_CHAR, login.lan_key);
    if (user.mqtt_broker) await session.write(BRKR_CHAR, user.mqtt_broker, true);
    if (user.mqtt_port) await session.write(MPRT_CHAR, String(user.mqtt_port), true);
  }

  /** It has its Wi-Fi: build it its firmware (it updates once online). */
  function provDone() {
    if (!provDevice) return;
    setProvPhase('done');
    setProvGatt(null);
    setProvFwStatus('building');
    buildFirmware(provDevice.id, {})
      .then(r => setProvBuildId(r.build_id))
      .catch(() => setProvFwStatus('error'));
  }

  async function doProvSend(session: BleSession, ssid: string, pass: string) {
    if (!user || !provDevice) return;
    try {
      await saveProvWifi(ssid, pass);
      await session.write(SSID_CHAR, ssid, true);
      await session.write(PASS_CHAR, pass);
      await writeProvIdentity(session);
      await session.write(CMIT_CHAR, '1', true);
      setProvShared(false);
      provDone();
    } catch (e) {
      setProvError((e as Error).message ?? String(e));
      setProvPhase('error');
    }
  }

  /** Wi-Fi Easy Connect: Android's "Share Wi-Fi" sheet hands the device the
   *  phone's network. Nothing typed. */
  async function provShare() {
    if (!provGatt) return;
    setProvPhase('sending'); setProvError('');
    const result = await shareWifiWithEasyConnect(provGatt, writeProvIdentity);
    if (result.ok) {
      setProvShared(true);
      provDone();
    } else if (result.deviceUnsupported) {
      // Still connected: type it instead.
      setProvEasy(false);
      setProvEasyReason(`${provDeviceName} can’t take Wi-Fi this way yet (update its firmware)`);
      setProvPhase('connected');
    } else if (result.error) {
      // Didn't work: from here on this modal offers the saved network or
      // typed details, as for a phone that can't share.
      setProvGatt(null);
      setProvEasy(false);
      setProvError(result.error);
      setProvPhase('error');
    } else {
      // Closed Android's sheet: Bluetooth was let go, so start over.
      setProvGatt(null);
      setProvPhase('idle');
    }
  }

  async function provScan() {
    setProvPhase('scanning'); setProvError('');
    try {
      const session = await bleConnect(pendingBle || undefined);
      setProvDeviceName(session.deviceName);
      setProvGatt(session);
      // Saved Wi-Fi goes out at once, unless this phone can share its own:
      // then that's offered first.
      if (isNative() && !provEasy) {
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

  const btnStyle = (variant: 'neutral' | 'yellow' | 'red' | 'purple'): React.CSSProperties => ({
    background: variant === 'purple' ? '#b197fc' : 'transparent',
    border: `1px solid ${variant === 'purple' ? '#b197fc' : '#2d2c33'}`,
    borderRadius: 9,
    color: variant === 'neutral' ? '#938f9e' : variant === 'yellow' ? '#e3b341' : variant === 'red' ? '#938f9e' : '#16141c',
    fontSize: 12, fontWeight: 600, cursor: 'pointer',
    padding: '5px 11px', fontFamily: 'inherit',
  });

  return (
    <div style={{
      background: '#151419',
      ...(isWide ? { minHeight: '100dvh' } : { height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
    }}>
      {isWide ? <NavBar /> : <MobileHeader />}

      <div style={{ flex: 1, overflowY: isWide ? undefined : 'auto', minHeight: 0 }}>
        <div style={{
          maxWidth: 1160, margin: '0 auto', boxSizing: 'border-box',
          display: 'flex', flexDirection: 'column', gap: isWide ? 36 : 28,
          padding: isWide
            ? '40px 40px 112px'
            : '8px 16px 88px',
        }}>
          <PageHeader title="Devices" description="ESP32 controllers. Each one belongs to a room." wide={isWide} />

          <DeviceIssues issues={health?.issues ?? []} onChanged={refreshHealth} />

          {loading ? (
            <div className="nx-pulse" aria-busy aria-label="Loading devices" style={{ display: 'grid', gridTemplateColumns: isWide ? 'repeat(auto-fill, minmax(300px, 1fr))' : '1fr', gap: 12 }}>
              {[0, 1, 2].map(i => (
                <div key={i} style={{ height: 96, background: '#1c1b21', border: '1px solid #2d2c33', borderRadius: 14 }} />
              ))}
            </div>
          ) : loadError && devices.length === 0 ? (
            <div style={{ padding: '18px 20px', border: '1px solid #3a1e1e', borderRadius: 12, background: '#1b1217' }}>
              <p style={{ color: '#f08a7a', margin: '0 0 12px', fontSize: 14 }}>{loadError}</p>
              <button onClick={() => { setLoading(true); load().finally(() => setLoading(false)); }} style={btnStyle('purple')}>Retry</button>
            </div>
          ) : devices.length === 0 ? (
            <div style={{ padding: '64px 24px', border: '1px dashed #2d2c33', borderRadius: 12, textAlign: 'center' }}>
              <p style={{ color: '#938f9e', margin: '0 0 6px', fontSize: 15, fontWeight: 600 }}>No devices yet</p>
              <p style={{ color: '#6a6775', margin: '0 auto 14px', fontSize: 13, maxWidth: 360 }}>
                Add an ESP32, then set up its Wi‑Fi over Bluetooth. Smart-home brands like Hue or Govee are added from Integrations.
              </p>
              <button onClick={openCreate} style={{ background: '#b197fc', color: '#151419', border: 'none', borderRadius: 10, padding: '10px 20px', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>
                Add your first device
              </button>
            </div>
          ) : (
            <DevicesList
              rows={devices.map(d => ({
                device: d,
                status: deviceStatus(isOnline(d.id), user ? activeOta(messages[otaStateTopic(homeIdOf(user), d.id)]) : null, stillConnecting),
                health: healthById.get(d.id),
              }))}
              rooms={rooms}
              table={tableWide}
              wide={isWide}
              menuFor={d => [
                { key: 'edit', label: 'Edit device', icon: EditIcon, onSelect: () => router.push(`/devices/view?id=${d.id}`) },
                { key: 'wifi', label: 'Wi‑Fi setup over Bluetooth', icon: WifiIcon, onSelect: () => { setProvDevice(d); onProvOpen(); } },
                ...(d.template_id ? [{ key: 'decom', label: 'Decommission', icon: UnplugIcon, onSelect: () => handleDecommission(d) }] : []),
                { key: 'delete', label: 'Delete device', icon: TrashIcon, danger: true, onSelect: () => handleDelete(d) },
              ]}
            />
          )}
          {/* Integration devices section */}
          {intDevices.length > 0 && (
            <div>
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: isWide ? 18 : 16, fontWeight: 600, color: '#fff' }}>Connected via Integrations</div>
                <div style={{ fontSize: 13, color: '#6a6775', marginTop: 3 }}>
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
                      <span style={{ fontSize: 12, color: '#6a6775', flexShrink: 0 }}>Room:</span>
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
                          flex: 1, background: '#25242b', border: '1px solid #2d2c33', borderRadius: 8,
                          color: dev.room_id ? '#938f9e' : '#e3b341', fontSize: 12, fontWeight: 600,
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
          <FabSpacer />
        </div>
      </div>

      <AddFab label="Add device" onClick={openCreate} wide={isWide} />
      {!isWide && <MobileTabBar />}

      {/* Create device modal */}
      <Modal isOpen={isCreateOpen} onClose={onCreateClose}>
        <ModalOverlay />
        <SheetModalContent>
          <ModalHeader>Add device</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Box
              as={NextLink} href="/setup" display="block" mb={5} p={4} borderRadius="12px"
              border="1px solid #3a2f63" bg="#1c1828" _hover={{ borderColor: '#b197fc' }}
            >
              <Text fontWeight={700} color="#f4f2f8">Bought a Nexora product?</Text>
              <Text fontSize="sm" color="#938f9e" mt={1}>Scan its QR code or enter its setup code. It sets itself up →</Text>
            </Box>
            <Text fontSize="xs" color="#6a6775" fontWeight={700} letterSpacing="0.06em" mb={3}>OR ADD A DEVICE YOU BUILT</Text>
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
        </SheetModalContent>
      </Modal>

      {/* Confirm modal for decommission / delete */}
      <Sheet
        open={Boolean(confirmAction)}
        onClose={() => !confirmLoading && setConfirmAction(null)}
        title={confirmAction?.type === 'decommission' ? 'Decommission device?' : 'Delete device?'}
        maxWidth={400}
        footer={confirmAction && (
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <button
              onClick={() => setConfirmAction(null)}
              disabled={confirmLoading}
              style={{
                background: 'transparent', border: '1px solid #2d2c33', borderRadius: 11,
                color: '#938f9e', fontSize: 14, fontWeight: 600, padding: '10px 18px',
                cursor: 'pointer', fontFamily: 'inherit',
              }}
            >Cancel</button>
            <button
              onClick={handleConfirmOk}
              disabled={confirmLoading}
              style={{
                background: confirmAction.type === 'delete' ? '#ef4444' : '#e3b341',
                border: 'none', borderRadius: 11,
                color: confirmAction.type === 'delete' ? '#fff' : '#16141c',
                fontSize: 14, fontWeight: 600, padding: '10px 18px',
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
        )}
      >
        {confirmAction && (
          <div style={{ fontSize: 13.5, color: '#938f9e', lineHeight: 1.6 }}>
            {confirmAction.type === 'decommission' ? (
              <>
                <span style={{ color: '#f4f2f8', fontWeight: 600 }}>{confirmAction.device.name}</span> will be
                detached from its room and its stored Wi‑Fi and login erased: it restarts into setup mode, right
                away if it&apos;s online or the next time it connects. Then it can be set up again over Bluetooth, or
                with its QR code if it&apos;s a Nexora product (which is released from your home).
              </>
            ) : (
              <>
                <span style={{ color: '#f4f2f8', fontWeight: 600 }}>{confirmAction.device.name}</span> will be
                permanently removed, with its settings and history. This cannot be undone. Like decommissioning,
                its stored Wi‑Fi and login are erased and it restarts into setup mode, so it can be set up again.
              </>
            )}
          </div>
        )}
      </Sheet>

      {/* BLE provisioning modal */}
      <Modal isOpen={isProvOpen} onClose={onProvClose}>
        <ModalOverlay />
        <SheetModalContent>
          <ModalHeader>Wi‑Fi setup{provDevice ? ` — ${provDevice.name}` : ''}</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Box fontSize="sm" color="#938f9e" mb={3}>
              Push WiFi credentials and identity to <Box as="span" color="white" fontWeight="semibold">{provDevice?.name ?? 'device'}</Box> via Bluetooth.
            </Box>
            {(provPhase === 'idle' || provPhase === 'scanning') && (
              <>
                <Box fontSize="sm" color="#938f9e" mb={3}>
                  Power on the Nexora device. Its LED glows solid while waiting.
                  {!isNative() && <> The browser will show a picker — select the entry starting with{' '}
                  <Box as="span" fontFamily="monospace" color="white">Nexora </Box>
                  followed by 6 hex digits.</>}
                </Box>
                <Button colorScheme="purple" onClick={provScan} isLoading={provPhase === 'scanning'} loadingText="Scanning…" isDisabled={!isBleAvailable()} width="100%">
                  Scan for Nexora devices
                </Button>
                {!isBleAvailable() && (
                  <Box fontSize="xs" color="#f08a7a" mt={2}>Web Bluetooth requires Chrome or Edge on desktop/Android.</Box>
                )}
              </>
            )}
            {provPhase === 'sending' && (
              <Box fontSize="sm" color="#938f9e">Sending to {provDeviceName}…</Box>
            )}
            {provPhase === 'connected' && (
              <>
                <Box fontSize="sm" color="green.300" fontWeight="medium" mb={3}>✓ Connected to {provDeviceName}</Box>
                {provEasy && (
                  <>
                    <Button colorScheme="purple" onClick={provShare} width="100%" mb={2}>Share Wi-Fi</Button>
                    <Box fontSize="xs" color="#938f9e">
                      Your phone hands it its Wi-Fi. No password to type. It needs a 2.4 GHz network.
                    </Box>
                  </>
                )}
                {!provEasy && provEasyReason && (
                  <Box fontSize="xs" color="#938f9e" mb={3}>Your phone can’t share its Wi-Fi automatically: {provEasyReason}.</Box>
                )}
                {/* Typed details only when Easy Connect isn't there or didn't work. */}
                {!provEasy && (
                  <>
                    <FormControl isRequired mb={3}>
                      <FormLabel>Wi-Fi SSID</FormLabel>
                      <Input value={provSsid} onChange={e => setProvSsid(e.target.value)} placeholder="Your network name" autoFocus />
                    </FormControl>
                    <FormControl mb={2}>
                      <FormLabel>Wi-Fi password</FormLabel>
                      <Input type="password" value={provPass} onChange={e => setProvPass(e.target.value)} placeholder="Password" />
                    </FormControl>
                    <Box fontSize="xs" color="#6a6775">Device ID and MQTT credentials are sent automatically.</Box>
                  </>
                )}
              </>
            )}
            {provPhase === 'done' && (
              <Box>
                <Box fontSize="sm" color="green.300" fontWeight="medium" mb={2}>{provShared ? '✓ Wi‑Fi shared!' : '✓ Wi‑Fi sent!'}</Box>
                <Box fontSize="sm" color="#938f9e" mb={3}>
                  {provShared ? 'Your Wi-Fi was handed' : 'Credentials sent'} to <Box as="span" color="white">{provDeviceName}</Box>.
                  The device will restart and connect within a few seconds.
                </Box>
                {provFwStatus === 'building' && (
                  <Box fontSize="sm" color="#e3b341">⟳ Sending the device its settings…</Box>
                )}
                {provFwStatus === 'deploying' && (
                  <Box fontSize="sm" color="#e3b341">⟳ Deploying firmware to device…</Box>
                )}
                {provFwStatus === 'done' && (
                  <Box fontSize="sm" color="green.300">✓ Firmware deployed — device will update on next boot.</Box>
                )}
                {provFwStatus === 'error' && (
                  <Box fontSize="sm" color="#f08a7a">Couldn’t send the device its settings. Open the device and use Update device to retry.</Box>
                )}
              </Box>
            )}
            {provPhase === 'error' && (
              <Box fontSize="sm" color="#f08a7a">{provError}</Box>
            )}
          </ModalBody>
          <ModalFooter>
            {provPhase === 'connected' && !provEasy && (
              <Button colorScheme="purple" mr={3} onClick={provSend} isDisabled={!provSsid.trim()}>Send Wi-Fi</Button>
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
        </SheetModalContent>
      </Modal>
    </div>
  );
}
