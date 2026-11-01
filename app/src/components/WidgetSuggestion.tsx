'use client';
import { useCallback, useEffect, useState } from 'react';
import { FONT, T } from '@nexora/ui/tokens';
import type { CatalogDevice, Command } from '@/lib/commands';
import {
  loadWidgetLights, requestWidgetPin, saveWidgetLights, starterTiles, widgetStatus, widgetSupported,
} from '@/lib/homeWidget';

const DISMISSED_KEY = 'nexora:widget-suggestion-dismissed';

/**
 * Android only: a card on the home screen suggesting the home-screen widget,
 * until one is placed or the card is dismissed. "Add widget" fills an empty
 * widget with the home's commands and lights first, so it works the moment
 * it lands, then asks the launcher to place it.
 */
export default function WidgetSuggestion({ commands, catalog }: {
  commands: Command[];
  catalog: Record<string, CatalogDevice>;
}) {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);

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

  const add = async () => {
    setBusy(true);
    try {
      if ((await loadWidgetLights()).length === 0) await saveWidgetLights(starterTiles(commands, catalog));
      await requestWidgetPin();
    } finally {
      setBusy(false);
    }
  };

  const dismiss = () => {
    try { window.localStorage.setItem(DISMISSED_KEY, '1'); } catch { /* storage unavailable */ }
    setShow(false);
  };

  return (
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
        disabled={busy}
        onClick={() => void add()}
        style={{
          flexShrink: 0, padding: '8px 14px', borderRadius: 10, border: 'none', cursor: 'pointer',
          background: T.accent, color: T.inkOnAccent, fontFamily: FONT.ui, fontSize: 13, fontWeight: 600,
          opacity: busy ? 0.6 : 1,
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
  );
}
