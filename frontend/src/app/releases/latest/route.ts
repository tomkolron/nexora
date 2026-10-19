import { NextResponse } from 'next/server';
import { resolveManifestUrl, type LatestManifest } from '@/lib/releaseManifest';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const manifestUrl = resolveManifestUrl(searchParams.get('manifest'));

  if (!manifestUrl) {
    return NextResponse.json(
      {
        error: 'Manifest URL not configured',
        received: {
          RELEASES_MANIFEST_URL: process.env.RELEASES_MANIFEST_URL ?? null,
          NEXT_PUBLIC_RELEASES_MANIFEST_URL: process.env.NEXT_PUBLIC_RELEASES_MANIFEST_URL ?? null,
        },
      },
      { status: 500 }
    );
  }

  let manifest: LatestManifest;
  try {
    const res = await fetch(manifestUrl, { cache: 'no-store' });
    if (!res.ok) {
      return NextResponse.json({ error: `Manifest request failed (${res.status})` }, { status: res.status });
    }
    manifest = await res.json();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch manifest';
    return NextResponse.json({ error: message }, { status: 502 });
  }

  return NextResponse.json({ manifestUrl, manifest }, { status: 200 });
}
