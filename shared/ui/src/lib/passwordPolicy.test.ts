import { describe, expect, it } from 'vitest';
import { passwordChecks, passwordProblem } from './passwordPolicy';

// Keep in step with backend/src/users/password.rs::tests::password_policy.
describe('passwordProblem', () => {
  const email = 'alice@example.com';

  it('accepts long, uncommon passwords', () => {
    expect(passwordProblem('correct horse battery', email)).toBeNull();
    expect(passwordProblem('Tr0ub4dor&3x', email)).toBeNull();
    expect(passwordProblem('éèêëéèêëéè', email)).toBeNull();
  });

  it('rejects what the server rejects', () => {
    for (const pw of [
      'short', '123456789', 'x'.repeat(129), 'aaaaaaaaaaaa', '          ',
      'Password123', 'ALICE@EXAMPLE.COM', 'tab\tinside pw', 'ééééééééé',
    ]) {
      expect(passwordProblem(pw, email), pw).not.toBeNull();
    }
    expect(passwordProblem('alicealice', 'alicealice@example.com')).not.toBeNull();
  });
});

describe('passwordChecks', () => {
  it('reports each rule', () => {
    expect(passwordChecks('', 'a@b.co').every(c => !c.ok)).toBe(true);
    expect(passwordChecks('correct horse battery', 'a@b.co').every(c => c.ok)).toBe(true);
    const [len, common, mail] = passwordChecks('password123', 'password123@b.co');
    expect([len.ok, common.ok, mail.ok]).toEqual([true, false, false]);
  });
});
