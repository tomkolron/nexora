'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import NavBar from '@/components/NavBar';
import NexoraLogo from '@/components/NexoraLogo';
import LogoutButton from '@/components/LogoutButton';
import DeviceWidget from '@/components/DeviceWidget';
import {
  DeviceDashboard, getDeviceDashboard, listDevices, listTemplates, Template, useGetUser,
} from '@/lib/api';
import { useMqtt } from '@/hooks/useMqtt';
import { PING_INTERVAL_MS, PONG_TIMEOUT_MS, STATUS_TICK_MS } from '@/lib/deviceConstants';

export default function DashboardPage() {
  const { user, isLoading } = useGetUser();
  const { connected, messages, timestamps, publish } = useMqtt(user?.id, user?.mqtt_secret);
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), STATUS_TICK_MS);
    return () => clearInterval(id);
  }, []);

  const [rooms, setRooms] = useState<Template[]>([]);
  const [dashboards, setDashboards] = useState<Record<string, DeviceDashboard>>({});
  const [optimisticStates, setOptimisticStates] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

  // containerRef is on a permanent outer wrapper so ResizeObserver always
  // observes the same element, regardless of which layout branch renders.
  const containerRef = useRef<HTMLDivElement>(null);
  const [isWide, setIsWide] = useState(true);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver(entries => {
      setIsWide(entries[0].contentRect.width >= 560);
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!user) return;
    Promise.all([listTemplates(), listDevices()])
      .then(async ([tmpls, devices]) => {
        setRooms(tmpls);
        const results = await Promise.allSettled(
          devices.map(d => getDeviceDashboard(d.id))
        );
        const boardMap: Record<string, DeviceDashboard> = {};
        results.forEach((r) => {
          if (r.status === 'fulfilled') {
            const board = r.value;
            if (!boardMap[board.device.template_id]) {
              boardMap[board.device.template_id] = board;
            }
          }
        });
        setDashboards(boardMap);
      })
      .finally(() => setLoading(false));
  }, [user]);

  const getState = (deviceId: string, topicSuffix: string) =>
    messages[`home/${user?.id}/devices/${deviceId}/${topicSuffix}`]
    ?? optimisticStates[`${deviceId}/${topicSuffix}`]
    ?? dashboards[Object.keys(dashboards).find(k => dashboards[k].device.id === deviceId) ?? '']?.states[topicSuffix];

  const getDeviceStatus = (deviceId: string): 'online' | 'offline' => {
    const pongTs = timestamps[`home/${user?.id}/devices/${deviceId}/pong`];
    if (!pongTs) return 'offline';
    return (Date.now() - pongTs < PONG_TIMEOUT_MS) ? 'online' : 'offline';
  };

  const deviceIds = useMemo(() => Object.values(dashboards).map(b => b.device.id), [dashboards]);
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
    publish(`home/${user.id}/devices/${deviceId}/${cmdSuffix}`, value);
    const stateSuffix = cmdSuffix.endsWith('_cmd') ? cmdSuffix.slice(0, -4) : 'state';
    setOptimisticStates(prev => ({ ...prev, [`${deviceId}/${stateSuffix}`]: value }));
  };

  const roomBoards = useMemo(() =>
    rooms
      .map(r => ({ room: r, board: dashboards[r.id] ?? null }))
      .filter(rb => rb.board !== null),
    [rooms, dashboards]
  );

  const emptyState = (
    <div style={{
      padding: '64px 24px', border: '2px dashed #2c313c',
      borderRadius: 12, textAlign: 'center',
    }}>
      <p style={{ color: '#9aa1ad', margin: '0 0 8px', fontSize: 15 }}>No rooms yet.</p>
      <p style={{ color: '#6f7787', fontSize: 14, margin: 0 }}>
        Go to <NextLink href="/rooms" style={{ color: '#a78bfa' }}>Rooms</NextLink> and create your first room.
      </p>
    </div>
  );

  // Single permanent outer wrapper — ResizeObserver always observes this element.
  return (
    <div ref={containerRef} style={{ background: '#0e0f13' }}>
      {(isLoading || loading) ? (
        // Loading state: always show wide chrome while waiting
        <>
          <NavBar />
          <div style={{ padding: 24 }}>
            <Text color="#6f7787">Loading…</Text>
          </div>
        </>
      ) : !user ? null : isWide ? (
        // ── Wide layout (≥560px) ──────────────────────────────────────────────
        <div style={{ minHeight: '100dvh' }}>
          <NavBar />
          <div style={{ padding: 24 }}>
            {roomBoards.length === 0 ? emptyState : roomBoards.map(({ room, board }) => {
              const devOnline = getDeviceStatus(board.device.id) === 'online';
              const sortedComponents = [...board.components].sort((a, b) =>
                a.grid_y !== b.grid_y ? a.grid_y - b.grid_y : a.grid_x - b.grid_x
              );
              return (
                <div key={room.id} style={{ marginBottom: 22 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 12 }}>
                    <span style={{ fontSize: 16, fontWeight: 800, color: '#ffffff' }}>{room.name}</span>
                    <div style={{
                      width: 9, height: 9, borderRadius: '50%', flexShrink: 0,
                      background: devOnline ? '#34d27b' : '#6f7787',
                    }} />
                  </div>
                  {board.components.length === 0 ? (
                    <p style={{ fontSize: 14, color: '#6f7787', margin: 0 }}>No components in this room yet.</p>
                  ) : (
                    <div style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
                      gap: 12,
                    }}>
                      {sortedComponents.map(c => (
                        <DeviceWidget
                          key={c.id}
                          component={c}
                          state={getState(board.device.id, c.topic_suffix)}
                          connected={connected && devOnline}
                          onCommand={(cmd, val) => handleCommand(board.device.id, cmd, val)}
                          layout="wide"
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        // ── Narrow layout (<560px) ───────────────────────────────────────────
        <div style={{
          height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
        }}>
          {/* Brand row */}
          <div style={{ padding: '16px 18px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, borderBottom: '2px solid #21242c' }}>
            <NexoraLogo />
            <LogoutButton />
          </div>

          {/* Scrollable content */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '4px 16px 18px' }}>
            {roomBoards.length === 0 ? (
              <div style={{ paddingTop: 16 }}>{emptyState}</div>
            ) : roomBoards.map(({ room, board }) => {
              const devOnline = getDeviceStatus(board.device.id) === 'online';
              const sortedComponents = [...board.components].sort((a, b) =>
                a.grid_y !== b.grid_y ? a.grid_y - b.grid_y : a.grid_x - b.grid_x
              );
              return (
                <div key={room.id} style={{ marginBottom: 18, marginTop: 16 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                    <span style={{ fontSize: 15, fontWeight: 800, color: '#ffffff' }}>{room.name}</span>
                    <div style={{
                      width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
                      background: devOnline ? '#34d27b' : '#6f7787',
                    }} />
                  </div>
                  {board.components.length === 0 ? (
                    <p style={{ fontSize: 13, color: '#6f7787', margin: 0 }}>No components yet.</p>
                  ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
                      {sortedComponents.map(c => (
                        <DeviceWidget
                          key={c.id}
                          component={c}
                          state={getState(board.device.id, c.topic_suffix)}
                          connected={connected && devOnline}
                          onCommand={(cmd, val) => handleCommand(board.device.id, cmd, val)}
                          layout="narrow"
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Bottom tab bar */}
          <MobileTabBar />
        </div>
      )}
    </div>
  );
}


function MobileTabBar() {
  const pathname = usePathname();
  const tabs = [
    { href: '/dashboard', label: 'Home' },
    { href: '/rooms', label: 'Rooms' },
  ];
  return (
    <div style={{ borderTop: '2px solid #21242c', display: 'flex', flexShrink: 0 }}>
      {tabs.map(t => {
        const active = pathname.startsWith(t.href);
        return (
          <NextLink
            key={t.href} href={t.href}
            style={{
              flex: 1, padding: '13px 0', textAlign: 'center',
              fontSize: 13, fontWeight: active ? 800 : 700,
              color: active ? '#a78bfa' : '#6b7280',
              textDecoration: 'none',
            }}
          >
            {t.label}
          </NextLink>
        );
      })}
    </div>
  );
}
