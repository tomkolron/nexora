import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';

/**
 * Returns true when the viewport is wide enough to show the desktop layout.
 * Always returns false on native Capacitor platforms so phones always get the
 * mobile nav regardless of orientation or logical viewport width.
 */
export function useIsWide(threshold = 560): boolean {
  const measure = () => {
    if (Capacitor.isNativePlatform()) return false;
    if (typeof window === 'undefined') return false;
    return window.matchMedia(`(min-width: ${threshold}px)`).matches;
  };

  const [isWide, setIsWide] = useState(measure);

  useEffect(() => {
    if (Capacitor.isNativePlatform()) {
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
