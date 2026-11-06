'use client';
// "Share location" for sunrise / sunset rules: one tap asks the device where
// it is, rounds it to ~10 km and saves it as the home's location. Once set it
// shows today's sun times so people can check they look right.

import { useState } from 'react';
import { MapPin } from 'lucide-react';
import {
  apiError, AutomationSettings, forgetLocation, formatClock, hhmmOf, shareLocation,
} from '../lib/automations';
import { Button, C, Note } from './AutomationUI';

function errorText(e: unknown): string {
  return e instanceof Error && !(e as { response?: unknown }).response ? e.message : apiError(e);
}

export default function SunLocation({ settings, canEdit, compact }: {
  settings: AutomationSettings | null;
  /** Owners/managers only: the server refuses settings changes from others. */
  canEdit: boolean;
  /** Inside the builder: just the prompt, no "remove". */
  compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tz = settings?.timezone;
  const sun = settings?.sun_today;
  const located = Boolean(settings?.location);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };

  // Just the clock time in the home's zone: dusk after midnight (far north
  // in summer) still belongs to today's row, so no "tomorrow at".
  const at = (t: string | null | undefined) => (t ? formatClock(hhmmOf(new Date(t), tz)) : '—');

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', gap: 10, padding: compact ? 12 : '14px 16px', borderRadius: 14,
      background: C.raised, border: `1px solid ${C.border}`,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <MapPin size={18} color={C.muted} aria-hidden />
        <div style={{ flex: '1 1 200px', minWidth: 0 }}>
          {located && sun ? (
            <>
              <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>
                Sunrise {at(sun.sunrise)} · Sunset {at(sun.sunset)}
              </div>
              <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>
                Dawn {at(sun.dawn)} · Dusk {at(sun.dusk)} · today, at your home’s approximate location
              </div>
            </>
          ) : (
            <>
              <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>Sunrise and sunset</div>
              <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>
                {canEdit
                  ? 'Share your location so rules can follow the sun. Only the rough area (~10 km) is kept.'
                  : 'The home’s owner can share its location to use sunrise and sunset.'}
              </div>
            </>
          )}
        </div>
        {canEdit && (
          <div style={{ display: 'flex', gap: 8 }}>
            {located ? (
              <>
                <Button small onClick={() => run(shareLocation)} disabled={busy}>{busy ? 'Updating…' : 'Update'}</Button>
                {!compact && <Button small onClick={() => run(forgetLocation)} disabled={busy}>Remove</Button>}
              </>
            ) : (
              <Button small kind="primary" onClick={() => run(shareLocation)} disabled={busy}>
                {busy ? 'Locating…' : 'Share location'}
              </Button>
            )}
          </div>
        )}
      </div>
      {error && <Note tone="error">{error}</Note>}
    </div>
  );
}
