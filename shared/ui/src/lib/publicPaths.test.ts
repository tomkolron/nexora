import { describe, expect, it } from 'vitest';
import { isPublicPath } from './publicPaths';

describe('isPublicPath', () => {
  it('lets signed-out visitors stay on the landing, auth and download pages', () => {
    for (const p of ['/', '/login', '/login/', '/signup', '/reset-password', '/invite', '/setup', '/download/', '/releases/latest']) {
      expect(isPublicPath(p)).toBe(true);
    }
  });

  it('keeps the app itself behind sign-in', () => {
    for (const p of ['/dashboard', '/rooms/view', '/devices', '/loginx', '/releases']) {
      expect(isPublicPath(p)).toBe(false);
    }
  });
});
