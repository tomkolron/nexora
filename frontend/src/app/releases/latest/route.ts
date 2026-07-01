import { NextResponse } from 'next/server';

type LatestManifest = {
  version: string;
  publishedAt: string;
  downloads?: Record<string, string | null | undefined> & {
    'android-arm64'?: string | null;
  };
};

const normalizeManifestUrl = (value: string | null | undefined): string | null => {
  if (!value) return null;
  try {
    return new URL(value).toString();
  } catch {
    return null;
  }
};

const resolveManifestUrl = (override: string | null): string | null => {
  const direct = normalizeManifestUrl(override);
  if (direct) return direct;

  const runtime = normalizeManifestUrl(process.env.RELEASES_MANIFEST_URL ?? process.env.NEXT_PUBLIC_RELEASES_MANIFEST_URL ?? undefined);
  if (runtime) return runtime;

  return null;
};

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
