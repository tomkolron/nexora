'use client';
import { useEffect, useMemo, useState } from 'react';
import { Button, Sheet } from '@nexora/ui/components/AutomationUI';
import {
  DeviceDashboard, ManagedDevice, getDeviceDashboard, listDevices, listTemplates, sortRoomDevices, Template, useGetUser,
} from '@/lib/api';
import { buildCatalog, CatalogDevice, Command, flattenCatalog, listCommands } from '@/lib/commands';
import { CommandGlyph } from '@/components/CommandIcons';
import {
  WIDGET_MAX_LIGHTS, WidgetLight, isWidgetLight, isWidgetReading, loadWidgetLights, requestWidgetPin,
  saveWidgetLights, starterTiles, toWidgetCommand, toWidgetLight, toWidgetReading,
} from '@/lib/homeWidget';

export type WidgetCatalog = {
  loading: boolean;
  error: string;
  commands: Command[];
  /** Each room's tiles: its lights, then its gauges and sensors. */
  roomTiles: { roomId: string; roomName: string; tiles: WidgetLight[] }[];
  /** Every controllable device by catalog key, for turning commands into tiles. */
  devicesByKey: Record<string, CatalogDevice>;
  /** The tiles on the widget now. */
  saved: WidgetLight[];
};

/** Everything the widget can show, and what it shows now. */
export function useWidgetCatalog(): WidgetCatalog {
  const { user } = useGetUser();
  const [rooms, setRooms] = useState<Template[]>([]);
  const [dashboards, setDashboards] = useState<Record<string, DeviceDashboard>>({});
  const [roomDevices, setRoomDevices] = useState<Record<string, ManagedDevice[]>>({});
  const [commands, setCommands] = useState<Command[]>([]);
  const [saved, setSaved] = useState<WidgetLight[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!user) return;
    let live = true;
    Promise.all([listTemplates(), listDevices(), loadWidgetLights(), listCommands().catch(() => [] as Command[])])
      .then(async ([tmpls, devices, tiles, cmds]) => {
        const sorted = sortRoomDevices(devices);
        const byRoom: Record<string, ManagedDevice[]> = {};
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
        setSaved(tiles);
      })
      .catch(() => { if (live) setError("Couldn't load your lights."); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [user]);

  const fullCatalog = useMemo(() => buildCatalog(rooms, dashboards, roomDevices), [rooms, dashboards, roomDevices]);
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

  return { loading, error, commands, roomTiles, devicesByKey, saved };
}

/**
 * `tiles` with each one's current name, room and device. Names change in the
 * app; ones no longer in the catalog stay as they were (the widget's own
 * refresh drops what's gone).
 */
export function freshTiles(tiles: WidgetLight[], catalog: WidgetCatalog): WidgetLight[] {
  const current = new Map<string, WidgetLight>([
    ...catalog.roomTiles.flatMap(r => r.tiles).map(t => [t.id, t] as const),
    ...catalog.commands.map(c => [c.id, toWidgetCommand(c, catalog.devicesByKey)] as const),
  ]);
  return tiles.map(t => current.get(t.id) ?? t);
}

const labelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', color: '#6a6775', display: 'block',
};

const ghostBtn: React.CSSProperties = {
  background: '#25242b', border: '1px solid #2d2c33', borderRadius: 8,
  padding: '7px 14px', fontSize: 12, fontWeight: 600, color: '#c4c1cc',
  cursor: 'pointer', fontFamily: 'inherit',
};

const row: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 10, padding: '9px 0', borderTop: '1px solid #27262d',
};

/** A foldable list: commands, or one room's lights and gauges. */
function Group({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  // Folded at first, so the picked tiles stay in view above the groups.
  const [open, setOpen] = useState(false);
  return (
    <div style={{ marginTop: 10 }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        style={{
          ...labelStyle, width: '100%', display: 'flex', alignItems: 'center', gap: 8,
          background: 'none', border: 'none', padding: '6px 0', cursor: 'pointer', fontFamily: 'inherit',
          textAlign: 'left',
        }}
      >
        <span style={{
          display: 'inline-block', width: 10, color: '#938f9e',
          transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s ease',
        }}>›</span>
        <span style={{ flex: 1 }}>{title.toUpperCase()}</span>
        <span style={{ color: '#6a6775', fontWeight: 500 }}>{count}</span>
      </button>
      {open && children}
    </div>
  );
}

/**
 * The widget's tiles in order (move up, remove), then everything that can be
 * added: commands first, then each room's lights and gauges, in foldable
 * groups. Stateless: `value` in, `onChange` out.
 */
export function WidgetPicker({ catalog, value, onChange }: {
  catalog: WidgetCatalog;
  value: WidgetLight[];
  onChange: (next: WidgetLight[]) => void;
}) {
  const { commands, roomTiles, devicesByKey } = catalog;
  const pickedIds = new Set(value.map(p => p.id));
  const full = value.length >= WIDGET_MAX_LIGHTS;
  const add = (tile: WidgetLight) => { if (!full) onChange([...value, tile]); };
  const move = (i: number, by: number) => {
    const next = [...value];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item);
    onChange(next);
  };
  const iconBtn: React.CSSProperties = { ...ghostBtn, padding: '4px 9px' };
  const addBtn = (tile: WidgetLight) => (
    <button type="button" style={{ ...ghostBtn, opacity: full ? 0.5 : 1 }} disabled={full} onClick={() => add(tile)}>
      Add
    </button>
  );
  const leftCommands = commands.filter(c => !pickedIds.has(c.id));

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', marginBottom: 2 }}>
        <span style={{ ...labelStyle, flex: 1 }}>ON THE WIDGET</span>
        <span style={{ fontSize: 11, color: full ? '#b197fc' : '#6a6775' }}>{value.length} of {WIDGET_MAX_LIGHTS}</span>
      </div>
      {value.map((p, i) => (
        <div key={p.id} style={row}>
          <span style={{ width: 18, fontSize: 12, fontWeight: 600, color: '#b197fc' }}>{i + 1}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, color: '#e6e4ec' }}>{p.name}</div>
            <div style={{ fontSize: 11, color: '#6a6775' }}>{p.type === 'command' ? 'Command' : p.room}</div>
          </div>
          <button type="button" style={{ ...iconBtn, opacity: i === 0 ? 0.4 : 1 }} disabled={i === 0}
            aria-label={`Move ${p.name} up`} onClick={() => move(i, -1)}>↑</button>
          <button type="button" style={iconBtn} aria-label={`Remove ${p.name}`}
            onClick={() => onChange(value.filter(x => x.id !== p.id))}>✕</button>
        </div>
      ))}
      {value.length === 0 && (
        <p style={{ fontSize: 12, color: '#938f9e', margin: '6px 0 8px' }}>Nothing on the widget yet. Add some below.</p>
      )}

      {leftCommands.length > 0 && (
        <Group title="Commands" count={leftCommands.length}>
          {leftCommands.map(c => (
            <div key={c.id} style={row}>
              <CommandGlyph icon={c.icon} size={16} color={c.color} />
              <span style={{ flex: 1, fontSize: 13, color: '#c4c1cc' }}>{c.name}</span>
              {addBtn(toWidgetCommand(c, devicesByKey))}
            </div>
          ))}
        </Group>
      )}
      {roomTiles.length === 0 ? (
        <p style={{ fontSize: 12, color: '#6a6775', margin: '12px 0 0' }}>
          No lights or gauges yet. Add one to a room first.
        </p>
      ) : roomTiles.map(r => {
        const left = r.tiles.filter(t => !pickedIds.has(t.id));
        if (left.length === 0) return null;
        return (
          <Group key={r.roomId} title={r.roomName} count={left.length}>
            {left.map(t => (
              <div key={t.id} style={row}>
                <span style={{ flex: 1, fontSize: 13, color: '#c4c1cc' }}>{t.name}</span>
                {(t.kind === 'gauge' || t.kind === 'sensor') && (
                  <span style={{ fontSize: 11, color: '#6a6775' }}>Gauge</span>
                )}
                {addBtn(t)}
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
    </div>
  );
}

/**
 * "Add to home screen": pick the widget's tiles first, then ask the launcher
 * to place it. Starts from what the widget already shows, or, the first
 * time, from the home's commands and lights. Nothing is saved until the
 * user confirms.
 */
export function WidgetSetupSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const catalog = useWidgetCatalog();
  const [draft, setDraft] = useState<WidgetLight[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Each time it opens: start from the widget as it is, or a suggestion.
  useEffect(() => {
    if (!open || catalog.loading) return;
    setDraft(catalog.saved.length > 0
      ? freshTiles(catalog.saved, catalog)
      : starterTiles(catalog.commands, catalog.devicesByKey));
    setError('');
    // Only on opening (or once loaded): re-seeding on later changes would undo picks.
  }, [open, catalog.loading]);

  const add = async () => {
    if (!draft || draft.length === 0) return;
    setBusy(true);
    try {
      await saveWidgetLights(draft);
      await requestWidgetPin();
      onClose();
    } catch {
      setError("Couldn't set up the widget. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const count = draft?.length ?? 0;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Set up your widget"
      subtitle={`Choose up to ${WIDGET_MAX_LIGHTS} lights, commands and gauges. You can change them later in Settings.`}
      maxWidth={460}
      footer={
        <div style={{ display: 'flex', gap: 9 }}>
          <Button onClick={onClose}>Cancel</Button>
          <div style={{ flex: 1 }}>
            <Button kind="primary" full onClick={add} disabled={busy || count === 0}>
              {busy ? 'Adding…' : 'Add to home screen'}
            </Button>
          </div>
        </div>
      }
    >
      {catalog.loading || !draft ? (
        <p style={{ fontSize: 13, color: '#6a6775', margin: 0 }}>Loading your lights…</p>
      ) : (
        <WidgetPicker catalog={catalog} value={draft} onChange={setDraft} />
      )}
      {(error || catalog.error) && (
        <p style={{ fontSize: 12, color: '#f08a7a', margin: '10px 0 0' }}>{error || catalog.error}</p>
      )}
    </Sheet>
  );
}
