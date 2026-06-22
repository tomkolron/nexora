import { useEffect, useState } from 'react';

/**
 * Returns true when the viewport is wide enough to show the desktop layout.
 * In the Tauri app we're always in a windowed environment, so this always
 * uses the real window width (no platform override needed).
 */
export function useIsWide(threshold = 560): boolean {
  const [isWide, setIsWide] = useState(
    () => typeof window !== 'undefined' ? window.innerWidth >= threshold : true,
  );

  useEffect(() => {
    const update = () => setIsWide(window.innerWidth >= threshold);
    window.addEventListener('resize', update);
    update();
    return () => window.removeEventListener('resize', update);
  }, [threshold]);

  return isWide;
}
