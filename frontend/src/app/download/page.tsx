'use client';

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { AlertCircle, Check, Copy, Download, Info, Loader2, RefreshCw } from 'lucide-react';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { useIsWide } from '@/hooks/useIsWide';
import styles from './DownloadPage.module.css';

type LatestManifest = {
  version: string;
  publishedAt: string;
  downloads?: Record<string, string | null | undefined> & {
    'android-arm64'?: string | null;
    'linux-x86_64-appimage'?: string | null;
    'linux-x86_64-deb'?: string | null;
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

/** Manifest entries may be absolute, protocol-relative, relative to the
 * manifest, or a bare host/path ("store.example.com/releases/…"). */
function resolveDownloadUrl(value: string | null | undefined, manifestUrl: string | null): string | null {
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
}

export default function DownloadPage() {
  const isWide = useIsWide();
  const searchParams = useSearchParams();
  const manifestOverride = searchParams.get('manifest');

  const apiPath = useMemo(() => {
    // Served by the backend (backend/src/releases.rs); nginx also exposes it at
    // /releases/latest for install.sh and installed apps.
    const path = `${process.env.NEXT_PUBLIC_API_URL ?? ''}/releases/latest`;
    if (!manifestOverride) return path;
    const encoded = encodeURIComponent(manifestOverride);
    return `${path}?manifest=${encoded}`;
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

  const downloads = useMemo(() => {
    const url = (key: string) => resolveDownloadUrl(manifest?.downloads?.[key], manifestUrl);
    return {
      apk: url('android-arm64'),
      appImage: url('linux-x86_64-appimage'),
      deb: url('linux-x86_64-deb'),
    };
  }, [manifest, manifestUrl]);

  // The visitor's own platform goes first. Decided after mount: the server
  // render has no user agent.
  const [linuxFirst, setLinuxFirst] = useState(false);
  // The install command points at whichever host serves this page.
  const [origin, setOrigin] = useState('https://mqtt.trackbudget.app');
  useEffect(() => {
    const ua = navigator.userAgent;
    setLinuxFirst(/Linux/i.test(ua) && !/Android/i.test(ua));
    setOrigin(window.location.origin);
  }, []);

  const installCommand = `curl -fsSL ${origin}/install.sh | sh`;
  const [copied, setCopied] = useState(false);
  const copyInstallCommand = async () => {
    try {
      await navigator.clipboard.writeText(installCommand);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked (e.g. insecure context): the command stays selectable.
    }
  };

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

  const version = manifest?.version ? (
    <span className={styles.badge}>v{manifest.version}</span>
  ) : null;

  const android = (
    <div className={styles.platform}>
      <span className={styles.platformLabel}>Android</span>
      {downloads.apk ? (
        <a className={styles.downloadCta} href={downloads.apk} rel="noopener noreferrer" target="_blank">
          <Download aria-hidden />
          <span>Download APK</span>
          {version}
        </a>
      ) : (
        <div className={styles.state}>
          <AlertCircle className={styles.stateIconStatic} aria-hidden />
          <span>No Android build in this release.</span>
        </div>
      )}
    </div>
  );

  const linux = (
    <div className={styles.platform}>
      <span className={styles.platformLabel}>Linux · x86_64</span>
      {downloads.appImage ? (
        <div className={styles.installBox}>
          <div className={styles.installRow}>
            <code className={styles.installCommand}>{installCommand}</code>
            <button
              type="button"
              className={styles.copyButton}
              onClick={copyInstallCommand}
              aria-label={copied ? 'Copied' : 'Copy install command'}
            >
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <span className={styles.hint}>
            Paste it in a terminal. It adds Nexora {manifest?.version ? `v${manifest.version} ` : ''}to your app
            launcher with its icon, and updates it when you run it again. Or download a file directly
            (the .deb is for Debian and Ubuntu):
          </span>
        </div>
      ) : null}
      {downloads.appImage || downloads.deb ? (
        <div className={styles.altDownloads}>
          {downloads.appImage ? (
            <a className={styles.secondaryCta} href={downloads.appImage} rel="noopener noreferrer" target="_blank">
              <Download aria-hidden />
              <span>AppImage</span>
            </a>
          ) : null}
          {downloads.deb ? (
            <a className={styles.secondaryCta} href={downloads.deb} rel="noopener noreferrer" target="_blank">
              <Download aria-hidden />
              <span>.deb</span>
            </a>
          ) : null}
        </div>
      ) : null}
      {!downloads.appImage && !downloads.deb ? (
        <div className={styles.state}>
          <AlertCircle className={styles.stateIconStatic} aria-hidden />
          <span>No Linux build in this release.</span>
        </div>
      ) : null}
    </div>
  );

  return (
    <div className={styles.screen}>
      {isWide ? <NavBar /> : null}
      <main className={styles.page}>
        <section className={styles.panel}>
          <header className={styles.header}>
            <span className={styles.tag}>Apps</span>
            <h1 className={styles.title}>Download Nexora</h1>
            <p className={styles.subtitle}>
              Install the latest build on your phone or computer. We keep this page updated whenever a new version ships.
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
              ) : (
                <div className={styles.platforms}>
                  {linuxFirst ? linux : android}
                  {linuxFirst ? android : linux}
                  <p className={styles.comingSoon}>macOS and Windows builds are coming.</p>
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
