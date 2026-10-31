import { describe, expect, it } from 'vitest';
import { apiErrorMessage } from './apiError';

describe('apiErrorMessage', () => {
  it("prefers the backend's error text", () => {
    expect(apiErrorMessage({ response: { status: 400, data: { error: 'Invalid API key' } } }, 'fb'))
      .toBe('Invalid API key');
  });

  it('prefers the readable message over a machine code', () => {
    expect(apiErrorMessage({ response: { status: 403, data: { error: 'forbidden', message: 'Only the owner can do that.' } } }, 'fb'))
      .toBe('Only the owner can do that.');
  });

  it('explains an expired session', () => {
    expect(apiErrorMessage({ response: { status: 401, data: {} } }, 'fb')).toMatch(/sign in again/);
  });

  it('reports a network failure', () => {
    expect(apiErrorMessage({ message: 'Network Error' }, 'fb')).toBe("Couldn't reach the server (Network Error).");
  });

  it('falls back for anything else', () => {
    expect(apiErrorMessage({ response: { status: 500, data: '' } }, 'fb')).toBe('fb');
    expect(apiErrorMessage({ response: { status: 503, data: { error: '  ' } } }, 'fb')).toBe('fb');
    expect(apiErrorMessage(undefined, 'fb')).toBe('fb');
  });
});
