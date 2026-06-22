'use client';

import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import NexoraLogo from '@/components/NexoraLogo';
import { storeSessionToken } from '@/lib/mobileSession';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

// Set by preload.ts on Electron only.
declare global {
  interface Window {
    electronBridge?: {
      openExternal: (url: string) => Promise<void>;
      onDeepLink: (cb: (url: string) => void) => void;
    };
  }
}

const isElectron = () => typeof window !== 'undefined' && !!window.electronBridge;

const GoogleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" style={{ flexShrink: 0 }}>
    <path fill="#4285F4" d="M16.51 8H8.98v3h4.3c-.18 1-.74 1.48-1.6 2.04v2.01h2.6a7.8 7.8 0 0 0 2.38-5.88c0-.57-.05-.66-.15-1.18z"/>
    <path fill="#34A353" d="M8.98 17c2.16 0 3.97-.72 5.3-1.94l-2.6-2a4.8 4.8 0 0 1-7.18-2.54H1.83v2.07A8 8 0 0 0 8.98 17z"/>
    <path fill="#FBBC05" d="M4.5 10.52a4.8 4.8 0 0 1 0-3.04V5.41H1.83a8 8 0 0 0 0 7.18z"/>
    <path fill="#EA4335" d="M8.98 4.18c1.17 0 2.23.4 3.06 1.2l2.3-2.3A8 8 0 0 0 1.83 5.4L4.5 7.49a4.77 4.77 0 0 1 4.48-3.31z"/>
  </svg>
);

export default function LoginSignup() {
  const [waiting, setWaiting] = useState(false);

  // On Electron: listen for the deep-link callback from the main process.
  // After Google auth the backend redirects to com.nexora.app://callback?code=...
  // Electron forwards that URL here, we exchange the code for a token, store it,
  // and navigate to the dashboard.
  useEffect(() => {
    if (!isElectron()) return;
    window.electronBridge!.onDeepLink(async (url: string) => {
      try {
        const params = new URL(url).searchParams;
        const code = params.get('code');
        if (!code) return;
        const res = await fetch(`${API_BASE_URL}/exchange?code=${encodeURIComponent(code)}`);
        if (!res.ok) { console.error('[auth] exchange failed', res.status); return; }
        const { token } = await res.json();
        await storeSessionToken(token);
        window.location.replace('/dashboard');
      } catch (e) {
        console.error('[auth] deep-link handling failed:', e);
      }
    });
  }, []);

  const handleGoogleLogin = async () => {
    const mobileUrl = `${API_BASE_URL}/auth/google/login?mobile=true`;
    if (isElectron()) {
      // Open the system browser — Browser.open() has no Electron implementation.
      // The main process handles open-external-url via shell.openExternal().
      setWaiting(true);
      await window.electronBridge!.openExternal(mobileUrl);
    } else if (Capacitor.isNativePlatform()) {
      await Browser.open({ url: mobileUrl });
    } else {
      window.location.href = `${API_BASE_URL}/auth/google/login`;
    }
  };

  return (
    <div style={{
      minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: '#0e0f13', padding: '24px 16px',
    }}>
      <div style={{
        background: '#15171d', border: '2px solid #2c313c', borderRadius: 20,
        padding: '48px 40px', width: '100%', maxWidth: 400,
        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 32,
      }}>
        <NexoraLogo size="lg" />

        <p style={{
          fontSize: 15, color: '#9aa1ad', margin: 0,
          fontFamily: 'var(--font-manrope, system-ui, sans-serif)',
        }}>
          Sign in to control your home
        </p>

        <GoogleButton onClick={handleGoogleLogin} waiting={waiting} />
      </div>
    </div>
  );
}

function GoogleButton({ onClick, waiting }: { onClick: () => void; waiting?: boolean }) {
  return (
    <button
      onClick={onClick}
      style={{
        width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
        padding: '14px 20px', borderRadius: 12, cursor: 'pointer',
        background: '#15171d', border: '2px solid #2c313c',
        color: '#e8eaf0', fontSize: 15, fontWeight: 700,
        fontFamily: 'var(--font-manrope, system-ui, sans-serif)',
        transition: 'border-color 0.18s ease, background 0.18s ease',
      }}
      onMouseEnter={e => {
        e.currentTarget.style.borderColor = '#a78bfa';
        e.currentTarget.style.background = 'rgba(167,139,250,0.06)';
      }}
      onMouseLeave={e => {
        e.currentTarget.style.borderColor = '#2c313c';
        e.currentTarget.style.background = '#15171d';
      }}
    >
      <GoogleIcon />
      {waiting ? 'Waiting for browser…' : 'Continue with Google'}
    </button>
  );
}
