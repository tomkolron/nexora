// The release manifest (`latest.json` on the release bucket, written by the
// release:publish CI job) and the views the site serves of it.

export type LatestManifest = {
  version: string;
  publishedAt: string;
  notes?: string | null;
  downloads?: Record<string, string | null | undefined> & {
    'android-arm64'?: string | null;
  };
  /** Signed desktop bundles for the Tauri updater, keyed like `linux-x86_64`. */
  platforms?: Record<string, { url?: unknown; signature?: unknown } | null | undefined>;
  pub_date?: string;
};

/** The Tauri updater's static JSON format. */
export type UpdaterManifest = {
  version: string;
  notes?: string;
  pub_date?: string;
  platforms: Record<string, { url: string; signature: string }>;
};

const normalizeManifestUrl = (value: string | null | undefined): string | null => {
  if (!value) return null;
  try {
    return new URL(value).toString();
  } catch {
    return null;
  }
};

/** `override` (a `?manifest=` query) wins over the configured URL. */
export const resolveManifestUrl = (override: string | null = null): string | null => {
  const direct = normalizeManifestUrl(override);
  if (direct) return direct;

  const runtime = normalizeManifestUrl(process.env.RELEASES_MANIFEST_URL ?? process.env.NEXT_PUBLIC_RELEASES_MANIFEST_URL ?? undefined);
  if (runtime) return runtime;

  return null;
};

// The bucket's public URL is sometimes configured without a scheme; the
// updater only downloads over https.
const withHttps = (raw: string): string | null => {
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
};

/**
 * The updater view of a release, or null when it has no signed bundles (a
 * release built without the signing key, or from before the updater existed).
 */
export function toUpdaterManifest(manifest: LatestManifest): UpdaterManifest | null {
  if (typeof manifest?.version !== 'string' || !manifest.version.trim()) return null;

  const platforms: UpdaterManifest['platforms'] = {};
  for (const [key, entry] of Object.entries(manifest.platforms ?? {})) {
    if (!entry || typeof entry.url !== 'string' || typeof entry.signature !== 'string') continue;
    const url = withHttps(entry.url);
    const signature = entry.signature.trim();
    if (url && signature) platforms[key] = { url, signature };
  }
  if (Object.keys(platforms).length === 0) return null;

  const out: UpdaterManifest = { version: manifest.version.trim().replace(/^v/, ''), platforms };
  if (typeof manifest.notes === 'string' && manifest.notes.trim()) out.notes = manifest.notes;
  const date = manifest.pub_date ?? manifest.publishedAt;
  if (typeof date === 'string' && !Number.isNaN(Date.parse(date))) out.pub_date = date;
  return out;
}
