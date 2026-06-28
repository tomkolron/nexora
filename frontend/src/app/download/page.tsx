'use client';

import { useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { AlertCircle, Download, Info, Loader2, RefreshCw } from 'lucide-react';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { useIsWide } from '@/hooks/useIsWide';
import styles from './DownloadPage.module.css';

type LatestManifest = {
  version: string;
  publishedAt: string;
  downloads?: Record<string, string | null | undefined> & {
    'android-arm64'?: string | null;
  };
};

type ManifestResponse = {
  manifestUrl: string;
  manifest: LatestManifest;
};

type ManifestError = Error & { received?: Record<string, string | null> };

const fetchManifestResponse = async (url: string): Promise<ManifestResponse> => {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let received: Record<string, string | null> | undefined;
    try {
      const body = await res.json();
      if (body && typeof body.error === 'string') {
        message = body.error;
      }
      if (body && typeof body === 'object' && body !== null && 'received' in body) {
        received = body.received as Record<string, string | null> | undefined;
      }
    } catch (err) {
      // ignore JSON parse errors, fall back to default message
    }
    const error: ManifestError = Object.assign(new Error(message), received ? { received } : {});
    throw error;
  }
  return res.json();
};

export default function DownloadPage() {
  const isWide = useIsWide();
  const searchParams = useSearchParams();
  const manifestOverride = searchParams.get('manifest');

  const apiPath = useMemo(() => {
    if (!manifestOverride) return '/api/releases/latest';
    const encoded = encodeURIComponent(manifestOverride);
    return `/api/releases/latest?manifest=${encoded}`;
  }, [manifestOverride]);

  const { data, error, isLoading, mutate } = useSWR<ManifestResponse>(
    apiPath,
    fetchManifestResponse,
    {
      revalidateOnFocus: false,
      revalidateIfStale: false,
      revalidateOnReconnect: false,
    },
  );

  const manifestUrl = data?.manifestUrl ?? null;
  const manifest = data?.manifest ?? null;

  const apkUrl = useMemo(() => {
    const value = manifest?.downloads?.['android-arm64'];
    if (typeof value !== 'string' || value.length === 0) return null;

    const hasScheme = /^[a-z][a-z\d+\-.]*:\/\//i.test(value);
    const isProtocolRelative = value.startsWith('//');

    try {
      if (hasScheme) {
        return new URL(value).toString();
      }

      if (isProtocolRelative) {
        return new URL(`https:${value}`).toString();
      }

      const looksRelative = value.startsWith('/') || value.startsWith('./') || value.startsWith('../');
      if (looksRelative && manifestUrl) {
        const base = new URL(manifestUrl);
        return new URL(value, base).toString();
      }
    } catch {
      // fall through to final inference
    }

    if (!hasScheme && !isProtocolRelative && /^[\w.-]+\//.test(value)) {
      return `https://${value}`;
    }

    return value.startsWith('http') ? value : null;
  }, [manifest, manifestUrl]);

  const publishedAt = useMemo(() => {
    if (!manifest?.publishedAt) return null;
    const date = new Date(manifest.publishedAt);
    if (Number.isNaN(date.valueOf())) return null;
    return date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
  }, [manifest?.publishedAt]);

  return (
    <div className={styles.screen}>
      {isWide ? <NavBar /> : null}
      <main className={styles.page}>
        <section className={styles.panel}>
          <header className={styles.header}>
            <span className={styles.tag}>Android</span>
            <h1 className={styles.title}>Download Nexora for Android</h1>
            <p className={styles.subtitle}>
              Install the latest build directly on your device. We keep this page updated whenever a new version ships.
            </p>
          </header>

          <div className={styles.ctaRow}>
            <div className={styles.primaryBlock}>
              {isLoading ? (
                <div className={styles.state}>
                  <Loader2 className={styles.stateIcon} aria-hidden />
                  <span>Checking for the newest build…</span>
                </div>
              ) : error ? (
                <div className={styles.stateError}>
                  <AlertCircle className={styles.stateIcon} aria-hidden />
                  <span>{error.message}</span>
                  <button type="button" className={styles.retryButton} onClick={() => mutate()}>
                    <RefreshCw aria-hidden />
                    <span>Retry</span>
                  </button>
                </div>
              ) : apkUrl ? (
                <a
                  className={styles.downloadCta}
                  href={apkUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <Download aria-hidden />
                  <span>Download APK</span>
                  {manifest?.version ? (
                    <span className={styles.badge}>v{manifest.version}</span>
                  ) : null}
                </a>
              ) : (
                <div className={styles.state}>
                  <AlertCircle className={styles.stateIcon} aria-hidden />
                  <span>The manifest does not list an Android build yet.</span>
                </div>
              )}
            </div>

            <div className={styles.metaBlock}>
              <span className={styles.metaLabel}>Manifest URL</span>
              <span className={styles.metaValue}>{manifestUrl ?? 'Not configured'}</span>
              {publishedAt ? (
                <span className={styles.metaUpdated}>Updated {publishedAt}</span>
              ) : null}
              {error && (error as ManifestError).received ? (
                <div className={styles.metaNote}>
                  <Info aria-hidden />
                  <span>
                    RELEASES_MANIFEST_URL: {(error as ManifestError).received?.RELEASES_MANIFEST_URL ?? 'null'}
                    {' · '}
                    NEXT_PUBLIC_RELEASES_MANIFEST_URL: {(error as ManifestError).received?.NEXT_PUBLIC_RELEASES_MANIFEST_URL ?? 'null'}
                  </span>
                </div>
              ) : null}
            </div>
          </div>
        </section>
      </main>
      {!isWide ? <MobileTabBar /> : null}
    </div>
  );
}
