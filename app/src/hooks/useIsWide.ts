import { useEffect, useState } from 'react';

const isTauri = () => typeof window !== 'undefined' && Boolean((window as any).__TAURI__);

function matches(threshold: number): boolean {
  if (typeof window === 'undefined') return false;
  if (isTauri()) return false;
  return window.matchMedia(`(min-width: ${threshold}px)`).matches;
}

/**
 * Returns true when the viewport is wide enough to show the desktop layout.
 * On native (Tauri mobile) builds we always force the narrow layout regardless
 * of the reported viewport size so the mobile navigation is used.
 */
export function useIsWide(threshold = 900): boolean {
  const [isWide, setIsWide] = useState(() => matches(threshold));

  useEffect(() => {
    if (typeof window === 'undefined') return;

    if (isTauri()) {
      setIsWide(false);
      return;
    }

    const media = window.matchMedia(`(min-width: ${threshold}px)`);
    const update = (target: MediaQueryList | MediaQueryListEvent) => {
      if ('matches' in target) {
        setIsWide(target.matches);
      } else {
        setIsWide(media.matches);
      }
    };

    update(media);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [threshold]);

  return isWide;
}
