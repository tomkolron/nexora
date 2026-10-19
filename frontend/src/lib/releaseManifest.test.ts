import { describe, expect, it } from 'vitest';
import { toUpdaterManifest, type LatestManifest } from './releaseManifest';

const base: LatestManifest = {
  version: '1.2.0',
  publishedAt: '2026-10-19T10:00:00Z',
  downloads: { 'linux-x86_64-appimage': 'https://r.example/v1.2.0/nexora.AppImage' },
};

describe('toUpdaterManifest', () => {
  it('serves the signed platforms in the Tauri format', () => {
    const out = toUpdaterManifest({
      ...base,
      notes: 'Faster sync',
      platforms: {
        'linux-x86_64': { url: 'https://r.example/v1.2.0/nexora.AppImage', signature: 'c2ln\n' },
      },
    });
    expect(out).toEqual({
      version: '1.2.0',
      notes: 'Faster sync',
      pub_date: '2026-10-19T10:00:00Z',
      platforms: {
        'linux-x86_64': { url: 'https://r.example/v1.2.0/nexora.AppImage', signature: 'c2ln' },
      },
    });
  });

  it('is null for a release without signed bundles', () => {
    expect(toUpdaterManifest(base)).toBeNull();
    expect(toUpdaterManifest({ ...base, platforms: {} })).toBeNull();
    expect(
      toUpdaterManifest({ ...base, platforms: { 'linux-x86_64': { url: 'https://r.example/a', signature: '' } } }),
    ).toBeNull();
  });

  it('adds https to scheme-less URLs and drops plain http ones', () => {
    const out = toUpdaterManifest({
      ...base,
      platforms: {
        'linux-x86_64': { url: 'r.example/v1.2.0/nexora.AppImage', signature: 'sig' },
        'darwin-aarch64': { url: 'http://r.example/v1.2.0/nexora.app.tar.gz', signature: 'sig' },
      },
    });
    expect(out?.platforms).toEqual({
      'linux-x86_64': { url: 'https://r.example/v1.2.0/nexora.AppImage', signature: 'sig' },
    });
  });

  it('strips a v prefix and skips an unparseable date', () => {
    const out = toUpdaterManifest({
      ...base,
      version: 'v1.2.0',
      publishedAt: 'yesterday',
      platforms: { 'linux-x86_64': { url: 'https://r.example/a', signature: 'sig' } },
    });
    expect(out?.version).toBe('1.2.0');
    expect(out).not.toHaveProperty('pub_date');
  });
});
