'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, verifyMagicLink } from '../../../lib/api';
import { useFragmentToken } from '../../../lib/fragment-token';
import styles from '../../home.module.css';
import { Logo } from '../../../components/brand/Logo';

/**
 * Landing page of the magic link. The token is in the URL fragment (never sent to a server or
 * logged) and is only consumed on an explicit click: mail scanners that open the link cannot
 * use it up.
 */
export function VerifyLogin() {
  const router = useRouter();
  // undefined while server-rendering/hydrating; then the token from the fragment (or null).
  const token = useFragmentToken();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const result = await verifyMagicLink(token);
      router.replace(result.returnTo ?? '/account');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not sign in');
      setBusy(false);
    }
  }

  return (
    <main className={styles.page}>
      <Link href="/" className={styles.brand}>
        <Logo height={22} />
      </Link>
      <section className={styles.card} aria-labelledby="confirm-sign-in">
        <h1 id="confirm-sign-in" className={styles.title}>
          Sign in to KLOCKR
        </h1>
        {token === undefined ? null : token === null ? (
          <p className={styles.lead}>
            This link is incomplete. <Link href="/login">Ask for a new sign-in link</Link>.
          </p>
        ) : (
          <>
            <button
              type="button"
              className={styles.primary}
              disabled={busy}
              onClick={() => void confirm()}
              data-testid="confirm-sign-in"
            >
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
            {error && (
              <p role="alert" className={styles.error} data-testid="verify-error">
                {error} <Link href="/login">Ask for a new link</Link>.
              </p>
            )}
          </>
        )}
      </section>
    </main>
  );
}
