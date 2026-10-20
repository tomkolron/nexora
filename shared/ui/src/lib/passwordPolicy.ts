// Password rules for email + password accounts. Mirrors
// backend/src/users/password.rs (the authority) so the forms can show problems
// before submitting: a minimum length, no composition rules (NIST SP 800-63B),
// and a block-list of passwords that are guessed first.

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

const COMMON_PASSWORDS = new Set([
  '1234567890', '12345678910', '123456789012', '0123456789', '0987654321',
  '1q2w3e4r5t', '1qaz2wsx3edc', 'qwertyuiop', 'asdfghjkl;', 'qwerty1234',
  'qwerty12345', 'qwerty123456', 'password12', 'password123', 'password1234',
  'passw0rd123', 'p@ssw0rd123', 'iloveyou123', 'letmein123', 'welcome123',
  'admin12345', 'administrator', 'abc1234567', 'abcdefghij', 'football123',
  'baseball123', 'starwars123', 'sunshine123', 'princess123', 'superman123',
  'trustno1234', 'changeme123', 'nexora1234', 'nexora12345', 'smarthome123',
]);

// Characters, not UTF-16 code units — matches Rust's chars().count().
const length = (s: string) => Array.from(s).length;

export type PasswordCheck = { label: string; ok: boolean };

/** The live checklist shown under a new-password field. */
export function passwordChecks(password: string, email = ''): PasswordCheck[] {
  const lowered = password.toLowerCase();
  const mail = email.trim().toLowerCase();
  const local = mail.split('@')[0] ?? '';
  return [
    { label: `At least ${PASSWORD_MIN_LENGTH} characters`, ok: length(password) >= PASSWORD_MIN_LENGTH },
    {
      label: 'Not a common or repetitive password',
      ok: password.length > 0 && !COMMON_PASSWORDS.has(lowered) && new Set(Array.from(password)).size > 1,
    },
    {
      label: 'Not your email address',
      ok: password.length > 0 && (!mail || (lowered !== mail && lowered !== local)),
    },
  ];
}

/** The first problem with a new password, or null if the server will accept it. */
export function passwordProblem(password: string, email = ''): string | null {
  const len = length(password);
  if (len < PASSWORD_MIN_LENGTH) return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (len > PASSWORD_MAX_LENGTH) return `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`;
  if (password.trim() === '') return "Password can't be only spaces.";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(password)) return "Password contains characters that aren't allowed.";
  if (new Set(Array.from(password)).size === 1) return "Password can't be one repeated character.";
  const lowered = password.toLowerCase();
  const mail = email.trim().toLowerCase();
  if (mail && (lowered === mail || lowered === mail.split('@')[0])) return "Password can't be your email address.";
  if (COMMON_PASSWORDS.has(lowered)) return 'That password is too common. Choose another.';
  return null;
}
