'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import {
  dismissUpdate, formatBytes, installUpdate, retryUpdate, shouldPrompt, startAutoCheck, useAppUpdate,
} from '@/lib/appUpdate';
import { useIsWide } from '@/hooks/useIsWide';

// Pages without the tab bar, where the card can sit at the very bottom.
const NO_TAB_BAR = ['/login', '/signup', '/reset-password', '/invite', '/setup', '/auth', '/provision'];

const btn: React.CSSProperties = {
  borderRadius: 8, padding: '7px 14px', fontSize: 12, fontWeight: 600,
  cursor: 'pointer', fontFamily: 'inherit', border: '1px solid transparent',
};

/**
 * A small card in the corner when a newer version is out: install (or
 * download) now, or "Later" to hide it until the next version. Also runs the
 * background update checks.
 */
export default function UpdatePrompt() {
  const update = useAppUpdate();
  const isWide = useIsWide();
  const pathname = usePathname() ?? '';

  useEffect(() => startAutoCheck(), []);

  if (!shouldPrompt(update)) return null;
  // The Settings page shows the same controls inline.
  if (pathname.startsWith('/settings')) return null;

  const status = update.status;
  const installing = update.phase === 'installing';
  const failed = update.installFailed && !installing;
  const progress = update.progress;
  const pct = progress?.total ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100)) : null;
  const aboveTabBar = !isWide && !NO_TAB_BAR.some((p) => pathname.startsWith(p));

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed', zIndex: 90,
        right: 16, left: isWide ? undefined : 16,
        bottom: aboveTabBar
          ? 'calc(84px + env(safe-area-inset-bottom, 0px))'
          : 'calc(16px + env(safe-area-inset-bottom, 0px))',
        maxWidth: isWide ? 340 : undefined,
        background: '#1c1b21', border: '1px solid #2d2c33', borderRadius: 14,
        padding: '14px 16px', boxShadow: '0 12px 32px rgba(0,0,0,0.45)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#b197fc', flexShrink: 0 }} />
        <span style={{ fontSize: 14, fontWeight: 600, color: '#fff' }}>
          {installing
            ? 'Updating Nexora…'
            : failed
              ? 'The update didn\'t install'
              : `Nexora ${status?.latestVersion ?? ''} is available`}
        </span>
      </div>

      {installing ? (
        <>
          <p style={{ fontSize: 12, color: '#938f9e', margin: '0 0 8px' }}>
            {progress && progress.downloaded > 0
              ? `Downloading ${formatBytes(progress.downloaded)}${progress.total ? ` of ${formatBytes(progress.total)}` : ''}. The app restarts when it's done.`
              : 'Starting the download. The app restarts when it\'s done.'}
          </p>
          <div style={{ height: 6, borderRadius: 3, background: '#27262d', overflow: 'hidden' }}>
            <div style={{
              height: '100%', background: '#b197fc', borderRadius: 3,
              width: pct === null ? '35%' : `${pct}%`, transition: 'width 0.2s ease',
            }} />
          </div>
        </>
      ) : (
        <>
          <p style={{ fontSize: 12, color: failed ? '#f08a7a' : '#938f9e', margin: '0 0 12px', wordBreak: 'break-word' }}>
            {failed
              ? `${update.error ?? 'Unknown error'}. You're still on ${status?.currentVersion ?? 'the current version'}.`
              : status?.install === 'inApp'
                ? `You have ${status.currentVersion}. Install it now and Nexora restarts on the new version.`
                : `You have ${status?.currentVersion}. Download the new version and open it to install.`}
          </p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={dismissUpdate}
              style={{ ...btn, background: 'transparent', color: '#938f9e', borderColor: '#2d2c33' }}
            >
              Later
            </button>
            <button
              type="button"
              disabled={update.phase === 'checking'}
              onClick={() => void (failed ? retryUpdate() : installUpdate())}
              style={{ ...btn, background: '#b197fc', color: '#151419', opacity: update.phase === 'checking' ? 0.6 : 1 }}
            >
              {failed
                ? (update.phase === 'checking' ? 'Checking…' : 'Retry')
                : status?.install === 'inApp' ? 'Install & restart' : 'Download'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
