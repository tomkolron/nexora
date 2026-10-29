'use client';
// What a member or guest of a shared home may use: per room "Can use",
// "View only" or "Hidden", and per device an override of its room's setting
// (e.g. a kid's room hidden except for the night light). See lib/home.

import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  type IntegrationDevice, type ManagedDevice, type Template, listAllIntegrationDevices, listDevices, listTemplates,
} from '@/lib/api';
import { type AccessKind, type AccessLevel, type AccessRule, LEVEL_LABEL } from '../lib/home';
import { C, Choice, Note } from './AutomationUI';
import { FONT, T } from '../tokens';

type DeviceChoice = AccessLevel | 'room';
const LEVELS: AccessLevel[] = ['control', 'view', 'none'];

type Layout = { rooms: Template[]; devices: ManagedDevice[]; integrationDevices: IntegrationDevice[] };

/** Replaces one subject's rule; `undefined` removes it (back to the default). */
export function withRule(rules: AccessRule[], kind: AccessKind, id: string, level: AccessLevel | undefined): AccessRule[] {
  const rest = rules.filter(r => !(r.kind === kind && r.id === id));
  return level ? [...rest, { kind, id, level }] : rest;
}

export default function AccessEditor({ value, onChange }: {
  value: AccessRule[];
  onChange: (rules: AccessRule[]) => void;
}) {
  const [layout, setLayout] = useState<Layout | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([listTemplates(), listDevices(), listAllIntegrationDevices().catch(() => [])])
      .then(([rooms, devices, integrationDevices]) => { if (live) setLayout({ rooms, devices, integrationDevices }); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);

  if (failed) return <Note tone="error">Couldn’t load the rooms. Check your connection and try again.</Note>;
  if (!layout) return <div style={{ color: C.faint, fontSize: 13 }}>Loading rooms…</div>;
  if (layout.rooms.length === 0) return <Note>There are no rooms yet, so there’s nothing to limit.</Note>;

  const ruleOf = (kind: AccessKind, id: string) => value.find(r => r.kind === kind && r.id === id)?.level;
  const roomLevel = (id: string): AccessLevel => ruleOf('room', id) ?? 'control';

  const deviceRow = (kind: AccessKind, id: string, name: string, roomId: string) => {
    const own = ruleOf(kind, id);
    const current: DeviceChoice = own ?? 'room';
    return (
      <div key={`${kind}:${id}`} style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 0', borderTop: `1px solid ${T.hairline}` }}>
        <span style={{ fontSize: 13.5, fontWeight: 500, color: T.text2 }}>{name}</span>
        <Choice<DeviceChoice>
          size="sm"
          value={current}
          onChange={v => onChange(withRule(value, kind, id, v === 'room' ? undefined : v))}
          options={[
            { value: 'room', label: `Like the room (${LEVEL_LABEL[roomLevel(roomId)].toLowerCase()})` },
            ...LEVELS.map(l => ({ value: l as DeviceChoice, label: LEVEL_LABEL[l] })),
          ]}
        />
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {layout.rooms.map(room => {
        const devices = layout.devices.filter(d => d.template_id === room.id);
        const ints = layout.integrationDevices.filter(d => d.room_id === room.id);
        const overrides = [...devices.map(d => ruleOf('device', d.id)), ...ints.map(d => ruleOf('integration_device', d.id))]
          .filter(Boolean).length;
        const expanded = open === room.id;
        return (
          <div key={room.id} style={{ border: `1px solid ${C.border}`, borderRadius: 14, background: C.raised, padding: '12px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600, color: T.text }}>{room.name}</span>
              {overrides > 0 && (
                <span style={{ fontFamily: FONT.mono, fontSize: 11, color: T.muted }}>
                  {overrides} device{overrides === 1 ? '' : 's'} set separately
                </span>
              )}
            </div>
            <Choice<AccessLevel>
              size="sm"
              value={roomLevel(room.id)}
              onChange={v => onChange(withRule(value, 'room', room.id, v === 'control' ? undefined : v))}
              options={LEVELS.map(l => ({ value: l, label: LEVEL_LABEL[l] }))}
            />
            {devices.length + ints.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setOpen(expanded ? null : room.id)}
                  aria-expanded={expanded}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6, marginTop: 10, padding: 0, border: 'none', background: 'none',
                    color: T.muted, fontSize: 13, fontWeight: 500, fontFamily: 'inherit', cursor: 'pointer',
                  }}
                >
                  <ChevronDown size={15} style={{ transform: expanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease' }} aria-hidden />
                  Set devices separately
                </button>
                {expanded && (
                  <div style={{ marginTop: 6 }}>
                    {devices.map(d => deviceRow('device', d.id, d.name, room.id))}
                    {ints.map(d => deviceRow('integration_device', d.id, d.name, room.id))}
                  </div>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
