// Fleet rollouts of the server's firmware release (backend/src/ota/rollouts.rs),
// for the releases panel (components/ReleasesPanel.tsx).

export type RolloutStatus = 'active' | 'paused' | 'done' | 'cancelled';
export type RolloutDeviceState = 'sent' | 'queued' | 'updated' | 'failed' | 'skipped';

export type Reach = { homes: number; devices: number; on_release: number };
export type RolloutCounts = Record<RolloutDeviceState, number>;

export type Rollout = {
  id: string;
  version: string;
  status: RolloutStatus;
  status_reason: string | null;
  percent: number;
  homes: { home_id: string; email: string; name: string }[];
  per_minute: number;
  max_failures: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  counts: RolloutCounts;
  reach: Reach;
};

export type RolloutsOverview = {
  release: { version: string; boards: string[] } | null;
  fleet: { devices: number; on_release: number };
  rollouts: Rollout[];
};

export type RolloutDevice = {
  device_id: string;
  device_name: string | null;
  home_id: string;
  owner_email: string | null;
  state: RolloutDeviceState;
  detail: string | null;
  sent_at: string;
  updated_at: string;
};

export const isOpen = (r: Rollout) => r.status === 'active' || r.status === 'paused';

export type Part = { key: 'updated' | 'already' | 'sent' | 'queued' | 'failed' | 'skipped' | 'waiting'; count: number };

/**
 * The devices a rollout reaches, split for its progress bar: installed by
 * it, already on the release before it got to them, on their way, waiting to
 * connect, failed, skipped, and not sent yet. Adds up to `reach.devices`
 * (devices that have left the reach, e.g. after narrowing it, are dropped).
 */
export function progressParts(r: Rollout): Part[] {
  const c = r.counts;
  const total = r.reach.devices;
  const already = Math.max(0, r.reach.on_release - c.updated);
  const parts: Part[] = [
    { key: 'updated', count: c.updated },
    { key: 'already', count: already },
    { key: 'sent', count: c.sent },
    { key: 'queued', count: c.queued },
    { key: 'failed', count: c.failed },
    { key: 'skipped', count: c.skipped },
  ];
  // Keep within the total, in this order, so the bar never overflows.
  let left = total;
  for (const p of parts) {
    p.count = Math.min(p.count, left);
    left -= p.count;
  }
  parts.push({ key: 'waiting', count: left });
  return parts;
}

/** Share of the reached devices that run the release (0–1), or null with none. */
export function onReleaseShare(r: Rollout): number | null {
  return r.reach.devices ? r.reach.on_release / r.reach.devices : null;
}
