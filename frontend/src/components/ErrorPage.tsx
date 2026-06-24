'use client';

import type { CSSProperties } from 'react';

type ErrorPageProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

const outerStyle: CSSProperties = {
  minHeight: '100vh',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'radial-gradient(circle at top, #1b2333, #0c1018 60%)',
  padding: '32px',
  color: '#e6ecff',
};

const cardStyle: CSSProperties = {
  width: '100%',
  maxWidth: 440,
  background: 'rgba(16, 20, 30, 0.92)',
  borderRadius: 24,
  padding: '48px 40px',
  boxShadow: '0 40px 80px rgba(0, 0, 0, 0.45)',
  border: '1px solid rgba(90, 120, 255, 0.12)',
  textAlign: 'center',
};

const badgeStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 68,
  height: 68,
  borderRadius: '50%',
  marginBottom: 28,
  background: 'linear-gradient(135deg, #ff6a6a, #ff9152)',
  boxShadow: '0 20px 45px rgba(255, 106, 106, 0.35)',
  fontSize: 34,
  fontWeight: 700,
  color: '#0c1018',
};

const buttonStyle: CSSProperties = {
  marginTop: 32,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 10,
  padding: '14px 28px',
  borderRadius: 999,
  border: 'none',
  cursor: 'pointer',
  fontSize: 16,
  fontWeight: 700,
  letterSpacing: '0.03em',
  background: 'linear-gradient(135deg, #4f8cff, #7c5cff)',
  color: '#f5f8ff',
  boxShadow: '0 18px 36px rgba(79, 140, 255, 0.3)',
};

export default function ErrorPage({ error, reset }: ErrorPageProps) {
  if (typeof window !== 'undefined') {
    // eslint-disable-next-line no-console
    console.error(error);
  }

  return (
    <div style={outerStyle}>
      <div style={cardStyle}>
        <div style={badgeStyle}>!</div>
        <h1 style={{ fontSize: 28, fontWeight: 800, marginBottom: 14 }}>Well, this is awkward</h1>
        <p style={{ lineHeight: 1.7, color: 'rgba(230, 236, 255, 0.72)' }}>
          Something broke while loading this page. Please try again — we&rsquo;ll keep an eye on it.
        </p>
        {process.env.NODE_ENV === 'development' && (
          <pre
            style={{
              marginTop: 24,
              padding: '12px 16px',
              background: 'rgba(255, 106, 106, 0.12)',
              color: '#ffb3b3',
              borderRadius: 16,
              fontSize: 13,
              fontFamily: 'Menlo, SFMono-Regular, Consolas, monospace',
              textAlign: 'left',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {error.message}
          </pre>
        )}
        <button type="button" onClick={reset} style={buttonStyle}>
          ↻ Try Again
        </button>
      </div>
    </div>
  );
}
