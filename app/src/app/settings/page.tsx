'use client';
import { useEffect, useState } from 'react';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { useIsWide } from '@/hooks/useIsWide';
import {
  checkForUpdates, formatBytes, getAutoCheck, installUpdate, loadCurrentVersion, retryUpdate,
  setAutoCheck, useAppUpdate,
} from '@/lib/appUpdate';

const labelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', color: '#6f7787',
  marginBottom: 6, display: 'block',
};

const card: React.CSSProperties = {
  background: '#15171d', border: '2px solid #2c313c', borderRadius: 14, padding: '14px 16px',
};

const ghostBtn: React.CSSProperties = {
  background: '#1b1e26', border: '2px solid #2c313c', borderRadius: 8,
  padding: '7px 14px', fontSize: 12, fontWeight: 700, color: '#c6cad4',
  cursor: 'pointer', fontFamily: 'inherit',
};

const primaryBtn: React.CSSProperties = {
  ...ghostBtn, background: '#a78bfa', borderColor: '#a78bfa', color: '#0e0f13', fontWeight: 800,
};

function timeAgo(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

function UpdatesCard() {
  const update = useAppUpdate();
  const [autoCheck, setAuto] = useState(true);

  useEffect(() => {
    setAuto(getAutoCheck());
    void loadCurrentVersion();
  }, []);

  const { status, phase, progress } = update;
  const checking = phase === 'checking';
  const installing = phase === 'installing';

  let line: string;
  if (installing) {
    line = progress && progress.downloaded > 0
      ? `Downloading ${formatBytes(progress.downloaded)}${progress.total ? ` of ${formatBytes(progress.total)}` : ''}…`
      : 'Starting the download…';
  } else if (checking) {
    line = 'Checking for updates…';
  } else if (phase === 'error' && update.error) {
    line = update.error;
  } else if (status?.available) {
    line = status.install === 'inApp'
      ? `Version ${status.latestVersion} is available. Installing restarts the app.`
      : `Version ${status.latestVersion} is available. Download it and open the file to install.`;
  } else if (status) {
    line = `You're on the latest version${update.lastChecked ? ` (checked ${timeAgo(update.lastChecked)})` : ''}.`;
  } else {
    line = 'Not checked yet.';
  }

  return (
    <div style={card}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <span style={{ fontSize: 14, fontWeight: 800, color: '#fff' }}>
            Nexora {update.currentVersion ?? status?.currentVersion ?? ''}
          </span>
          <p style={{
            fontSize: 12, margin: '3px 0 0',
            color: phase === 'error' ? '#ef7a6e' : status?.available ? '#a78bfa' : '#6f7787',
          }}>
            {line}
          </p>
        </div>
        {status?.available && !installing ? (
          <button
            type="button"
            style={{ ...primaryBtn, opacity: checking ? 0.6 : 1 }}
            disabled={checking}
            onClick={() => void (update.installFailed ? retryUpdate() : installUpdate())}
          >
            {update.installFailed ? 'Retry' : status.install === 'inApp' ? 'Install & restart' : 'Download'}
          </button>
        ) : (
          <button
            type="button"
            style={{ ...ghostBtn, opacity: checking || installing ? 0.6 : 1 }}
            disabled={checking || installing}
            onClick={() => void checkForUpdates()}
          >
            {checking ? 'Checking…' : 'Check for updates'}
          </button>
        )}
      </div>

      {status?.available && status.notes && !installing && (
        <p style={{ fontSize: 12, color: '#9aa1ad', margin: '12px 0 0', whiteSpace: 'pre-wrap' }}>
          {status.notes}
        </p>
      )}

      {installing && (
        <div style={{ height: 6, borderRadius: 3, background: '#21242c', overflow: 'hidden', marginTop: 12 }}>
          <div style={{
            height: '100%', background: '#a78bfa', borderRadius: 3,
            width: progress?.total ? `${Math.min(100, (progress.downloaded / progress.total) * 100)}%` : '35%',
            transition: 'width 0.2s ease',
          }} />
        </div>
      )}

      <label style={{
        display: 'flex', alignItems: 'center', gap: 8, marginTop: 14, paddingTop: 12,
        borderTop: '2px solid #21242c', fontSize: 13, color: '#c6cad4', cursor: 'pointer',
      }}>
        <input
          type="checkbox"
          checked={autoCheck}
          onChange={(e) => {
            setAuto(e.target.checked);
            setAutoCheck(e.target.checked);
          }}
          style={{ accentColor: '#a78bfa' }}
        />
        Check for updates automatically
      </label>
    </div>
  );
}

export default function SettingsPage() {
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
          maxWidth: 700,
          margin: '0 auto',
          padding: isWide
            ? '28px 24px 48px'
            : 'calc(26px + env(safe-area-inset-top, 0px)) 16px calc(28px + env(safe-area-inset-bottom, 0px))',
        }}>
          <div style={{ marginBottom: 24 }}>
            <h1 style={{ fontSize: isWide ? 22 : 19, fontWeight: 800, color: '#fff', margin: '0 0 4px' }}>Settings</h1>
          </div>

          <p style={labelStyle}>APP</p>
          <UpdatesCard />
        </div>
      </div>

      {!isWide && <MobileTabBar />}
    </div>
  );
}
