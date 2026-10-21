'use client';
// A page that has just opened hasn't heard from any device yet: the broker is
// still connecting, or the first ping hasn't been answered. Until devices have
// had a fair chance to answer, a silent one is "connecting", not "offline".
import { useEffect, useState } from 'react';

/** How long to wait for the broker before silent devices count as offline. */
export const BROKER_GRACE_MS = 10_000;
/** After the broker connects, how long a device has to answer its first ping. */
export const FIRST_PONG_GRACE_MS = 5_000;

/** When the grace period ends: from the broker connecting, or from the page opening. */
export function connectingUntil(openedAt: number, connectedAt: number | null): number {
  return connectedAt !== null ? connectedAt + FIRST_PONG_GRACE_MS : openedAt + BROKER_GRACE_MS;
}

/** True while a silent device should still read as "connecting". */
export function useStillConnecting(connected: boolean): boolean {
  const [openedAt] = useState(() => Date.now());
  const [connectedAt, setConnectedAt] = useState<number | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => { setConnectedAt(connected ? Date.now() : null); }, [connected]);
  const until = connectingUntil(openedAt, connectedAt);
  const left = until - Date.now();
  // Re-render when the grace runs out, so "connecting" turns into "offline".
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setTick(n => n + 1), left + 50);
    return () => clearTimeout(t);
  }, [until]); // eslint-disable-line react-hooks/exhaustive-deps
  return left > 0;
}
