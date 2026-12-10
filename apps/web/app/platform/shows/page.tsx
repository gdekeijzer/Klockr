'use client';

import type { PlatformScopeDto, PlatformScopesQuery } from '@klockr/contracts';
import { useEffect, useState } from 'react';
import { fetchPlatformScopes } from '../../../lib/api';
import home from '../../home.module.css';
import { Pager } from '../pager';
import { message, sessionGone, usePlatform } from '../platform-context';
import styles from '../platform.module.css';
import { ScopeLine } from '../scope-ui';

const KINDS: readonly { readonly value: PlatformScopesQuery['kind']; readonly label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'show', label: 'Shows' },
  { value: 'event', label: 'Events' },
];

const STATES: readonly { readonly value: PlatformScopesQuery['state']; readonly label: string }[] =
  [
    { value: 'all', label: 'Any' },
    { value: 'claimed', label: 'Saved' },
    { value: 'anonymous', label: 'Anonymous' },
    { value: 'deleted', label: 'Deleted' },
  ];

/**
 * V1.1 slice 11c: Shows and Events (§5.3) — search by title/name, id or owner e-mail; filter by
 * kind and state; 50 per page.
 */
export default function PlatformShowsPage() {
  const { version, sessionEnded } = usePlatform();
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState<PlatformScopesQuery>({
    query: '',
    kind: 'all',
    state: 'all',
    offset: 0,
  });
  const [rows, setRows] = useState<PlatformScopeDto[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchPlatformScopes(query).then(
      (r) => {
        setError(null);
        setRows(r.scopes);
        setTotal(r.total);
      },
      (e: unknown) => {
        if (sessionGone(e)) sessionEnded();
        else setError(message(e, 'Could not load Shows and Events'));
      },
    );
  }, [query, version, sessionEnded]);

  const set = (patch: Partial<PlatformScopesQuery>) => {
    setQuery({ ...query, offset: 0, ...patch });
  };

  return (
    <>
      <h1 className={styles.title}>Shows &amp; Events</h1>
      <section className={styles.panel} aria-label="Shows and Events" data-testid="support-shows">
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
            placeholder="Title, id or owner e-mail…"
            aria-label="Search Shows and Events"
            onChange={(e) => {
              setDraft(e.target.value);
            }}
          />
          <button type="submit" className={home.secondary}>
            Search
          </button>
          <span className={styles.segmented} role="group" aria-label="Kind">
            {KINDS.map((k) => (
              <button
                key={k.value}
                type="button"
                aria-pressed={query.kind === k.value}
                onClick={() => {
                  set({ kind: k.value });
                }}
              >
                {k.label}
              </button>
            ))}
          </span>
          <span className={styles.segmented} role="group" aria-label="State">
            {STATES.map((k) => (
              <button
                key={k.value}
                type="button"
                aria-pressed={query.state === k.value}
                onClick={() => {
                  set({ state: k.value });
                }}
              >
                {k.label}
              </button>
            ))}
          </span>
        </form>
        {error && <p className={home.error}>{error}</p>}
        {rows?.length === 0 && <p className={styles.muted}>Nothing matches.</p>}
        <ul className={styles.list}>
          {rows?.map((scope) => (
            <li key={`${scope.kind}-${scope.id}`} className={styles.row} data-testid="scope-row">
              <ScopeLine scope={scope} />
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
