import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setReturnPath, takeReturnPath } from './auth';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: k => m.get(k) ?? null,
    key: i => Array.from(m.keys())[i] ?? null,
    removeItem: k => { m.delete(k); },
    setItem: (k, v) => { m.set(k, String(v)); },
  };
}

describe('return path after sign-in', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    vi.useRealTimers();
  });

  it('is read once', () => {
    setReturnPath('/profile');
    expect(takeReturnPath()).toBe('/profile');
    expect(takeReturnPath()).toBeNull();
  });

  it('only accepts same-origin paths', () => {
    for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example', 'profile']) {
      setReturnPath(bad);
      expect(takeReturnPath(), bad).toBeNull();
    }
    sessionStorage.setItem('nexora:return-after-sign-in', JSON.stringify({ path: '//evil', at: Date.now() }));
    expect(takeReturnPath()).toBeNull();
  });

  it('expires', () => {
    vi.useFakeTimers();
    setReturnPath('/profile');
    vi.advanceTimersByTime(16 * 60 * 1000);
    expect(takeReturnPath()).toBeNull();
  });
});
