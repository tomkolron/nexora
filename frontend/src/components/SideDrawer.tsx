'use client';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';

const NAV_ITEMS = [
  { href: '/commands', label: 'Commands' },
  { href: '/devices', label: 'Devices' },
  { href: '/integrations', label: 'Integrations' },
];

export function HamburgerIcon({ color = '#9aa1ad' }: { color?: string }) {
  return (
    <svg width={18} height={14} viewBox="0 0 18 14" fill="none" aria-hidden>
      <rect x={0} y={0}    width={18} height={2} rx={1} fill={color} />
      <rect x={0} y={6}    width={18} height={2} rx={1} fill={color} />
      <rect x={0} y={12}   width={18} height={2} rx={1} fill={color} />
    </svg>
  );
}

export default function SideDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pathname = usePathname();
  return (
    <>
      <div
        onClick={onClose}
        style={{
          position: 'fixed', inset: 0, zIndex: 100,
          background: 'rgba(8,9,12,0.55)',
          opacity: open ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
          transition: 'opacity 0.2s ease',
        }}
      />
      <div style={{
        position: 'fixed', top: 0, right: 0, bottom: 0, zIndex: 101,
        width: 230,
        background: '#12141a', borderLeft: '2px solid #21242c',
        display: 'flex', flexDirection: 'column',
        transform: open ? 'translateX(0)' : 'translateX(100%)',
        transition: 'transform 0.22s cubic-bezier(0.4,0,0.2,1)',
      }}>
        <div style={{
          padding: '17px 18px 14px',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          borderBottom: '2px solid #21242c', flexShrink: 0,
        }}>
          <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.12em', color: '#565e6c', textTransform: 'uppercase' }}>
            More
          </span>
          <button
            onClick={onClose}
            aria-label="Close menu"
            style={{ background: 'none', border: 'none', color: '#6f7787', cursor: 'pointer', fontSize: 17, lineHeight: 1, padding: '2px 4px', fontFamily: 'inherit' }}
          >✕</button>
        </div>
        <nav style={{ flex: 1, padding: '8px 0' }}>
          {NAV_ITEMS.map(item => {
            const active = pathname.startsWith(item.href);
            return (
              <NextLink
                key={item.href}
                href={item.href}
                onClick={onClose}
                style={{
                  display: 'block', padding: '13px 20px',
                  fontSize: 15, fontWeight: active ? 800 : 700,
                  color: active ? '#a78bfa' : '#c6cad4',
                  textDecoration: 'none',
                  borderLeft: `3px solid ${active ? '#a78bfa' : 'transparent'}`,
                  background: active ? 'rgba(167,139,250,0.08)' : 'transparent',
                }}
              >
                {item.label}
              </NextLink>
            );
          })}
        </nav>
      </div>
    </>
  );
}
