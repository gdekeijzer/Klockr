'use client';

import type { AccessTypeDto, PlatformAccessQuery, PlatformAccessRowDto } from '@klockr/contracts';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  ApiError,
  fetchPlatformAccess,
  supportRevokeDevice,
  supportRevokeGrant,
} from '../../../lib/api';
import home from '../../home.module.css';
import { Pager } from '../pager';
import { message, sessionGone, time, usePlatform } from '../platform-context';
import styles from '../platform.module.css';
import { ReasonForm } from '../reason-form';
import { ACCESS_LABEL } from '../scope-ui';

const STATUSES: readonly {
  readonly value: PlatformAccessQuery['status'];
  readonly label: string;
}[] = [
  { value: 'active', label: 'Active' },
  { value: 'expired', label: 'Expired' },
  { value: 'revoked', label: 'Revoked' },
  { value: 'all', label: 'All' },
];

/**
 * V1.1 slice 11c: Devices & access (§5.4) — every credential family across the platform. Filter by
 * type and status; search a Show/Event (title or id) or an account e-mail; revoke one (reason).
 */
export default function PlatformAccessPage() {
  const { can, refresh, version, sessionEnded } = usePlatform();
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState<PlatformAccessQuery>({
    type: 'all',
    status: 'active',
    query: '',
    offset: 0,
  });
  const [rows, setRows] = useState<PlatformAccessRowDto[] | null>(null);
  const [total, setTotal] = useState(0);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchPlatformAccess(query).then(
      (r) => {
        setError(null);
        setRows(r.rows);
        setTotal(r.total);
      },
      (e: unknown) => {
        if (sessionGone(e)) sessionEnded();
        else setError(message(e, 'Could not load access'));
      },
    );
  }, [query, version, sessionEnded]);

  const set = (patch: Partial<PlatformAccessQuery>) => {
    setQuery({ ...query, offset: 0, ...patch });
  };

  const revoke = (row: PlatformAccessRowDto, reason: string) => {
    const run =
      row.type === 'device'
        ? supportRevokeDevice(row.id, reason)
        : supportRevokeGrant(row.id, reason);
    run.then(
      () => {
        setRevoking(null);
        refresh();
      },
      (e: unknown) => {
        if (!(e instanceof ApiError && e.code === 'cancelled')) {
          setError(message(e, 'Could not revoke'));
        }
      },
    );
  };

  return (
    <>
      <h1 className={styles.title}>Devices &amp; access</h1>
      <section className={styles.panel} aria-label="Access" data-testid="platform-access">
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            set({ query: draft.trim() });
          }}
        >
          <input
            className={home.textInput}
            value={draft}
            placeholder="Show/Event title or id, or account e-mail…"
            aria-label="Search access"
            onChange={(e) => {
              setDraft(e.target.value);
            }}
          />
          <button type="submit" className={home.secondary}>
            Search
          </button>
          <select
            className={home.textInput}
            aria-label="Type"
            value={query.type}
            onChange={(e) => {
              set({ type: e.target.value as PlatformAccessQuery['type'] });
            }}
          >
            <option value="all">All types</option>
            {(Object.keys(ACCESS_LABEL) as AccessTypeDto[]).map((t) => (
              <option key={t} value={t}>
                {ACCESS_LABEL[t]}
              </option>
            ))}
          </select>
          <span className={styles.segmented} role="group" aria-label="Status">
            {STATUSES.map((st) => (
              <button
                key={st.value}
                type="button"
                aria-pressed={query.status === st.value}
                onClick={() => {
                  set({ status: st.value });
                }}
              >
                {st.label}
              </button>
            ))}
          </span>
        </form>
        {error && <p className={home.error}>{error}</p>}
        {rows?.length === 0 && <p className={styles.muted}>Nothing matches.</p>}
        <ul className={styles.list}>
          {rows?.map((row) => (
            <li key={row.id} className={styles.row} data-testid="access-row" data-type={row.type}>
              <strong>{ACCESS_LABEL[row.type]}</strong>
              <Link
                className={styles.rowLink}
                href={`/platform/shows/${row.scope.kind}/${row.scope.id}`}
              >
                {row.scope.title}
              </Link>
              <span className={styles.muted}>
                {[row.label, row.role, row.accountEmail].filter(Boolean).join(' · ')}
                {row.label || row.role || row.accountEmail ? ' · ' : ''}
                created {time(row.createdAt)}
                {row.lastSeenAt !== null ? ` · last seen ${time(row.lastSeenAt)}` : ''}
                {row.expiresAt !== null ? ` · expires ${time(row.expiresAt)}` : ''} ·{' '}
                {row.active ? 'active' : row.revokedAt !== null ? 'revoked' : 'expired'}
              </span>
              {row.active && can('platform.access.revoke') && (
                <button
                  type="button"
                  className={home.secondary}
                  onClick={() => {
                    setRevoking(row.id);
                  }}
                >
                  Revoke…
                </button>
              )}
              {revoking === row.id && (
                <ReasonForm
                  submitLabel="Revoke now"
                  onSubmit={(reason) => {
                    revoke(row, reason);
                  }}
                  onCancel={() => {
                    setRevoking(null);
                  }}
                >
                  <p>Open connections of this credential close at once.</p>
                </ReasonForm>
              )}
            </li>
          ))}
        </ul>
        <Pager
          offset={query.offset}
          total={total}
          onChange={(offset) => {
            setQuery({ ...query, offset });
          }}
        />
      </section>
    </>
  );
}
