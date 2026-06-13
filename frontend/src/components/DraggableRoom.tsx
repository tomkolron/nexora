'use client';
import { Reorder, useDragControls } from 'framer-motion';
import DeviceWidget from '@/components/DeviceWidget';
import { DeviceDashboard, Template } from '@/lib/api';

type Props = {
  room: Template;
  board: DeviceDashboard;
  layout: 'wide' | 'narrow';
  /** Device reachable — drives the status dot. */
  online: boolean;
  /** Whether widgets should accept input. */
  connected: boolean;
  getState: (deviceId: string, topicSuffix: string) => string | undefined;
  onCommand: (deviceId: string, cmdSuffix: string, value: string) => void;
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

export default function DraggableRoom({ room, board, layout, online, connected, getState, onCommand }: Props) {
  const controls = useDragControls();
  const isWide = layout === 'wide';

  const sortedComponents = [...board.components].sort((a, b) =>
    a.grid_y !== b.grid_y ? a.grid_y - b.grid_y : a.grid_x - b.grid_x
  );

  return (
    <Reorder.Item
      value={room.id}
      dragListener={false}
      dragControls={controls}
      as="div"
      style={{ marginBottom: isWide ? 22 : 18, listStyle: 'none' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: isWide ? 9 : 8, marginBottom: isWide ? 12 : 10 }}>
        {/* Drag handle — only this starts a reorder, so widgets stay tappable. */}
        <span
          onPointerDown={(e) => controls.start(e)}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'grab', touchAction: 'none', padding: 2, marginLeft: -2, flexShrink: 0,
          }}
          aria-label="Drag to reorder room"
        >
          <GripIcon />
        </span>
        <span style={{ fontSize: isWide ? 16 : 15, fontWeight: 800, color: '#ffffff' }}>{room.name}</span>
        <div style={{
          width: isWide ? 9 : 8, height: isWide ? 9 : 8, borderRadius: '50%', flexShrink: 0,
          background: online ? '#34d27b' : '#6f7787',
        }} />
      </div>

      {board.components.length === 0 ? (
        <p style={{ fontSize: isWide ? 14 : 13, color: '#6f7787', margin: 0 }}>
          {isWide ? 'No components in this room yet.' : 'No components yet.'}
        </p>
      ) : (
        <div style={{
          display: 'grid', gap: isWide ? 12 : 10,
          gridTemplateColumns: isWide ? 'repeat(auto-fit, minmax(320px, 1fr))' : 'repeat(2, 1fr)',
        }}>
          {sortedComponents.map(c => (
            <DeviceWidget
              key={c.id}
              component={c}
              state={getState(board.device.id, c.topic_suffix)}
              getState={(suffix) => getState(board.device.id, suffix)}
              connected={connected}
              onCommand={(cmd, val) => onCommand(board.device.id, cmd, val)}
              layout={layout}
            />
          ))}
        </div>
      )}
    </Reorder.Item>
  );
}
