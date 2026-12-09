'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, redeemRoleLink } from '../../lib/api';
import { useFragmentToken } from '../../lib/fragment-token';
import styles from '../home.module.css';
import { Logo } from '../../components/brand/Logo';

/**
 * Landing page of a temporary role link (ADR-0012 §7). The secret moves from the URL fragment
 * into a scoped HttpOnly cookie; then the browser opens the Show or Event with that role.
 * No account needed. A role link is not single-use, so it is redeemed right away.
 */
export function JoinWithLink() {
  const router = useRouter();
  const token = useFragmentToken();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    redeemRoleLink(token).then(
      (r) => {
        const base = r.scope.kind === 'show' ? `/show/${r.scope.id}` : `/event/${r.scope.id}`;
        router.replace(r.scope.kind === 'show' && r.role === 'master' ? `${base}/master` : base);
      },
      (e: unknown) => {
        setError(e instanceof ApiError ? e.message : 'Could not open this link');
      },
    );
  }, [token, router]);

  return (
    <main className={styles.page}>
      <Link href="/" className={styles.brand}>
        <Logo height={22} />
      </Link>
      <section className={styles.card} aria-labelledby="join-title">
        <h1 id="join-title" className={styles.title}>
          Joining the production…
        </h1>
        {token === null && (
          <p className={styles.lead}>This link is incomplete. Ask for a new link.</p>
        )}
        {error && (
          <p role="alert" className={styles.error} data-testid="join-error">
            {error} Ask the production for a new link.
          </p>
        )}
      </section>
    </main>
  );
}
