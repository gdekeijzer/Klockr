'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, fetchNotice, startDemo } from '../../lib/api';
import styles from './demo.module.css';

/**
 * ADR-0015, step 3: the second choice on the landing page. One line, only where and while
 * visitors may start a demo themselves; the Quick Timer stays the main action.
 */
export function StartDemo() {
  const router = useRouter();
  const [offered, setOffered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchNotice().then(
      (n) => {
        setOffered(n.selfServiceDemos);
      },
      () => undefined, // Without an answer there is nothing to offer.
    );
  }, []);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const { eventId } = await startDemo(navigator.language.startsWith('nl') ? 'nl' : 'en');
      router.push(`/demo/${eventId}`);
    } catch (e) {
      setBusy(false);
      setError(e instanceof ApiError ? e.message : 'Could not start the demo');
    }
  }

  // The line keeps its place, so nothing jumps when the answer arrives.
  return (
    <div className={styles.start}>
      {offered && (
        <p>
          Want to see a full event first?{' '}
          <button
            type="button"
            className={styles.link}
            disabled={busy}
            onClick={() => void start()}
            data-testid="start-demo"
          >
            {busy ? 'Starting the demo…' : 'Step into a running demo'}
          </button>
        </p>
      )}
      {offered && <p className={styles.startNote}>Four rooms, no account, yours for 48 hours.</p>}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
