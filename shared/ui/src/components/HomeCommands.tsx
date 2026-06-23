'use client';
import { Reorder, useDragControls } from 'framer-motion';
import { Command } from '@/lib/commands';
import { CommandGlyph } from '@/components/CommandIcons';

type Props = {
  commands: Command[]; // already filtered to show_on_home
  layout: 'wide' | 'narrow';
  appliedId: string | null;
  onRun: (cmd: Command) => void;
};

function GripIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden style={{ display: 'block' }}>
      <g fill="#6f7787">
        {[4, 8, 12].map(y => (
          <g key={y}>
            <circle cx={6} cy={y} r={1.4} />
            <circle cx={10} cy={y} r={1.4} />
          </g>
        ))}
      </g>
    </svg>
  );
}

export default function HomeCommands({ commands, layout, appliedId, onRun }: Props) {
  const controls = useDragControls();
  if (commands.length === 0) return null;
  const isWide = layout === 'wide';

  return (
    <Reorder.Item
      value="commands"
      dragListener={false}
      dragControls={controls}
      as="div"
      style={{ marginBottom: isWide ? 22 : 18, listStyle: 'none' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: isWide ? 9 : 8, marginBottom: isWide ? 12 : 10 }}>
        {/* Drag handle — only this starts a reorder, so command buttons stay tappable. */}
        <span
          onPointerDown={(e) => controls.start(e)}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'grab', touchAction: 'none', padding: 2, marginLeft: -2, flexShrink: 0,
          }}
          aria-label="Drag to reorder custom commands"
        >
          <GripIcon />
        </span>
        <span style={{ fontSize: isWide ? 16 : 15, fontWeight: 800, color: '#ffffff' }}>Custom commands</span>
      </div>

      <div style={isWide
        ? {
            display: 'grid',
            gap: 12,
            gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
          }
        : {
            display: 'grid',
            gap: 10,
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          }}>
        {commands.map(cmd => {
          const applied = appliedId === cmd.id;
          return (
            <button
              key={cmd.id}
              onClick={() => onRun(cmd)}
              style={{
                display: 'flex', alignItems: 'center', gap: 12, width: '100%', textAlign: 'left',
                padding: isWide ? '13px 15px' : '12px 13px', borderRadius: 14, cursor: 'pointer',
                fontFamily: 'inherit', background: applied ? 'rgba(52,210,123,0.12)' : '#15171d',
                border: `2px solid ${applied ? '#34d27b' : '#2c313c'}`,
                transition: 'background 0.15s ease, border-color 0.15s ease',
              }}
            >
              <span style={{
                width: 40, height: 40, borderRadius: 12, background: cmd.color, flexShrink: 0,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <CommandGlyph icon={cmd.icon} size={20} color="#16181f" />
              </span>
              <span style={{
                flex: 1, minWidth: 0, fontSize: 15, fontWeight: 700, color: '#e8eaf0',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}>{cmd.name}</span>
              {applied && <span style={{ fontSize: 13, fontWeight: 800, color: '#34d27b', flexShrink: 0 }}>✓</span>}
            </button>
          );
        })}
      </div>
    </Reorder.Item>
  );
}
