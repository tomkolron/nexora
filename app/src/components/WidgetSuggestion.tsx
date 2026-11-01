'use client';
import { useCallback, useEffect, useState } from 'react';
import { FONT, T } from '@nexora/ui/tokens';
import { WidgetSetupSheet } from '@/components/WidgetPicker';
import { widgetStatus, widgetSupported } from '@/lib/homeWidget';

const DISMISSED_KEY = 'nexora:widget-suggestion-dismissed';

/**
 * Android only: a card on the home screen suggesting the home-screen widget,
 * until one is placed or the card is dismissed. "Add widget" opens the setup
 * sheet: pick the tiles, then the launcher places it.
 */
export default function WidgetSuggestion() {
  const [show, setShow] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);

  const check = useCallback(async () => {
    if (!widgetSupported()) return;
    try {
      if (window.localStorage.getItem(DISMISSED_KEY)) return setShow(false);
    } catch { /* storage unavailable: still offer it */ }
    const { placed, canPin } = await widgetStatus();
    setShow(canPin && !placed);
  }, []);

  // The launcher's dialog is outside the app: look again when the app comes back.
  useEffect(() => {
    void check();
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [check]);

  if (!show) return null;

  const dismiss = () => {
    try { window.localStorage.setItem(DISMISSED_KEY, '1'); } catch { /* storage unavailable */ }
    setShow(false);
  };

  return (
    <>
      <div style={{
        display: 'flex', alignItems: 'center', gap: 12, padding: '14px 14px 14px 16px',
        background: T.surface, border: `1px solid ${T.border}`, borderRadius: 16,
      }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: T.text }}>Control your lights from your home screen</div>
          <div style={{ fontSize: 12.5, color: T.muted, marginTop: 3 }}>
            Add the Nexora widget to switch lights and run commands without opening the app.
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSetupOpen(true)}
          style={{
            flexShrink: 0, padding: '8px 14px', borderRadius: 10, border: 'none', cursor: 'pointer',
            background: T.accent, color: T.inkOnAccent, fontFamily: FONT.ui, fontSize: 13, fontWeight: 600,
          }}
        >Add widget</button>
        <button
          type="button"
          aria-label="Not now"
          onClick={dismiss}
          style={{
            flexShrink: 0, width: 28, height: 28, borderRadius: 8, border: 'none', cursor: 'pointer',
            background: 'transparent', color: T.muted, fontSize: 16, lineHeight: 1,
          }}
        >✕</button>
      </div>
      <WidgetSetupSheet open={setupOpen} onClose={() => { setSetupOpen(false); void check(); }} />
    </>
  );
}
