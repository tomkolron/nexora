import { describe, expect, it } from 'vitest';
import { shouldClose } from './swipeToClose';

describe('swipe down to close a sheet', () => {
  it('closes after a long enough drag', () => {
    expect(shouldClose(130, 600, 700)).toBe(true);
    expect(shouldClose(80, 600, 700)).toBe(false);
  });

  it('a short sheet needs less: under a third of its height', () => {
    expect(shouldClose(80, 600, 240)).toBe(true);
  });

  it('a quick flick closes it, a slow nudge or an upward drag does not', () => {
    expect(shouldClose(60, 80, 700)).toBe(true);
    expect(shouldClose(60, 400, 700)).toBe(false);
    expect(shouldClose(30, 20, 700)).toBe(false);
    expect(shouldClose(-50, 50, 700)).toBe(false);
  });
});
