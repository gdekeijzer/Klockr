'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ApiError, confirmEmailChange } from '../../../lib/api';
import { useFragmentToken } from '../../../lib/fragment-token';
import styles from '../../home.module.css';
import { Logo } from '../../../components/brand/Logo';

/**
 * V1.1 slice 11b: confirm a new sign-in address (requested by KLOCKR support). The token is in
 * the URL fragment and is only used on an explicit click, so a mail scanner cannot use it up.
 */
export function ConfirmEmail() {
  const token = useFragmentToken();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      setDone((await confirmEmailChange(token)).email);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not confirm the address');
      setBusy(false);
    }
  }

  return (
    <main className={styles.page}>
      <Link href="/" className={styles.brand}>
        <Logo height={22} />
      </Link>
      <section className={styles.card} aria-labelledby="confirm-email">
        <h1 id="confirm-email" className={styles.title}>
          Confirm your new sign-in address
        </h1>
        {done ? (
          <p className={styles.lead} role="status" data-testid="email-confirmed">
            Done. From now on, sign in with <strong>{done}</strong>.{' '}
            <Link href="/login">Sign in</Link>
          </p>
        ) : token === undefined ? null : token === null ? (
          <p className={styles.lead}>This link is incomplete. Ask KLOCKR support for a new one.</p>
        ) : (
          <>
            <button
              type="button"
              className={styles.primary}
              disabled={busy}
              onClick={() => void confirm()}
              data-testid="confirm-email"
            >
              {busy ? 'Confirming…' : 'Confirm this address'}
            </button>
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
          </>
        )}
      </section>
    </main>
  );
}
