import { NextResponse } from 'next/server';
import { resolveManifestUrl, toUpdaterManifest, type LatestManifest } from '@/lib/releaseManifest';

// Always read the current manifest, never one baked in at build time.
export const dynamic = 'force-dynamic';

/**
 * Update manifest for the desktop app's Tauri updater (see
 * app/src-tauri/src/updater.rs). Served from the site rather than the release
 * bucket so the bucket can move without breaking installed apps. Every bundle
 * it points at is signed; the app verifies the signature before installing.
 *
 * 204 means "nothing to install" to the updater.
 */
export async function GET() {
  const manifestUrl = resolveManifestUrl();
  if (!manifestUrl) {
    return NextResponse.json({ error: 'Manifest URL not configured' }, { status: 500 });
  }

  let manifest: LatestManifest;
  try {
    const res = await fetch(manifestUrl, { cache: 'no-store' });
    if (!res.ok) {
      return NextResponse.json({ error: `Manifest request failed (${res.status})` }, { status: 502 });
    }
    manifest = await res.json();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch manifest';
    return NextResponse.json({ error: message }, { status: 502 });
  }

  const updater = toUpdaterManifest(manifest);
  if (!updater) return new NextResponse(null, { status: 204 });
  return NextResponse.json(updater, {
    status: 200,
    headers: { 'Cache-Control': 'public, max-age=60' },
  });
}
