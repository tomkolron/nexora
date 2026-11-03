import { describe, expect, it } from 'vitest';
import { currentConfirm, requestConfirm, settleConfirm, subscribeConfirm, typedMatches } from './confirm';

describe('confirm dialog store', () => {
  it('resolves with the answer and closes', async () => {
    const answer = requestConfirm({ title: 'Delete Porch light?' });
    expect(currentConfirm()?.title).toBe('Delete Porch light?');
    settleConfirm(true);
    await expect(answer).resolves.toBe(true);
    expect(currentConfirm()).toBeNull();
  });

  it('cancel resolves false', async () => {
    const answer = requestConfirm({ title: 'Delete?' });
    settleConfirm(false);
    await expect(answer).resolves.toBe(false);
  });

  it('a second confirm cancels the first instead of leaving it hanging', async () => {
    const first = requestConfirm({ title: 'First' });
    const second = requestConfirm({ title: 'Second' });
    await expect(first).resolves.toBe(false);
    expect(currentConfirm()?.title).toBe('Second');
    settleConfirm(true);
    await expect(second).resolves.toBe(true);
  });

  it('tells subscribers when it opens and closes', () => {
    let calls = 0;
    const off = subscribeConfirm(() => { calls++; });
    void requestConfirm({ title: 'x' });
    settleConfirm(false);
    off();
    void requestConfirm({ title: 'y' });
    settleConfirm(false);
    expect(calls).toBe(2);
  });

  it('settling with nothing open does nothing', () => {
    expect(() => settleConfirm(true)).not.toThrow();
  });
});

describe('type to confirm', () => {
  it('ignores case and surrounding spaces', () => {
    expect(typedMatches(' delete ', 'DELETE')).toBe(true);
    expect(typedMatches('My Home', 'my home')).toBe(true);
  });

  it('needs the whole word', () => {
    expect(typedMatches('DEL', 'DELETE')).toBe(false);
    expect(typedMatches('', 'DELETE')).toBe(false);
  });
});
