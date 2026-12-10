'use client';

import type { AuditSearchRowDto, PlatformAuditSearchQuery } from '@klockr/contracts';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { auditExportUrl, searchPlatformAudit } from '../../../lib/api';
import home from '../../home.module.css';
import { Pager } from '../pager';
import { message, sessionGone, time, usePlatform } from '../platform-context';
import styles from '../platform.module.css';

const SOURCES: readonly { value: PlatformAuditSearchQuery['source']; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'platform', label: 'Platform' },
  { value: 'scope', label: 'Shows & Events' },
];

const ACTORS: readonly { value: PlatformAuditSearchQuery['actor']; label: string }[] = [
  { value: 'all', label: 'Every actor' },
  { value: 'staff', label: 'Staff' },
  { value: 'account', label: 'Accounts' },
  { value: 'system', label: 'System' },
  { value: 'other', label: 'Links, shares, Devices, API' },
];

/** Start of a local calendar day (date input value) in epoch ms, or undefined. */
const dayStart = (value: string): number | undefined =>
  value ? new Date(`${value}T00:00:00`).getTime() : undefined;
const dayEnd = (value: string): number | undefined =>
  value ? new Date(`${value}T23:59:59.999`).getTime() : undefined;

function actorText(r: AuditSearchRowDto): string {
  if (r.actor.family === 'system') return r.actor.label ?? 'system';
  if (r.actor.label) return r.actor.label;
  return `${r.actor.kind.replace(/_/g, ' ')} ${r.actor.id?.slice(0, 8) ?? ''}`.trim();
}

function AuditRow(props: { readonly r: AuditSearchRowDto }) {
  const { r } = props;
  const reason = typeof r.details.reason === 'string' ? r.details.reason : null;
  return (
    <li className={styles.row} data-testid="audit-row" data-source={r.source}>
      <span className={styles.mono}>{time(r.at)}</span>
      <strong>{r.action}</strong>
      <span className={styles.badge}>{r.actor.family}</span>
      <span>{actorText(r)}</span>
      {r.actor.impersonatedBy && (
        <span className={styles.badgeWarning} title="Done while impersonating">
          via {r.actor.impersonatedBy}
        </span>
      )}
      <span className={styles.muted}>
        → {r.target.kind} {r.target.id.slice(0, 8)}
        {reason ? ` · “${reason}”` : ''}
      </span>
      {r.scope && (
        <Link className={styles.rowLink} href={`/platform/shows/${r.scope.kind}/${r.scope.id}`}>
          {r.scope.title ?? `${r.scope.kind} ${r.scope.id.slice(0, 8)}`}
        </Link>
      )}
      {Object.keys(r.details).length > 0 && (
        <details>
          <summary className={styles.muted}>details</summary>
          <pre className={styles.mono}>{JSON.stringify(r.details, null, 2)}</pre>
        </details>
      )}
    </li>
  );
}

/**
 * V1.1 slice 11d: the audit search (§5.7) — the platform trail and every Show's and Event's
 * own trail together. Filter by source, actor, text, action prefix and period; impersonated
 * actions are marked; export the filtered result as CSV (the export itself is audited).
 */
export default function PlatformAuditPage() {
  const { version, sessionEnded } = usePlatform();
  const [draft, setDraft] = useState({ query: '', action: '', from: '', to: '' });
  const [query, setQuery] = useState<PlatformAuditSearchQuery>({
    source: 'all',
    actor: 'all',
    query: '',
    action: '',
    offset: 0,
  });
  const [rows, setRows] = useState<AuditSearchRowDto[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    searchPlatformAudit(query).then(
      (r) => {
        setError(null);
        setRows(r.rows);
        setTotal(r.total);
      },
      (e: unknown) => {
        if (sessionGone(e)) sessionEnded();
        else setError(message(e, 'Could not search the audit trail'));
      },
    );
  }, [query, version, sessionEnded]);

  const set = (patch: Partial<PlatformAuditSearchQuery>) => {
    setQuery({ ...query, offset: 0, ...patch });
  };

  const apply = () => {
    const next: PlatformAuditSearchQuery = {
      source: query.source,
      actor: query.actor,
      query: draft.query.trim(),
      action: draft.action.trim(),
      offset: 0,
    };
    const from = dayStart(draft.from);
    const to = dayEnd(draft.to);
    setQuery({
      ...next,
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
    });
  };

  const field = (key: keyof typeof draft) => (e: { target: { value: string } }) => {
    setDraft({ ...draft, [key]: e.target.value });
  };

  return (
    <>
      <h1 className={styles.title}>Audit</h1>
      <section className={styles.panel} aria-label="Audit search" data-testid="audit-search">
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <input
            className={home.textInput}
            value={draft.query}
            placeholder="E-mail, id, Show/Event title…"
            aria-label="Search audit"
            onChange={field('query')}
          />
          <input
            className={home.textInput}
            value={draft.action}
            placeholder="Action starts with, e.g. support."
            aria-label="Action"
            onChange={field('action')}
          />
          <input
            className={home.textInput}
            type="date"
            value={draft.from}
            aria-label="From day"
            onChange={field('from')}
          />
          <input
            className={home.textInput}
            type="date"
            value={draft.to}
            aria-label="To day"
            onChange={field('to')}
          />
          <button type="submit" className={home.secondary}>
            Search
          </button>
        </form>
        <div className={styles.form}>
          <span className={styles.segmented} role="group" aria-label="Source">
            {SOURCES.map((x) => (
              <button
                key={x.value}
                type="button"
                aria-pressed={query.source === x.value}
                onClick={() => {
                  set({ source: x.value });
                }}
              >
                {x.label}
              </button>
            ))}
          </span>
          <select
            className={home.textInput}
            aria-label="Actor"
            value={query.actor}
            onChange={(e) => {
              set({ actor: e.target.value as PlatformAuditSearchQuery['actor'] });
            }}
          >
            {ACTORS.map((x) => (
              <option key={x.value} value={x.value}>
                {x.label}
              </option>
            ))}
          </select>
          <a className={home.secondary} href={auditExportUrl(query)} download>
            Export CSV
          </a>
          <span className={styles.muted} data-testid="audit-total">
            {total} record(s)
          </span>
        </div>
        {error && <p className={home.error}>{error}</p>}
        {rows?.length === 0 && <p className={styles.muted}>Nothing matches.</p>}
        <ul className={styles.list} data-testid="platform-audit">
          {rows?.map((r) => (
            <AuditRow key={`${r.source}:${r.id}`} r={r} />
          ))}
        </ul>
        <Pager
          offset={query.offset}
          total={total}
          onChange={(offset) => {
            setQuery({ ...query, offset });
          }}
        />
        <p className={styles.muted}>
          The platform trail is kept two years; a Show&apos;s or Event&apos;s own trail as long as
          the Show or Event exists. An export holds at most 10,000 records.
        </p>
      </section>
    </>
  );
}
