'use client';

import type { AbuseKindDto, PlatformAbuseResponse } from '@klockr/contracts';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { fetchPlatformAbuse } from '../../../lib/api';
import home from '../../home.module.css';
import { message, sessionGone, time, usePlatform } from '../platform-context';
import styles from '../platform.module.css';

const ABUSE_LABEL: Readonly<Record<AbuseKindDto, string>> = {
  anonymous_show: 'Anonymous Shows',
  anonymous_event: 'Anonymous Events',
  rate_limited: 'Rate limited',
  self_service_demo: 'Demos started',
  handshake_rejected: 'Handshakes refused',
  magic_link: 'Sign-in links',
  sign_in_failed: 'Failed sign-ins',
};
const KINDS = Object.keys(ABUSE_LABEL) as AbuseKindDto[];

/**
 * V1.1 slice 11d: abuse signals (§5.6, decision D7) — signals only, nothing is blocked
 * automatically. Clients are day-salted hashes (no addresses, not linkable across days); act on
 * an account from its page (block, sign out everywhere, revoke access).
 */
export default function PlatformAbusePage() {
  const { version, sessionEnded } = usePlatform();
  const [data, setData] = useState<PlatformAbuseResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchPlatformAbuse().then(setData, (e: unknown) => {
      if (sessionGone(e)) sessionEnded();
      else setError(message(e, 'Could not load abuse signals'));
    });
  }, [version, sessionEnded]);

  if (!data) return error ? <p className={home.error}>{error}</p> : null;
  const limit = data.thresholds.perClientDay;
  const cell = (kind: AbuseKindDto, n: number | undefined, perClient: boolean) => {
    const over = perClient && n !== undefined && n >= (limit[kind] ?? Infinity);
    return (
      <td key={kind} className={over ? styles.flagged : undefined}>
        {n ?? '·'}
      </td>
    );
  };
  const header = (
    <tr>
      <th scope="col">Day</th>
      {KINDS.map((k) => (
        <th key={k} scope="col">
          {ABUSE_LABEL[k]}
        </th>
      ))}
    </tr>
  );

  return (
    <>
      <h1 className={styles.title}>Abuse signals</h1>
      <p className={styles.muted}>
        Signals only: nothing is blocked automatically. Clients are counted per UTC day under a hash
        that changes every day, so the same client cannot be followed across days and no address is
        stored. Counters are kept 14 days.
      </p>

      <section className={styles.panel} aria-label="Clients" data-testid="abuse-clients">
        <span className="label">Busiest clients per day</span>
        {data.clients.length === 0 ? (
          <p className={styles.muted}>No activity counted.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Day · client</th>
                  {KINDS.map((k) => (
                    <th key={k} scope="col">
                      {ABUSE_LABEL[k]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.clients.map((c) => (
                  <tr
                    key={`${c.day}:${c.client}`}
                    data-testid="abuse-client-row"
                    data-flagged={c.flags.length > 0}
                  >
                    <td>
                      {c.day} · <span className={styles.mono}>{c.client}</span>
                      {c.flags.length > 0 && (
                        <>
                          {' '}
                          <span className={styles.badgeWarning}>signal</span>
                        </>
                      )}
                    </td>
                    {KINDS.map((k) => cell(k, c.counts[k], true))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className={styles.muted}>
          A count turns amber at its threshold per client per day:{' '}
          {KINDS.map((k) => `${ABUSE_LABEL[k]} ${String(limit[k] ?? '—')}`).join(' · ')}.
        </p>
      </section>

      <section className={styles.panel} aria-label="Accounts" data-testid="abuse-accounts">
        <span className="label">Accounts creating or claiming many Shows/Events</span>
        {data.accounts.length === 0 && <p className={styles.muted}>None in the last 7 days.</p>}
        <ul className={styles.list}>
          {data.accounts.map((a) => (
            <li key={a.accountId} className={styles.row}>
              <Link className={styles.rowLink} href={`/platform/accounts/${a.accountId}`}>
                {a.email}
              </Link>
              <span className={styles.muted}>
                {a.last24h} in 24 h · {a.last7d} in 7 days
              </span>
              {a.flagged && <span className={styles.badgeWarning}>signal</span>}
              {a.blockedAt !== null && (
                <span className={styles.badgeDanger}>blocked {time(a.blockedAt)}</span>
              )}
            </li>
          ))}
        </ul>
        <p className={styles.muted}>Signal from {data.thresholds.accountCreations7d} in 7 days.</p>
      </section>

      <section className={styles.panel} aria-label="Sign-in links" data-testid="abuse-emails">
        <span className="label">Sign-in links per address (24 h)</span>
        {data.emails.length === 0 && <p className={styles.muted}>None requested.</p>}
        <ul className={styles.list}>
          {data.emails.map((e) => (
            <li key={e.email} className={styles.row}>
              {e.accountId ? (
                <Link className={styles.rowLink} href={`/platform/accounts/${e.accountId}`}>
                  {e.email}
                </Link>
              ) : (
                <span>{e.email}</span>
              )}
              <span className={styles.muted}>
                {e.requests} link(s){e.accountId ? '' : ' · no account'}
              </span>
              {e.flagged && <span className={styles.badgeWarning}>signal</span>}
              {e.blockedAt !== null && <span className={styles.badgeDanger}>blocked</span>}
            </li>
          ))}
        </ul>
        <p className={styles.muted}>
          Signal from {data.thresholds.magicLinksPerEmail24h} in 24 hours. At most five links per
          address per hour are actually sent.
        </p>
      </section>

      <section className={styles.panel} aria-label="Totals per day">
        <span className="label">Platform totals per day</span>
        {data.days.length === 0 ? (
          <p className={styles.muted}>No activity counted.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>{header}</thead>
              <tbody>
                {[...data.days].reverse().map((d) => (
                  <tr key={d.day}>
                    <td>{d.day}</td>
                    {KINDS.map((k) => cell(k, d.counts[k], false))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
