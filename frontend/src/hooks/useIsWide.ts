import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';

/**
 * Returns true when the viewport is wide enough to show the desktop layout.
 * Always returns false on native Capacitor platforms so phones always get the
 * mobile nav regardless of orientation or logical viewport width.
 */
export function useIsWide(threshold = 560): boolean {
  const [isWide, setIsWide] = useState(() => {
    if (Capacitor.isNativePlatform()) return false;
    return typeof window !== 'undefined' ? window.innerWidth >= threshold : true;
  });

  useEffect(() => {
    if (Capacitor.isNativePlatform()) {
      // SSR initial state may have been true; force mobile on first client render.
      setIsWide(false);
      return;
    }
    const update = () => setIsWide(window.innerWidth >= threshold);
    window.addEventListener('resize', update);
    update();
    return () => window.removeEventListener('resize', update);
  }, [threshold]);

  return isWide;
}
