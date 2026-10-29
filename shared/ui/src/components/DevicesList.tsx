'use client';
// The ESP32 controllers on the Devices page: a table when the column is wide
// enough (device, status, signal, firmware, uptime), stacked cards below that.
// Each row has an update button (the device's code tab) and a ⋯ menu.

import NextLink from 'next/link';
import { WifiOff } from 'lucide-react';
import { ManagedDevice, Template } from '@/lib/api';
import { DEVICE_STATUS_LABEL, type DeviceStatus } from '@/lib/otaState';
import { formatUptime, signalBars, type HealthDevice } from '../lib/health';
import { HomeMenu, type MenuItem } from './HomeMenu';
import { IconButton, MoreIcon, UpdateIcon } from './IconButton';
import { usePopover } from '../lib/homeUi';
import { FONT, T } from '../tokens';

const COLUMNS = '1.5fr 1fr 1fr 1fr 0.8fr 96px';

/** First 8 + "…" + last 4: never a full UUID in a list. */
export function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

const STATUS_COLOR: Record<DeviceStatus, string> = {
  online: T.online, connecting: T.reconnecting, updating: T.warn, offline: T.faint,
};

function StatusLabel({ status }: { status: DeviceStatus }) {
  const c = STATUS_COLOR[status];
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 500, color: status === 'offline' ? T.muted : c, whiteSpace: 'nowrap' }}>
      <span className={status === 'connecting' ? 'nx-pulse' : undefined} style={{
        width: 7, height: 7, borderRadius: '50%', background: c, flexShrink: 0,
        boxShadow: status === 'online' ? `0 0 8px ${c}` : 'none',
      }} />
      {DEVICE_STATUS_LABEL[status]}
    </span>
  );
}

// The Wi-Fi glyph's dot and arcs, smallest first (Lucide's "wifi" paths).
const WIFI_PARTS = ['M12 20h.01', 'M8.5 16.429a5 5 0 0 1 7 0', 'M5 12.859a10 10 0 0 1 14 0', 'M2 8.82a15 15 0 0 1 20 0'];

/** Wi-Fi strength as the Wi-Fi icon: the arcs light up with the signal; crossed out with no reading. */
function Signal({ rssi }: { rssi: number | null }) {
  const bars = signalBars(rssi);
  const color = bars === null ? T.faint : bars >= 3 ? T.online : bars === 2 ? T.text2 : T.warn;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }} title={rssi === null ? 'No signal reading' : `${rssi} dBm`}>
      {bars === null ? <WifiOff size={16} strokeWidth={1.9} color={T.faint} aria-hidden /> : (
        <svg width={16} height={16} viewBox="0 0 24 24" fill="none" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          {WIFI_PARTS.map((d, i) => <path key={d} d={d} stroke={i < Math.max(1, bars) ? color : T.borderStrong} />)}
        </svg>
      )}
      <span style={{ fontFamily: FONT.mono, fontSize: 12.5, color: T.text2 }}>{rssi === null ? '—' : `−${Math.abs(rssi)} dBm`}</span>
    </span>
  );
}

export type DeviceRow = {
  device: ManagedDevice;
  status: DeviceStatus;
  health?: HealthDevice;
  /** Shown when its health needs a look, e.g. "Weak Wi-Fi". */
  attention?: boolean;
};

function Actions({ row, menu, wide }: { row: DeviceRow; menu: MenuItem[]; wide: boolean }) {
  const [open, setOpen] = usePopover(`device:${row.device.id}`);
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 0, position: 'relative' }}>
      <IconButton icon={UpdateIcon} label={`Update ${row.device.name}`} size={32} href={`/devices/view?id=${row.device.id}&tab=code`} />
      <IconButton icon={MoreIcon} label={`${row.device.name} actions`} size={32} pressed={open} onClick={() => setOpen(!open)} />
      <HomeMenu open={open} onClose={() => setOpen(false)} items={menu} wide={wide} title={wide ? undefined : row.device.name} />
    </div>
  );
}

export default function DevicesList({ rows, rooms, table, wide, menuFor }: {
  rows: DeviceRow[];
  rooms: Template[];
  /** Room for the table's columns. */
  table: boolean;
  /** Wide layout (menus as popovers). */
  wide: boolean;
  menuFor: (d: ManagedDevice) => MenuItem[];
}) {
  const roomName = (id: string | null) => (id ? rooms.find(r => r.id === id)?.name ?? null : null);
  const sub = (d: ManagedDevice) => {
    const room = roomName(d.template_id);
    return (
      <span style={{ fontFamily: FONT.mono, fontSize: 11, color: T.faint, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={d.id}>
        {room ?? <span style={{ color: T.warn }}>Unassigned</span>} · {shortId(d.id)}
      </span>
    );
  };
  const name = (d: ManagedDevice) => (
    <NextLink href={`/devices/view?id=${d.id}`} style={{
      fontSize: 15, fontWeight: 600, color: T.text, textDecoration: 'none',
      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
    }}>{d.name}</NextLink>
  );
  const vitals = (r: DeviceRow) => {
    const online = r.status === 'online';
    return {
      rssi: online ? r.health?.rssi ?? null : null,
      fw: r.health?.fw_version ?? '—',
      up: online ? formatUptime(r.health?.uptime_s ?? null) : '—',
    };
  };

  if (table) {
    const cell: React.CSSProperties = { minWidth: 0, display: 'flex', alignItems: 'center' };
    return (
      <div role="table" style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 16 }}>
        <div role="row" style={{ display: 'grid', gridTemplateColumns: COLUMNS, gap: 16, padding: '12px 20px', borderBottom: `1px solid ${T.hairline}` }}>
          {['Device', 'Status', 'Signal', 'Firmware', 'Uptime', ''].map((h, i) => (
            <span key={i} role="columnheader" style={{ fontSize: 12, fontWeight: 500, color: T.faint }}>{h}</span>
          ))}
        </div>
        {rows.map((r, i) => {
          const v = vitals(r);
          return (
            <div key={r.device.id} role="row" style={{
              display: 'grid', gridTemplateColumns: COLUMNS, gap: 16, padding: '16px 20px',
              borderTop: i === 0 ? 'none' : `1px solid ${T.hairline}`,
            }}>
              <div style={{ ...cell, flexDirection: 'column', alignItems: 'flex-start', gap: 3 }}>{name(r.device)}{sub(r.device)}</div>
              <div style={cell}><StatusLabel status={r.status} /></div>
              <div style={cell}><Signal rssi={v.rssi} /></div>
              <div style={{ ...cell, fontFamily: FONT.mono, fontSize: 12.5, color: T.text2 }}>{v.fw}</div>
              <div style={{ ...cell, fontFamily: FONT.mono, fontSize: 12.5, color: T.text2 }}>{v.up}</div>
              <div style={{ ...cell, justifyContent: 'flex-end' }}><Actions row={r} menu={menuFor(r.device)} wide={wide} /></div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {rows.map(r => {
        const v = vitals(r);
        return (
          <div key={r.device.id} style={{
            background: T.surface, border: `1px solid ${T.border}`, borderRadius: 16, padding: '14px 12px 14px 16px',
            display: 'flex', alignItems: 'center', gap: 12,
          }}>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                {name(r.device)}
                <span style={{ flex: 1 }} />
                <StatusLabel status={r.status} />
              </div>
              {sub(r.device)}
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: FONT.mono, fontSize: 12, color: T.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                <Signal rssi={v.rssi} />
                <span>· {v.fw} · up {v.up}</span>
              </span>
            </div>
            <Actions row={r} menu={menuFor(r.device)} wide={wide} />
          </div>
        );
      })}
    </div>
  );
}
