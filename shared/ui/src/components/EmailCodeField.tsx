'use client';

import styles from './LoginSignup.module.css';

/** Digits only, at most six: what the emailed codes look like. */
export const cleanCode = (raw: string) => raw.replace(/\D/g, '').slice(0, 6);

/** The six-digit code from a verification or password-reset email. */
export default function EmailCodeField({ value, onChange, disabled, autoFocus }: {
  value: string;
  onChange: (code: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <div className={styles.field}>
      <label className={styles.label} htmlFor="auth-code">Code</label>
      <input
        id="auth-code" className={`${styles.input} ${styles.codeInput}`}
        type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*"
        maxLength={6} placeholder="000000" required autoFocus={autoFocus}
        value={value} onChange={e => onChange(cleanCode(e.target.value))} disabled={disabled}
      />
    </div>
  );
}
