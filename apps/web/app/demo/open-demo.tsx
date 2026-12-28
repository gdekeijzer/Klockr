'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Logo } from '../../components/brand/Logo';
import { ApiError, openDemo } from '../../lib/api';
import { useFragmentToken } from '../../lib/fragment-token';
import styles from '../home.module.css';

/**
 * Landing page of a demo link (ADR-0015). Opening is an explicit action: the first opening
 * plans the demo day around that moment, so a mail scanner that loads the page does nothing.
 */
export function OpenDemo() {
  const router = useRouter();
  const token = useFragmentToken();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A dead link needs a new one; anything else (no connection, too busy) is worth trying again.
  async function open(secret: string) {
    setBusy(true);
    setError(null);
    try {
      const { eventId } = await openDemo(secret);
      router.replace(`/demo/${eventId}`);
    } catch (e) {
      setBusy(false);
      setError(
        e instanceof ApiError && [404, 410].includes(e.status)
          ? 'This demo link is invalid or has expired. Ask for a new link.'
          : 'Could not open the demo. Check your connection and try again.',
      );
    }
  }

  return (
    <main className={styles.page}>
      <Link href="/" className={styles.brand}>
        <Logo height={22} />
      </Link>
      <section className={styles.card} aria-labelledby="demo-title">
        <h1 id="demo-title" className={styles.title}>
          Your KLOCKR demo
        </h1>
        <p className={styles.lead}>
          A trade day in full swing: four rooms, running timers and every screen that goes with
          them. Change anything you like. It is your own copy, and nothing is real.
        </p>
        <p className={styles.note}>
          Your changes stay for 48 hours. Open this link after that, and the day starts again.
        </p>
        {token === null ? (
          <p role="alert" className={styles.error}>
            This link is incomplete. Copy the whole link, or ask for a new one.
          </p>
        ) : (
          <button
            type="button"
            className={styles.primary}
            disabled={!token || busy}
            onClick={() => {
              if (token) void open(token);
            }}
            data-testid="open-demo"
          >
            {busy ? 'Opening…' : 'Open the demo'}
          </button>
        )}
        {error && (
          <p role="alert" className={styles.error} data-testid="demo-error">
            {error}
          </p>
        )}
      </section>
    </main>
  );
}
