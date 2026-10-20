'use client';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import AutomationsView from '@nexora/ui/components/AutomationsView';
import { useIsWide } from '@/hooks/useIsWide';
import { useGetUser } from '@/lib/api';

export default function AutomationsPage() {
  const { user, isLoading } = useGetUser();
  const isWide = useIsWide();

  if (isLoading || !user) {
    return (
      <div style={{ background: '#0e0f13', minHeight: '100dvh' }}>
        <NavBar />
        <div style={{ padding: 24, color: '#6f7787' }}>{isLoading ? 'Loading…' : null}</div>
      </div>
    );
  }

  return isWide ? (
    <div style={{ background: '#0e0f13', minHeight: '100dvh' }}>
      <NavBar />
      <div style={{ padding: 24 }}>
        <AutomationsView />
      </div>
    </div>
  ) : (
    <div style={{ background: '#0e0f13', height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div style={{
        flex: 1, overflowY: 'auto',
        padding: 'calc(20px + env(safe-area-inset-top, 0px)) 14px calc(18px + env(safe-area-inset-bottom, 0px))',
      }}>
        <AutomationsView />
      </div>
      <MobileTabBar />
    </div>
  );
}
