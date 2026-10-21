'use client';
// Bottom sheets on phones show a grab handle: dragging the sheet down closes
// it. A drag starts from the handle / header area, or from anywhere in the
// sheet while its content is scrolled to the top, so scrolling still works.
import { useEffect, useRef, useState } from 'react';

/** Drag starts anywhere within this many px of the sheet's top edge. */
const HANDLE_ZONE_PX = 64;
/** How far down (px) before letting go closes the sheet... */
const CLOSE_DISTANCE_PX = 110;
/** ...or how fast (px/ms) a shorter flick has to be. */
const CLOSE_VELOCITY = 0.55;
/** Movement (px) before deciding whether this is a vertical drag at all. */
const SLOP_PX = 8;

/** Whether letting go here should close the sheet. */
export function shouldClose(dy: number, ms: number, height: number): boolean {
  if (dy <= 0) return false;
  if (dy > Math.min(CLOSE_DISTANCE_PX, height * 0.3)) return true;
  return dy > 40 && dy / Math.max(ms, 1) > CLOSE_VELOCITY;
}

// The nearest scrollable box between the touch and the sheet (inclusive).
function scrollerOf(target: EventTarget | null, sheet: HTMLElement): HTMLElement | null {
  for (let el = target as HTMLElement | null; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1) {
      const oy = getComputedStyle(el).overflowY;
      if (oy === 'auto' || oy === 'scroll') return el;
    }
    if (el === sheet) break;
  }
  return null;
}

// Controls that own their own drags (sliders, text fields, the code editor).
function ownsDrag(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(el?.closest?.('input, textarea, select, [role="slider"], .cm-editor, [data-no-swipe]'));
}

/** Returns a ref for the sheet element; `enabled` is false where it isn't a bottom sheet. */
export function useSwipeToClose<T extends HTMLElement = HTMLElement>(onClose: () => void, enabled = true) {
  // State, not a ref: sheets render only while open, so the element can
  // appear long after this hook first runs, and the listeners must follow it.
  const [sheet, setSheet] = useState<T | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!sheet || !enabled) return;
    sheet.setAttribute('data-swipe-sheet', '');
    let startX = 0, startY = 0, startT = 0, dy = 0;
    let phase: 'idle' | 'maybe' | 'drag' = 'idle';
    let savedTransition = '';
    // Moved with the `translate` property, not `transform`: it composes with
    // whatever transform the sheet already has, and animation libraries
    // (Chakra's modals) that rewrite `transform` leave it alone.
    const settle = (transition: string, translate: string) => {
      sheet.style.transition = transition;
      sheet.style.translate = translate;
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || ownsDrag(e.target)) { phase = 'idle'; return; }
      const t = e.touches[0];
      const top = sheet.getBoundingClientRect().top;
      const inHandle = t.clientY - top < HANDLE_ZONE_PX;
      const scroller = scrollerOf(e.target, sheet);
      if (!inHandle && scroller && scroller.scrollTop > 0) { phase = 'idle'; return; }
      startX = t.clientX; startY = t.clientY; startT = Date.now(); dy = 0;
      phase = 'maybe';
    };

    const onMove = (e: TouchEvent) => {
      if (phase === 'idle') return;
      const t = e.touches[0];
      const ddx = t.clientX - startX, ddy = t.clientY - startY;
      if (phase === 'maybe') {
        if (Math.abs(ddx) < SLOP_PX && Math.abs(ddy) < SLOP_PX) return;
        // Up or sideways: a scroll or a control's own gesture, not ours.
        if (ddy <= 0 || Math.abs(ddx) > Math.abs(ddy)) { phase = 'idle'; return; }
        phase = 'drag';
        savedTransition = sheet.style.transition;
      }
      e.preventDefault();
      dy = Math.max(0, ddy);
      settle('none', `0 ${dy}px`);
    };

    const onEnd = () => {
      if (phase !== 'drag') { phase = 'idle'; return; }
      phase = 'idle';
      if (shouldClose(dy, Date.now() - startT, sheet.offsetHeight)) {
        // Slide it the rest of the way, hide it, then close. Whoever owns the
        // sheet unmounts it or applies its own closed styles; ours are put
        // back afterwards, for sheets that stay mounted while closed.
        settle('translate 0.17s ease-in', '0 110%');
        setTimeout(() => {
          const opacity = sheet.style.opacity;
          sheet.style.opacity = '0';
          closeRef.current();
          setTimeout(() => {
            sheet.style.opacity = opacity;
            settle(savedTransition, '');
          }, 450);
        }, 160);
      } else {
        settle('translate 0.2s cubic-bezier(0.2,0.8,0.2,1)', '');
        setTimeout(() => { if (phase === 'idle') sheet.style.transition = savedTransition; }, 220);
      }
    };

    sheet.addEventListener('touchstart', onStart, { passive: true });
    sheet.addEventListener('touchmove', onMove, { passive: false });
    sheet.addEventListener('touchend', onEnd);
    sheet.addEventListener('touchcancel', onEnd);
    return () => {
      sheet.removeAttribute('data-swipe-sheet');
      sheet.removeEventListener('touchstart', onStart);
      sheet.removeEventListener('touchmove', onMove);
      sheet.removeEventListener('touchend', onEnd);
      sheet.removeEventListener('touchcancel', onEnd);
    };
  }, [sheet, enabled]);

  return setSheet;
}
