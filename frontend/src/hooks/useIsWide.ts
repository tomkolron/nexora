import { useEffect, useState } from 'react';

/**
 * Returns true when the viewport is wide enough to show the desktop layout.
 */
export function useIsWide(threshold = 560): boolean {
  const measure = () => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia(`(min-width: ${threshold}px)`).matches;
  };

  const [isWide, setIsWide] = useState(measure);

  useEffect(() => {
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
