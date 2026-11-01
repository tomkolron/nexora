'use client';
// Camera QR scanning with the browser's BarcodeDetector (Chrome on Android,
// macOS and ChromeOS). Where it's missing, callers just don't offer scanning:
// the phone's own camera app opens the label's link, and the code can be typed.

import { useEffect, useRef, useState } from 'react';

type Detector = { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> };
type DetectorCtor = {
  new (opts: { formats: string[] }): Detector;
  getSupportedFormats?: () => Promise<string[]>;
};

function detectorCtor(): DetectorCtor | null {
  if (typeof window === 'undefined') return null;
  return ((window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector) ?? null;
}

/** Whether this browser can scan QR codes from the camera. */
export async function qrScanSupported(): Promise<boolean> {
  const Ctor = detectorCtor();
  if (!Ctor || !navigator.mediaDevices?.getUserMedia) return false;
  try {
    return (await Ctor.getSupportedFormats?.())?.includes('qr_code') ?? true;
  } catch {
    return false;
  }
}

const SCAN_EVERY_MS = 250;

export default function QrScanner({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const result = useRef(onResult);
  result.current = onResult;

  useEffect(() => {
    const Ctor = detectorCtor();
    if (!Ctor) return;
    const detector = new Ctor({ formats: ['qr_code'] });
    let stream: MediaStream | null = null;
    let timer = 0;
    let live = true;

    const scan = async () => {
      if (!live || !video.current) return;
      try {
        if (video.current.readyState >= 2) {
          const [hit] = await detector.detect(video.current);
          if (hit?.rawValue && live) {
            live = false;
            result.current(hit.rawValue);
            return;
          }
        }
      } catch {
        // A frame that couldn't be read; try the next one.
      }
      timer = window.setTimeout(scan, SCAN_EVERY_MS);
    };

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then(s => {
        stream = s;
        if (!live || !video.current) return;
        video.current.srcObject = s;
        video.current.play().catch(() => {});
        scan();
      })
      .catch(() => setError('Couldn’t open the camera. Allow camera access, or type the code instead.'));

    return () => {
      live = false;
      window.clearTimeout(timer);
      stream?.getTracks().forEach(t => t.stop());
    };
  }, []);

  return (
    <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>
      {error ? (
        <p role="alert" style={{ margin: 0, color: '#ff8a8a', fontSize: 13.5, textAlign: 'center' }}>{error}</p>
      ) : (
        <video
          ref={video}
          muted
          playsInline
          aria-label="Camera: point it at the QR code"
          style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 14, background: '#0d0c11', border: '1px solid #2a2733' }}
        />
      )}
      <button
        type="button"
        onClick={onClose}
        style={{ background: 'none', border: 'none', color: '#b197fc', fontWeight: 600, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' }}
      >
        Cancel
      </button>
    </div>
  );
}
