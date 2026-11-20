import { describe, expect, it } from 'vitest';
import { formatSetupCode, parsePanelLink, parseSetupCode } from './units';

describe('parseSetupCode', () => {
  it('reads the code out of the label URL', () => {
    expect(parseSetupCode('https://mqtt.trackbudget.app/setup?c=QMARW8A4P66X')).toBe('QMARW8A4P66X');
  });

  it('takes the printed code however it was typed', () => {
    expect(parseSetupCode('QMAR-W8A4-P66X')).toBe('QMARW8A4P66X');
    expect(parseSetupCode(' qmar w8a4 p66x ')).toBe('QMARW8A4P66X');
  });

  it('forgives lookalike letters like the server does', () => {
    expect(parseSetupCode('o1il-abcd-efgh')).toBe('0111ABCDEFGH');
  });

  it('rejects anything that cannot be a code', () => {
    expect(parseSetupCode('')).toBeNull();
    expect(parseSetupCode('QMAR-W8A4')).toBeNull();
    expect(parseSetupCode('QMAR-W8A4-P66U')).toBeNull();
    expect(parseSetupCode('https://example.com/other')).toBeNull();
  });
});

describe('formatSetupCode', () => {
  it('groups by four', () => {
    expect(formatSetupCode('QMARW8A4P66X')).toBe('QMAR-W8A4-P66X');
  });
});

describe('parsePanelLink', () => {
  it('reads the Bluetooth name out of a wall panel\'s QR', () => {
    expect(parsePanelLink('com.nexora.app://add?ble=Nexora%20FB857C')).toBe('Nexora FB857C');
    expect(parsePanelLink('  com.nexora.app://add?ble=Nexora%20FB857C\n')).toBe('Nexora FB857C');
  });

  it('ignores setup codes, sign-in callbacks and links without a name', () => {
    expect(parsePanelLink('https://mqtt.trackbudget.app/setup?c=ABCD2345EFGH')).toBeNull();
    expect(parsePanelLink('com.nexora.app://callback?code=x')).toBeNull();
    expect(parsePanelLink('com.nexora.app://add')).toBeNull();
    expect(parsePanelLink('ABCD-2345-EFGH')).toBeNull();
  });
});
