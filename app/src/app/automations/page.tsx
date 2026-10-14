'use client';
import Link from 'next/link';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { useIsWide } from '@/hooks/useIsWide';

/** Entries here are automations that run on the server, not scenes you trigger. */
const AUTOMATIONS = [
  {
    href: '/automations/presence',
    name: 'Presence detection',
    summary: 'Turn lights off when you leave and on when you get back.',
  },
];

export default function AutomationsPage() {
  const isWide = useIsWide(560);

  const body = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 720, margin: '0 auto' }}>
      <div>
        <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.16em', color: '#7b8290', marginBottom: 5 }}>
          SETTINGS
        </div>
        <h2 style={{ fontSize: 21, fontWeight: 800, color: '#fff', margin: 0 }}>Automations</h2>
      </div>

      {AUTOMATIONS.map(a => (
        <Link key={a.href} href={a.href} style={{ textDecoration: 'none' }}>
          <div style={{
            background: '#15171d', border: '2px solid #2c313c', borderRadius: 16, padding: 18,
          }}>
            <div style={{ fontSize: 16, fontWeight: 800, color: '#fff' }}>{a.name}</div>
            <p style={{ fontSize: 13, color: '#6f7787', margin: '6px 0 0', lineHeight: 1.5 }}>
              {a.summary}
            </p>
          </div>
        </Link>
      ))}
    </div>
  );

  return (
    <div style={{ background: '#0f1116', minHeight: '100dvh', color: '#e6e8ee' }}>
      {isWide ? (
        <>
          <NavBar />
          <div style={{ padding: '28px 24px 40px' }}>{body}</div>
        </>
      ) : (
        <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{
            flex: 1, overflowY: 'auto',
            padding: 'calc(20px + env(safe-area-inset-top, 0px)) 14px calc(18px + env(safe-area-inset-bottom, 0px))',
          }}>{body}</div>
          <MobileTabBar />
        </div>
      )}
    </div>
  );
}
