'use client';

import { useState } from 'react';
import { ApiError } from '../../lib/api';
import home from '../home.module.css';
import styles from './platform.module.css';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** One code field (authenticator code, or also a recovery code) with its error. */
export function CodeForm(props: {
  readonly label: string;
  readonly submitLabel: string;
  readonly allowRecovery: boolean;
  readonly onSubmit: (code: string) => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className={styles.codeForm}
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        props.onSubmit(code.trim()).then(
          () => {
            setBusy(false);
          },
          (err: unknown) => {
            setBusy(false);
            setCode('');
            setError(message(err, 'That did not work'));
          },
        );
      }}
    >
      <label className={styles.codeLabel}>
        {props.label}
        <input
          className={`${home.textInput} ${styles.codeInput}`}
          value={code}
          inputMode={props.allowRecovery ? 'text' : 'numeric'}
          autoComplete="one-time-code"
          autoFocus
          required
          minLength={6}
          maxLength={20}
          onChange={(e) => {
            setCode(e.target.value);
          }}
        />
      </label>
      <button type="submit" className={home.primary} disabled={busy}>
        {props.submitLabel}
      </button>
      {error && (
        <p className={home.error} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
