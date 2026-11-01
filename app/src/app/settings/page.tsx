'use client';
import { useEffect, useMemo, useState } from 'react';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { useIsWide } from '@/hooks/useIsWide';
import {
  checkForUpdates, formatBytes, getAutoCheck, installUpdate, loadCurrentVersion, retryUpdate,
  setAutoCheck, useAppUpdate,
} from '@/lib/appUpdate';
import {
  DeviceDashboard, getDeviceDashboard, listDevices, listTemplates, sortRoomDevices, Template, useGetUser,
} from '@/lib/api';
import { buildCatalog, Command, flattenCatalog, listCommands } from '@/lib/commands';
import { CommandGlyph } from '@/components/CommandIcons';
import {
  WIDGET_MAX_LIGHTS, WidgetLight, WidgetStatus, isWidgetLight, isWidgetReading, loadWidgetLights,
  requestWidgetPin, saveWidgetLights, toWidgetCommand, toWidgetLight, toWidgetReading, widgetStatus,
  widgetSupported,
} from '@/lib/homeWidget';

const labelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', color: '#6a6775',
  marginBottom: 6, display: 'block',
};

const card: React.CSSProperties = {
  background: '#1c1b21', border: '1px solid #2d2c33', borderRadius: 14, padding: '14px 16px',
};

const ghostBtn: React.CSSProperties = {
  background: '#25242b', border: '1px solid #2d2c33', borderRadius: 8,
  padding: '7px 14px', fontSize: 12, fontWeight: 600, color: '#c4c1cc',
  cursor: 'pointer', fontFamily: 'inherit',
};

const primaryBtn: React.CSSProperties = {
  ...ghostBtn, background: '#b197fc', borderColor: '#b197fc', color: '#151419', fontWeight: 600,
};

function timeAgo(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

function UpdatesCard() {
  const update = useAppUpdate();
  const [autoCheck, setAuto] = useState(true);

  useEffect(() => {
    setAuto(getAutoCheck());
    void loadCurrentVersion();
  }, []);

  const { status, phase, progress } = update;
  const checking = phase === 'checking';
  const installing = phase === 'installing';

  let line: string;
  if (installing) {
    line = progress && progress.downloaded > 0
      ? `Downloading ${formatBytes(progress.downloaded)}${progress.total ? ` of ${formatBytes(progress.total)}` : ''}…`
      : 'Starting the download…';
  } else if (checking) {
    line = 'Checking for updates…';
  } else if (phase === 'error' && update.error) {
    line = update.error;
  } else if (status?.available) {
    line = status.install === 'inApp'
      ? `Version ${status.latestVersion} is available. Installing restarts the app.`
      : `Version ${status.latestVersion} is available. Download it and open the file to install.`;
  } else if (status) {
    line = `You're on the latest version${update.lastChecked ? ` (checked ${timeAgo(update.lastChecked)})` : ''}.`;
  } else {
    line = 'Not checked yet.';
  }

  return (
    <div style={card}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: '#fff' }}>
            Nexora {update.currentVersion ?? status?.currentVersion ?? ''}
          </span>
          <p style={{
            fontSize: 12, margin: '3px 0 0',
            color: phase === 'error' ? '#f08a7a' : status?.available ? '#b197fc' : '#6a6775',
          }}>
            {line}
          </p>
        </div>
        {status?.available && !installing ? (
          <button
            type="button"
            style={{ ...primaryBtn, opacity: checking ? 0.6 : 1 }}
            disabled={checking}
            onClick={() => void (update.installFailed ? retryUpdate() : installUpdate())}
          >
            {update.installFailed ? 'Retry' : status.install === 'inApp' ? 'Install & restart' : 'Download'}
          </button>
        ) : (
          <button
            type="button"
            style={{ ...ghostBtn, opacity: checking || installing ? 0.6 : 1 }}
            disabled={checking || installing}
            onClick={() => void checkForUpdates()}
          >
            {checking ? 'Checking…' : 'Check for updates'}
          </button>
        )}
      </div>

      {status?.available && status.notes && !installing && (
        <p style={{ fontSize: 12, color: '#938f9e', margin: '12px 0 0', whiteSpace: 'pre-wrap' }}>
          {status.notes}
        </p>
      )}

      {installing && (
        <div style={{ height: 6, borderRadius: 3, background: '#27262d', overflow: 'hidden', marginTop: 12 }}>
          <div style={{
            height: '100%', background: '#b197fc', borderRadius: 3,
            width: progress?.total ? `${Math.min(100, (progress.downloaded / progress.total) * 100)}%` : '35%',
            transition: 'width 0.2s ease',
          }} />
        </div>
      )}

      <label style={{
        display: 'flex', alignItems: 'center', gap: 8, marginTop: 14, paddingTop: 12,
        borderTop: '1px solid #27262d', fontSize: 13, color: '#c4c1cc', cursor: 'pointer',
      }}>
        <input
          type="checkbox"
          checked={autoCheck}
          onChange={(e) => {
            setAuto(e.target.checked);
            setAutoCheck(e.target.checked);
          }}
          style={{ accentColor: '#b197fc' }}
        />
        Check for updates automatically
      </label>
    </div>
  );
}

/** A foldable list in the widget card: commands, or one room's lights. */
function Group({ id, title, count, open, onToggle, children }: {
  id: string;
  title: string;
  count: number;
  open: Set<string>;
  onToggle: (id: string) => void;
  children: React.ReactNode;
}) {
  const isOpen = open.has(id);
  return (
    <div style={{ marginTop: 10 }}>
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => onToggle(id)}
        style={{
          ...labelStyle, marginBottom: 0, width: '100%', display: 'flex', alignItems: 'center', gap: 8,
          background: 'none', border: 'none', padding: '6px 0', cursor: 'pointer', fontFamily: 'inherit',
          textAlign: 'left',
        }}
      >
        <span style={{
          display: 'inline-block', width: 10, color: '#938f9e',
          transform: isOpen ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s ease',
        }}>›</span>
        <span style={{ flex: 1 }}>{title.toUpperCase()}</span>
        <span style={{ color: '#6a6775', fontWeight: 500 }}>{count}</span>
      </button>
      {isOpen && children}
    </div>
  );
}

/** Android only: which lights and commands the home-screen widget shows, in its order. */
function WidgetCard() {
  const { user } = useGetUser();
  const [rooms, setRooms] = useState<Template[]>([]);
  const [dashboards, setDashboards] = useState<Record<string, DeviceDashboard>>({});
  const [roomDevices, setRoomDevices] = useState<Record<string, Awaited<ReturnType<typeof listDevices>>>>({});
  const [commands, setCommands] = useState<Command[]>([]);
  const [picked, setPicked] = useState<WidgetLight[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<WidgetStatus>({ placed: false, canPin: false });
  // The launcher's dialog is outside the app: look again when the app comes back.
  useEffect(() => {
    const check = () => { void widgetStatus().then(setStatus); };
    check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);
  // Groups start folded, so the picked tiles stay in view above them.
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setOpen(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  useEffect(() => {
    if (!user) return;
    let live = true;
    Promise.all([listTemplates(), listDevices(), loadWidgetLights(), listCommands().catch(() => [] as Command[])])
      .then(async ([tmpls, devices, saved, cmds]) => {
        const sorted = sortRoomDevices(devices);
        const byRoom: Record<string, typeof sorted> = {};
        sorted.forEach(d => { if (d.template_id) (byRoom[d.template_id] ??= []).push(d); });
        const boards: Record<string, DeviceDashboard> = {};
        const results = await Promise.allSettled(sorted.map(d => getDeviceDashboard(d.id)));
        results.forEach(r => {
          const tid = r.status === 'fulfilled' ? r.value.device.template_id : null;
          if (r.status === 'fulfilled' && tid && !boards[tid]) boards[tid] = r.value;
        });
        if (!live) return;
        setRooms(tmpls);
        setRoomDevices(byRoom);
        setDashboards(boards);
        setCommands(cmds);
        setPicked(saved);
      })
      .catch(() => { if (live) setError("Couldn't load your lights."); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [user]);

  const fullCatalog = useMemo(() => buildCatalog(rooms, dashboards, roomDevices), [rooms, dashboards, roomDevices]);
  // Each room's tiles: its lights, then its gauges and sensors.
  const roomTiles = useMemo(() => rooms
    .map(room => {
      const lights = fullCatalog.find(r => r.roomId === room.id)?.devices.filter(isWidgetLight).map(toWidgetLight) ?? [];
      const readings = (dashboards[room.id]?.components ?? [])
        .filter(isWidgetReading)
        .sort((a, b) => (a.grid_y !== b.grid_y ? a.grid_y - b.grid_y : a.grid_x - b.grid_x))
        .map(c => toWidgetReading(c, room.name));
      return { roomId: room.id, roomName: room.name, tiles: [...lights, ...readings] };
    })
    .filter(r => r.tiles.length > 0), [rooms, dashboards, fullCatalog]);
  const devicesByKey = useMemo(() => flattenCatalog(fullCatalog), [fullCatalog]);

  // Names, rooms, devices and commands change in the app; the widget gets the fresh ones.
  useEffect(() => {
    if (loading || picked.length === 0) return;
    const current = new Map<string, WidgetLight>([
      ...roomTiles.flatMap(r => r.tiles).map(t => [t.id, t] as const),
      ...commands.map(c => [c.id, toWidgetCommand(c, devicesByKey)] as const),
    ]);
    const fresh = picked.map(p => current.get(p.id) ?? p);
    if (JSON.stringify(fresh) !== JSON.stringify(picked)) void update(fresh);
  }, [loading, roomTiles, commands, devicesByKey]);

  const update = async (next: WidgetLight[]) => {
    setPicked(next);
    try {
      await saveWidgetLights(next);
      setError('');
    } catch {
      setError("Couldn't save. Try again.");
    }
  };

  const pickedIds = new Set(picked.map(p => p.id));
  const full = picked.length >= WIDGET_MAX_LIGHTS;
  const move = (i: number, by: number) => {
    const next = [...picked];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item);
    void update(next);
  };

  const row: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 10, padding: '9px 0', borderTop: '1px solid #27262d',
  };
  const iconBtn: React.CSSProperties = { ...ghostBtn, padding: '4px 9px' };

  return (
    <div style={card}>
      <span style={{ fontSize: 14, fontWeight: 600, color: '#fff' }}>Home-screen widget</span>
      <p style={{ fontSize: 12, margin: '3px 0 12px', color: '#6a6775' }}>
        Pick up to {WIDGET_MAX_LIGHTS} lights, commands and gauges to use from your home screen. At home lights switch
        over your Wi-Fi; anywhere else, through the cloud. Gauges update about every 30 minutes, or when you tap them.
        {!status.canPin && ' Add the widget by long-pressing your home screen and choosing Widgets → Nexora.'}
      </p>
      {status.canPin && !status.placed && (
        <button type="button" style={{ ...primaryBtn, marginBottom: 12 }} onClick={() => void requestWidgetPin()}>
          Add to home screen
        </button>
      )}

      {loading ? (
        <p style={{ fontSize: 12, color: '#6a6775', margin: 0 }}>Loading your lights…</p>
      ) : (
        <>
          {picked.map((p, i) => (
            <div key={p.id} style={row}>
              <span style={{ width: 18, fontSize: 12, fontWeight: 600, color: '#b197fc' }}>{i + 1}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, color: '#e6e4ec' }}>{p.name}</div>
                <div style={{ fontSize: 11, color: '#6a6775' }}>{p.type === 'command' ? 'Command' : p.room}</div>
              </div>
              <button type="button" style={{ ...iconBtn, opacity: i === 0 ? 0.4 : 1 }} disabled={i === 0}
                aria-label={`Move ${p.name} up`} onClick={() => move(i, -1)}>↑</button>
              <button type="button" style={iconBtn} aria-label={`Remove ${p.name}`}
                onClick={() => void update(picked.filter(x => x.id !== p.id))}>✕</button>
            </div>
          ))}
          {picked.length === 0 && (
            <p style={{ fontSize: 12, color: '#938f9e', margin: '0 0 8px' }}>No lights on the widget yet.</p>
          )}

          {(() => {
            const leftCommands = commands.filter(c => !pickedIds.has(c.id));
            return leftCommands.length > 0 && (
              <Group id="commands" title="Commands" count={leftCommands.length} open={open} onToggle={toggle}>
                {leftCommands.map(c => (
                  <div key={c.id} style={row}>
                    <CommandGlyph icon={c.icon} size={16} color={c.color} />
                    <span style={{ flex: 1, fontSize: 13, color: '#c4c1cc' }}>{c.name}</span>
                    <button type="button" style={{ ...ghostBtn, opacity: full ? 0.5 : 1 }} disabled={full}
                      onClick={() => void update([...picked, toWidgetCommand(c, devicesByKey)])}>
                      Add
                    </button>
                  </div>
                ))}
              </Group>
            );
          })()}
          {roomTiles.length === 0 ? (
            <p style={{ fontSize: 12, color: '#6a6775', margin: '12px 0 0' }}>
              No lights or gauges yet. Add one to a room first.
            </p>
          ) : roomTiles.map(r => {
            const left = r.tiles.filter(t => !pickedIds.has(t.id));
            if (left.length === 0) return null;
            return (
              <Group key={r.roomId} id={r.roomId} title={r.roomName} count={left.length} open={open} onToggle={toggle}>
                {left.map(t => (
                  <div key={t.id} style={row}>
                    <span style={{ flex: 1, fontSize: 13, color: '#c4c1cc' }}>{t.name}</span>
                    {(t.kind === 'gauge' || t.kind === 'sensor') && (
                      <span style={{ fontSize: 11, color: '#6a6775' }}>Gauge</span>
                    )}
                    <button type="button" style={{ ...ghostBtn, opacity: full ? 0.5 : 1 }} disabled={full}
                      onClick={() => void update([...picked, t])}>
                      Add
                    </button>
                  </div>
                ))}
              </Group>
            );
          })}
          {full && (
            <p style={{ fontSize: 12, color: '#938f9e', margin: '10px 0 0' }}>
              The widget is full. Remove one to add another.
            </p>
          )}
        </>
      )}
      {error && <p style={{ fontSize: 12, color: '#f08a7a', margin: '10px 0 0' }}>{error}</p>}
    </div>
  );
}

export default function SettingsPage() {
  const isWide = useIsWide();
  const [showWidget, setShowWidget] = useState(false);
  useEffect(() => { setShowWidget(widgetSupported()); }, []);

  return (
    <div
      style={{
        background: '#151419', width: '100%',
        ...(isWide
          ? { minHeight: '100dvh' }
          : { height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
      }}
    >
      {isWide && <NavBar />}

      <div style={{ flex: 1, overflowY: isWide ? undefined : 'auto' }}>
        <div style={{
          maxWidth: 700,
          margin: '0 auto',
          padding: isWide
            ? '28px 24px 48px'
            : 'calc(26px + env(safe-area-inset-top, 0px)) 16px calc(28px + env(safe-area-inset-bottom, 0px))',
        }}>
          <div style={{ marginBottom: 24 }}>
            <h1 style={{ fontSize: isWide ? 22 : 19, fontWeight: 600, color: '#fff', margin: '0 0 4px' }}>Settings</h1>
          </div>

          {showWidget && (
            <>
              <p style={labelStyle}>HOME SCREEN</p>
              <div style={{ marginBottom: 24 }}><WidgetCard /></div>
            </>
          )}

          <p style={labelStyle}>APP</p>
          <UpdatesCard />
        </div>
      </div>

      {!isWide && <MobileTabBar />}
    </div>
  );
}
