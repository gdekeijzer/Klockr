'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { acceptInvitation, ApiError } from '../../lib/api';
import { useFragmentToken } from '../../lib/fragment-token';
import styles from '../home.module.css';
import { Logo } from '../../components/brand/Logo';

/**
 * Landing page of a member invitation. The invitation is single-use, so it is only accepted on
 * an explicit click (mail scanners that open the link cannot use it up). Accepting signs this
 * browser in as the invited address.
 */
export function AcceptInvite() {
  const router = useRouter();
  const token = useFragmentToken();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function accept() {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const result = await acceptInvitation(token);
      router.replace(
        result.scope.kind === 'show' ? `/show/${result.scope.id}` : `/event/${result.scope.id}`,
      );
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not accept the invitation');
      setBusy(false);
    }
  }

  return (
    <main className={styles.page}>
      <Link href="/" className={styles.brand}>
        <Logo height={22} />
      </Link>
      <section className={styles.card} aria-labelledby="accept-invite">
        <h1 id="accept-invite" className={styles.title}>
          You are invited
        </h1>
        {token === undefined ? null : token === null ? (
          <p className={styles.lead}>This link is incomplete. Ask for a new invitation.</p>
        ) : (
          <>
            <p className={styles.lead}>Accepting signs you in with the invited e-mail address.</p>
            <button
              type="button"
              className={styles.primary}
              disabled={busy}
              onClick={() => void accept()}
              data-testid="accept-invite"
            >
              {busy ? 'Accepting…' : 'Accept invitation'}
            </button>
            {error && (
              <p role="alert" className={styles.error} data-testid="invite-error">
                {error} <Link href="/login">Sign in</Link>.
              </p>
            )}
          </>
        )}
      </section>
    </main>
  );
}
