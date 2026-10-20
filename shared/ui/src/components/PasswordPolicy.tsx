import { passwordChecks, passwordProblem } from '../lib/passwordPolicy';

interface PasswordPolicyProps {
  password: string;
  /** The account's email, so "not your email" can be checked. */
  email?: string;
}

/** True when the server will accept `password` as a new password. */
const validatePassword = (password: string, email = ''): boolean => passwordProblem(password, email) === null;

const visuallyHidden = {
  position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap',
} as const;

/** Live checklist under a new-password field. Hidden until the user types. */
export default function PasswordPolicy({ password, email = '' }: PasswordPolicyProps) {
  if (password.length === 0) return null;
  return (
    <ul
      aria-label="Password requirements"
      style={{ listStyle: 'none', margin: '2px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}
    >
      {passwordChecks(password, email).map(check => (
        <li
          key={check.label}
          style={{
            display: 'flex', alignItems: 'center', gap: 8,
            fontSize: 12.5, color: check.ok ? '#62d580' : '#9aa1ad',
            fontFamily: 'var(--font-manrope, system-ui, sans-serif)',
          }}
        >
          <span aria-hidden style={{ width: 14, textAlign: 'center', fontWeight: 800 }}>
            {check.ok ? '✓' : '•'}
          </span>
          <span>{check.label}</span>
          <span style={visuallyHidden}>{check.ok ? '(met)' : '(not met)'}</span>
        </li>
      ))}
    </ul>
  );
}

export { validatePassword };
