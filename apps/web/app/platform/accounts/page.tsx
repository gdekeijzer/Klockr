'use client';

import type { AccountStatusFilter, SupportAccountDto } from '@klockr/contracts';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { fetchSupportAccounts } from '../../../lib/api';
import home from '../../home.module.css';
import { message, sessionGone, time, usePlatform } from '../platform-context';
import styles from '../platform.module.css';

const PAGE = 50;

const FILTERS: readonly { readonly value: AccountStatusFilter; readonly label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'staff', label: 'Staff' },
];

/** V1.1 slice 11b: Accounts (§5.2) — search by e-mail or id, filter, 50 per page. */
export default function PlatformAccountsPage() {
  const { version, sessionEnded } = usePlatform();
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<AccountStatusFilter>('all');
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<SupportAccountDto[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchSupportAccounts(query, status, offset).then(
      (r) => {
        setError(null);
        setRows(r.accounts);
        setTotal(r.total);
      },
      (e: unknown) => {
        if (sessionGone(e)) sessionEnded();
        else setError(message(e, 'Could not load accounts'));
      },
    );
  }, [query, status, offset, version, sessionEnded]);

  return (
    <>
      <h1 className={styles.title}>Accounts</h1>
      <section className={styles.panel} aria-label="Accounts" data-testid="support-accounts">
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            setOffset(0);
            setQuery(draft.trim());
          }}
        >
          <input
            className={home.textInput}
            value={draft}
            placeholder="E-mail contains… or account id"
            aria-label="Search accounts"
            onChange={(e) => {
              setDraft(e.target.value);
            }}
          />
          <button type="submit" className={home.secondary}>
            Search
          </button>
          <span className={styles.segmented} role="group" aria-label="Filter accounts">
            {FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                aria-pressed={status === f.value}
                onClick={() => {
                  setOffset(0);
                  setStatus(f.value);
                }}
              >
                {f.label}
              </button>
            ))}
          </span>
        </form>
        {error && <p className={home.error}>{error}</p>}
        {rows?.length === 0 && <p className={styles.muted}>No accounts match.</p>}
        <ul className={styles.list}>
          {rows?.map((a) => (
            <li key={a.id} className={styles.row} data-testid="support-account-row">
              <Link className={styles.rowLink} href={`/platform/accounts/${a.id}`}>
                {a.email}
              </Link>
              {a.blockedAt !== null && <span className={styles.badgeDanger}>blocked</span>}
              {a.platformAdmin && <span className={styles.badge}>staff</span>}
              <span className={styles.muted}>
                {a.scopes} Shows/Events · created {time(a.createdAt)} · last sign-in{' '}
                {time(a.lastLoginAt)}
              </span>
            </li>
          ))}
        </ul>
        {total > PAGE && (
          <div className={styles.pager}>
            <button
              type="button"
              className={home.secondary}
              disabled={offset === 0}
              onClick={() => {
                setOffset(Math.max(0, offset - PAGE));
              }}
            >
              Previous
            </button>
            <span className={styles.muted}>
              {offset + 1}–{Math.min(offset + PAGE, total)} of {total}
            </span>
            <button
              type="button"
              className={home.secondary}
              disabled={offset + PAGE >= total}
              onClick={() => {
                setOffset(offset + PAGE);
              }}
            >
              Next
            </button>
          </div>
        )}
      </section>
    </>
  );
}
