'use client';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import HomeHealthView from '@/components/HomeHealth';
import { useIsWide } from '@/hooks/useIsWide';

export default function HealthPage() {
  const isWide = useIsWide();
  return (
    <div
      style={{
        background: '#0e0f13', width: '100%',
        ...(isWide
          ? { minHeight: '100dvh' }
          : { height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
      }}
    >
      {isWide && <NavBar />}
      <div style={{ flex: 1, overflowY: isWide ? undefined : 'auto' }}>
        <div style={{
          maxWidth: 760,
          margin: '0 auto',
          padding: isWide
            ? '28px 24px 48px'
            : 'calc(26px + env(safe-area-inset-top, 0px)) 16px calc(28px + env(safe-area-inset-bottom, 0px))',
        }}>
          <HomeHealthView isWide={isWide} />
        </div>
      </div>
      {!isWide && <MobileTabBar />}
    </div>
  );
}
