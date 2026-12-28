'use client';

import type { DemoState } from '@klockr/contracts';
import { useState } from 'react';
import { ApiError, restartDemo } from '../../lib/api';
import styles from './demo.module.css';

/** "Start the day again", asked for twice: it undoes everything the visitor changed. */
export function RestartDemo(props: {
  readonly eventId: string;
  readonly onRestarted?: (state: DemoState) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const state = await restartDemo(props.eventId);
      setAsking(false);
      props.onRestarted?.(state);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start the day again');
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className={styles.restart}>
      {asking ? (
        <>
          <span>Your changes to this demo will be undone.</span>
          <button
            type="button"
            className={styles.button}
            disabled={busy}
            onClick={() => void run()}
            data-testid="demo-restart-confirm"
          >
            {busy ? 'Starting…' : 'Start again'}
          </button>
          <button
            type="button"
            className={styles.quiet}
            disabled={busy}
            onClick={() => {
              setAsking(false);
            }}
          >
            Cancel
          </button>
        </>
      ) : (
        <button
          type="button"
          className={styles.button}
          onClick={() => {
            setAsking(true);
          }}
          data-testid="demo-restart"
        >
          Start the day again
        </button>
      )}
      {error && (
        <span role="alert" className={styles.error}>
          {error}
        </span>
      )}
    </span>
  );
}
