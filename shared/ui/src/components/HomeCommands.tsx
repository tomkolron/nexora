'use client';
// The Commands row on Home: one chip per command (tap runs it). The row moves
// among the rooms by its grip, like a room does.

import { Reorder, useDragControls } from 'framer-motion';
import { Check, GripVertical } from 'lucide-react';
import { Command } from '@/lib/commands';
import { CommandGlyph } from '@/components/CommandIcons';
import { alpha, FONT, T } from '../tokens';

type Props = {
  commands: Command[];
  appliedId: string | null;
  onRun: (cmd: Command) => void;
  /** Show the drag grip (off while Home is filtered to one room). */
  reorderable?: boolean;
};

export default function HomeCommands({ commands, appliedId, onRun, reorderable = true }: Props) {
  const controls = useDragControls();
  if (commands.length === 0) return null;
  return (
    <Reorder.Item
      value="commands"
      dragListener={false}
      dragControls={controls}
      as="section"
      style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 12 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        {reorderable && (
          // Only the grip starts a drag, so the chips stay tappable.
          <span
            onPointerDown={e => controls.start(e)}
            aria-label="Drag to reorder commands"
            style={{ display: 'flex', cursor: 'grab', touchAction: 'none', color: T.muted2, marginLeft: -4 }}
          >
            <GripVertical size={18} strokeWidth={1.75} aria-hidden />
          </span>
        )}
        <span style={{ fontSize: 13, fontWeight: 600, color: T.muted }}>Commands</span>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {commands.map(cmd => {
          const done = appliedId === cmd.id;
          const n = Object.keys(cmd.actions).length;
          return (
            <button
              key={cmd.id}
              type="button"
              onClick={() => onRun(cmd)}
              style={{
                display: 'flex', alignItems: 'center', gap: 12, padding: '10px 18px 10px 10px', borderRadius: 14,
                border: `1px solid ${done ? alpha(T.accent, 0.5) : T.border}`, background: T.surface,
                cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', transition: 'border-color .2s ease',
              }}
            >
              <span style={{
                width: 36, height: 36, borderRadius: 10, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: done ? T.accent : T.border, transition: 'background .2s ease',
              }}>
                {done
                  ? <Check size={18} strokeWidth={2.2} color={T.inkOnAccent} aria-hidden />
                  : <CommandGlyph icon={cmd.icon} size={18} color={T.text} />}
              </span>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 14, fontWeight: 600, color: T.text }}>{done ? 'Done' : cmd.name}</span>
                <span style={{ fontFamily: FONT.mono, fontSize: 11, color: T.muted }}>{n} device{n === 1 ? '' : 's'}</span>
              </span>
            </button>
          );
        })}
      </div>
    </Reorder.Item>
  );
}
