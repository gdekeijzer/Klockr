'use client';

import type { PlatformDemo } from '@klockr/contracts';
import { useEffect, useState } from 'react';
import { createPlatformDemo, demoUrl, fetchPlatformDemos } from '../../../lib/api';
import home from '../../home.module.css';
import { message, sessionGone, time, usePlatform } from '../platform-context';
import styles from '../platform.module.css';

/**
 * ADR-0015: make a demo Event for a customer and copy its link. The link is shown once, because
 * only its hash is stored; a lost link means making a new demo.
 */
export default function PlatformDemosPage() {
  const { version, sessionEnded, can, refresh, me } = usePlatform();
  const [demos, setDemos] = useState<readonly PlatformDemo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [customer, setCustomer] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ customer: string; url: string; copied: boolean } | null>(null);

  useEffect(() => {
    if (!me.demos) return;
    fetchPlatformDemos().then(
      (r) => {
        setDemos(r.demos);
      },
      (e: unknown) => {
        if (sessionGone(e)) sessionEnded();
        else setError(message(e, 'Could not load demos'));
      },
    );
  }, [version, sessionEnded, me.demos]);

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      return true;
    } catch {
      return false; // The link stays on screen to copy by hand.
    }
  };

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const r = await createPlatformDemo(customer);
      const url = demoUrl(r.token);
      setMade({ customer: r.demo.customer, url, copied: await copy(url) });
      setCustomer('');
      refresh();
    } catch (e) {
      if (sessionGone(e)) sessionEnded();
      else setError(message(e, 'Could not make the demo'));
    } finally {
      setBusy(false);
    }
  }

  if (!me.demos) {
    return (
      <>
        <h1 className={styles.title}>Demos</h1>
        <p className={styles.muted}>Demos are switched off in this environment.</p>
      </>
    );
  }

  return (
    <>
      <h1 className={styles.title}>Demos</h1>
      {error && (
        <p role="alert" className={home.error}>
          {error}
        </p>
      )}
      {can('platform.demo.manage') && (
        <section className={styles.panel} aria-label="New demo">
          <span className="label">New demo</span>
          <p className={styles.muted}>
            The customer gets their own copy of a trade day with four rooms. The day starts when
            they first open the link. The link works for 14 days.
          </p>
          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <input
              className={home.textInput}
              value={customer}
              maxLength={80}
              required
              placeholder="Customer name"
              aria-label="Customer name"
              onChange={(e) => {
                setCustomer(e.target.value);
              }}
            />
            <button type="submit" className={home.primary} disabled={busy}>
              {busy ? 'Making…' : 'Create and copy link'}
            </button>
          </form>
          {made && (
            <div className={styles.confirm} data-testid="demo-made">
              <p role="status">
                <strong>Demo for {made.customer}.</strong>{' '}
                {made.copied ? 'The link is copied.' : 'Copy the link below.'} It is shown only now.
              </p>
              <input
                className={home.textInput}
                readOnly
                value={made.url}
                aria-label="Demo link"
                data-testid="demo-link"
                onFocus={(e) => {
                  e.target.select();
                }}
              />
              <button
                type="button"
                className={home.secondary}
                onClick={() => {
                  void copy(made.url).then((copied) => {
                    setMade({ ...made, copied });
                  });
                }}
              >
                Copy again
              </button>
            </div>
          )}
        </section>
      )}
      <section className={styles.panel} aria-label="Demos">
        <span className="label">Demos</span>
        {demos?.length === 0 && <p className={styles.muted}>No demos yet.</p>}
        <ul className={styles.list} data-testid="demo-list">
          {demos?.map((d) => (
            <li key={d.id} className={styles.row}>
              <strong>{d.customer}</strong>
              <span className={styles.muted}>
                {d.lastOpenedAt === null ? 'Not opened yet' : `Last opened ${time(d.lastOpenedAt)}`}
              </span>
              <span className={styles.muted}>Link ends {time(d.expiresAt)}</span>
              <span className={styles.muted}>Made by {d.createdBy}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
