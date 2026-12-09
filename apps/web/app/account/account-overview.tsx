'use client';

import type { MeResponse } from '@klockr/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { fetchMe, logout } from '../../lib/api';
import styles from '../home.module.css';
import { Logo } from '../../components/brand/Logo';

const ROLE_LABEL = { owner: 'Owner', master: 'Master', operator: 'Operator', viewer: 'Viewer' };

/** The Shows and Events the logged-in Account has access to. */
export function AccountOverview() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponse | null | undefined>(undefined);

  useEffect(() => {
    fetchMe().then(setMe, () => {
      setMe(null);
    });
  }, []);

  useEffect(() => {
    if (me === null) router.replace('/login?returnTo=/account');
  }, [me, router]);

  if (!me) return <main className={styles.page} aria-busy="true" />;

  const events = me.scopes.filter((s) => s.kind === 'event');
  const shows = me.scopes.filter((s) => s.kind === 'show');
  return (
    <main className={styles.page}>
      <Link href="/" className={styles.brand}>
        <Logo height={22} />
      </Link>
      <section className={styles.wide} aria-labelledby="your-shows">
        <div className={styles.row}>
          <h1 id="your-shows" className={styles.title}>
            Your Shows and Events
          </h1>
          <span className={styles.note} data-testid="account-email">
            {me.account.email}
          </span>
          {me.support.platformAdmin && (
            <Link href="/platform" className={styles.note} data-testid="support-link">
              Support portal
            </Link>
          )}
          <button
            type="button"
            className={styles.secondary}
            onClick={() => {
              void logout().then(() => {
                router.replace('/');
              });
            }}
          >
            Sign out
          </button>
        </div>
        {me.scopes.length === 0 && (
          <p className={styles.lead}>
            Nothing here yet. Create a <Link href="/">Quick Timer</Link> or{' '}
            <Link href="/event/new">plan an Event</Link>, then choose Claim to keep it in your
            account.
          </p>
        )}
        {events.length > 0 && (
          <>
            <h2 className="label">Events</h2>
            <ul className={styles.list} data-testid="account-events">
              {events.map((s) => (
                <li key={s.grantId}>
                  <Link href={`/event/${s.id}`}>{s.title}</Link>
                  <span className={styles.note}>{ROLE_LABEL[s.role]}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {shows.length > 0 && (
          <>
            <h2 className="label">Shows</h2>
            <ul className={styles.list} data-testid="account-shows">
              {shows.map((s) => (
                <li key={s.grantId}>
                  <Link href={`/show/${s.id}/master`}>{s.title}</Link>
                  <span className={styles.note}>
                    {s.event ? `${s.event.name} · ` : ''}
                    {ROLE_LABEL[s.role]}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </main>
  );
}
