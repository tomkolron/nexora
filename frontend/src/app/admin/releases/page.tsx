'use client';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import MobileHeader from '@/components/MobileHeader';
import ReleasesPanel from '@nexora/ui/components/ReleasesPanel';
import { useIsWide } from '@/hooks/useIsWide';
import { useGetUser } from '@/lib/api';
import { T } from '@nexora/ui/tokens';

export default function ReleasesPage() {
  const { user, isLoading } = useGetUser();
  const isWide = useIsWide();

  const inner: React.CSSProperties = {
    maxWidth: 1160, margin: '0 auto', boxSizing: 'border-box',
    padding: isWide ? '40px 40px 112px' : '8px 16px 88px',
  };
  const body = isLoading || !user
    ? <div style={{ color: T.faint }}>{isLoading ? 'Loading…' : null}</div>
    : <ReleasesPanel />;

  return isWide ? (
    <div style={{ background: T.bg, minHeight: '100dvh' }}>
      <NavBar />
      <main style={inner}>{body}</main>
    </div>
  ) : (
    <div style={{ background: T.bg, height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <MobileHeader />
      <main style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}><div style={inner}>{body}</div></main>
      <MobileTabBar />
    </div>
  );
}
