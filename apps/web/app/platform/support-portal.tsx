'use client';

import type {
  LifecycleScopeDto,
  SystemHealthDto,
  PlatformAuditResponse,
  PlatformOverviewDto,
  SupportShowDetail,
  SupportShowDto,
} from '@klockr/contracts';
import { useCallback, useEffect, useState } from 'react';
import {
  fetchLifecycleQueue,
  fetchPlatformAudit,
  fetchPlatformOverview,
  fetchSupportShow,
  fetchSystemHealth,
  restoreLifecycleScope,
  searchSupportShows,
  supportRevokeGrant,
} from '../../lib/api';
import home from '../home.module.css';
import styles from './platform.module.css';
import { message, sessionGone, time, usePlatform } from './platform-context';

/** One line of the platform audit trail. */
function AuditLine(props: { readonly e: PlatformAuditResponse['events'][number] }) {
  const { e } = props;
  return (
    <li className={styles.row}>
      <span className={styles.mono}>{time(e.at)}</span>
      <strong>{e.action}</strong>
      <span className={styles.muted}>
        {e.adminEmail === 'system:worker' ? 'automatic cleanup' : e.adminEmail} → {e.target.kind}{' '}
        {e.target.id.slice(0, 8)}
        {typeof e.details.title === 'string' ? ` “${e.details.title}”` : ''}
        {typeof e.details.email === 'string' ? ` ${e.details.email}` : ''}
        {typeof e.details.reason === 'string' ? ` · “${e.details.reason}”` : ''}
      </span>
    </li>
  );
}

/** Platform audit trail, newest first (`limit` lines). */
export function AuditPanel(props: { readonly limit?: number; readonly title?: string }) {
  const { version, sessionEnded } = usePlatform();
  const [audit, setAudit] = useState<PlatformAuditResponse['events'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchPlatformAudit().then(
      (r) => {
        setAudit(r.events);
      },
      (e: unknown) => {
        if (sessionGone(e)) sessionEnded();
        else setError(message(e, 'Could not load the audit trail'));
      },
    );
  }, [version, sessionEnded]);
  const title = props.title ?? 'Platform audit trail';
  return (
    <section className={styles.panel} aria-label={title}>
      <span className="label">{title}</span>
      {error && <p className={home.error}>{error}</p>}
      <ul className={styles.list} data-testid="platform-audit">
        {audit?.slice(0, props.limit ?? audit.length).map((e) => (
          <AuditLine key={e.id} e={e} />
        ))}
      </ul>
    </section>
  );
}

/**
 * V1.1 slice 11b: dashboard (§5.1) — platform counts, what needs attention, latest staff actions.
 */
export function Dashboard() {
  const { version, sessionEnded } = usePlatform();
  const [overview, setOverview] = useState<PlatformOverviewDto | null>(null);
  const [system, setSystem] = useState<SystemHealthDto | null>(null);
  useEffect(() => {
    fetchPlatformOverview().then(setOverview, (e: unknown) => {
      if (sessionGone(e)) sessionEnded();
    });
    fetchSystemHealth().then(setSystem, () => undefined);
  }, [version, sessionEnded]);

  const attention: string[] = [];
  if (system) {
    if (system.server.database !== 'ok') attention.push('The database is not ready.');
    if (!system.worker) attention.push('No worker heartbeat: cleanup and e-mail are not running.');
    else if (system.worker.status !== 'ok') attention.push('The worker is stale.');
    else if (system.worker.lastCycle.some((c) => !c.ok)) attention.push('A worker job failed.');
    for (const w of system.warnings) attention.push(WARNINGS[w]);
  }
  const grants = overview
    ? Object.entries(overview.activeGrants).sort(([a], [b]) => a.localeCompare(b))
    : [];
  return (
    <>
      <h1 className={styles.title}>Dashboard</h1>
      {overview && (
        <section className={styles.panel} aria-label="Platform overview" data-testid="overview">
          <span className="label">Overview</span>
          <dl className={styles.stats}>
            <div>
              <dt>Accounts</dt>
              <dd>{overview.accounts}</dd>
            </div>
            <div>
              <dt>Shows</dt>
              <dd>
                {overview.shows.account} saved · {overview.shows.anonymous} anonymous
              </dd>
            </div>
            <div>
              <dt>Events</dt>
              <dd>
                {overview.events.account} saved · {overview.events.anonymous} anonymous
              </dd>
            </div>
            <div>
              <dt>Devices</dt>
              <dd>{overview.devices}</dd>
            </div>
            <div className={styles.wideStat}>
              <dt>Active grants</dt>
              <dd className={styles.chips}>
                {grants.length === 0
                  ? '—'
                  : grants.map(([kind, n]) => (
                      <span key={kind} className={styles.chip}>
                        {kind} <strong>{n}</strong>
                      </span>
                    ))}
              </dd>
            </div>
          </dl>
        </section>
      )}
      {system && (
        <section className={styles.panel} aria-label="Needs attention" data-testid="attention">
          <span className="label">Needs attention</span>
          {attention.length === 0 ? (
            <p className={styles.muted}>Nothing right now.</p>
          ) : (
            <ul className={styles.list}>
              {attention.map((a) => (
                <li key={a} className={`${styles.row} ${styles.warning}`}>
                  {a}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <AuditPanel limit={10} title="Latest platform actions" />
    </>
  );
}

function useSearch<T>(search: (q: string) => Promise<T[]>) {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<T[]>([]);
  const [error, setError] = useState<string | null>(null);
  const run = (q: string) => {
    setError(null);
    search(q).then(setRows, (e: unknown) => {
      setError(message(e, 'Search failed'));
    });
  };
  return { query, setQuery, rows, error, run };
}

/** Shows search and read-only inspection; revoking access needs a reason (§5.3 grows in 11c). */
export function Shows() {
  const { can, refresh } = usePlatform();
  const s = useSearch<SupportShowDto>((q) => searchSupportShows(q).then((r) => r.shows));
  const [detail, setDetail] = useState<SupportShowDetail | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inspect = (id: string) => {
    setError(null);
    fetchSupportShow(id).then(setDetail, (e: unknown) => {
      setError(message(e, 'Could not load the Show'));
    });
  };
  return (
    <section className={styles.panel} aria-label="Shows" data-testid="support-shows">
      <span className="label">Shows</span>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          s.run(s.query);
        }}
      >
        <input
          className={home.textInput}
          value={s.query}
          placeholder="Title contains… or Show id"
          aria-label="Search shows"
          onChange={(e) => {
            s.setQuery(e.target.value);
          }}
        />
        <button type="submit" className={home.secondary}>
          Search
        </button>
      </form>
      {(s.error ?? error) && <p className={home.error}>{s.error ?? error}</p>}
      <ul className={styles.list}>
        {s.rows.map((show) => (
          <li key={show.id} className={styles.row} data-testid="support-show-row">
            <strong>{show.title}</strong>
            <span className={styles.muted}>
              {show.ownership} · last active {time(show.lastActiveAt)}
              {show.expiresAt !== null ? ` · expires ${time(show.expiresAt)}` : ''}
              {show.eventId ? ' · in an Event' : ''}
              {show.deletedAt !== null ? ` · deleted by cleanup ${time(show.deletedAt)}` : ''}
            </span>
            <button
              type="button"
              className={home.secondary}
              aria-label={`Inspect ${show.title}`}
              onClick={() => {
                inspect(show.id);
              }}
            >
              Inspect
            </button>
          </li>
        ))}
      </ul>
      {detail && (
        <div className={styles.detail} data-testid="support-show-detail">
          <h2 className={styles.subtitle}>
            {detail.show.title} <span className={styles.mono}>{detail.show.id}</span>
          </h2>
          <span className="label">Access</span>
          <ul className={styles.list}>
            {detail.grants.map((g) => (
              <li
                key={g.id}
                className={styles.row}
                data-testid="support-grant-row"
                data-kind={g.kind}
              >
                <strong>{g.kind}</strong>
                <span className={styles.muted}>
                  {[g.scope, g.role, g.label, g.accountEmail, g.apiScopes?.join(' ')]
                    .filter(Boolean)
                    .join(' · ')}
                  {' · '}
                  {g.active ? 'active' : g.revokedAt !== null ? 'revoked' : 'expired'}
                </span>
                {g.active && can('platform.access.revoke') && (
                  <button
                    type="button"
                    className={home.secondary}
                    aria-label={`Revoke ${g.kind} ${g.label ?? g.accountEmail ?? ''}`.trim()}
                    onClick={() => {
                      setRevoking(g.id);
                      setReason('');
                    }}
                  >
                    Revoke…
                  </button>
                )}
                {revoking === g.id && (
                  <form
                    className={styles.confirm}
                    onSubmit={(e) => {
                      e.preventDefault();
                      supportRevokeGrant(g.id, reason).then(
                        () => {
                          setRevoking(null);
                          inspect(detail.show.id);
                          refresh();
                        },
                        (err: unknown) => {
                          setError(message(err, 'Could not revoke'));
                        },
                      );
                    }}
                  >
                    <input
                      className={home.textInput}
                      value={reason}
                      minLength={5}
                      maxLength={200}
                      required
                      placeholder="Reason"
                      aria-label="Reason for revoking"
                      onChange={(e) => {
                        setReason(e.target.value);
                      }}
                    />
                    <button type="submit" className={home.primary}>
                      Revoke now
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
          <span className="label">Recent audit</span>
          <ul className={styles.list}>
            {detail.audit.map((e) => (
              <li key={e.id} className={styles.row}>
                <span className={styles.mono}>{time(e.at)}</span>
                <strong>{e.action}</strong>
                <span className={styles.muted}>
                  {e.actor.kind}
                  {e.actor.impersonatedBy ? ' (support)' : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

const STATE_LABEL: Record<LifecycleScopeDto['state'], string> = {
  owned: 'saved',
  anonymous_active: 'active',
  anonymous_expiring: 'expiring soon',
  expired_grace: 'expired · protected (grace or in use)',
  pending_cleanup: 'due for cleanup',
  deleted: 'deleted',
};

/**
 * M7: anonymous cleanup queue. Anonymous Shows/Events near or past expiry and soft-deleted ones
 * with their purge date. Restoring a soft delete is explicit, needs a reason and is audited.
 */
export function Lifecycle() {
  const { can, refresh, version } = usePlatform();
  const [scopes, setScopes] = useState<LifecycleScopeDto[] | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    fetchLifecycleQueue().then(
      (r) => {
        setScopes(r.scopes);
      },
      (e: unknown) => {
        setError(message(e, 'Could not load the cleanup queue'));
      },
    );
  }, []);
  useEffect(load, [load, version]);
  return (
    <section
      className={styles.panel}
      aria-label="Anonymous cleanup"
      data-testid="support-lifecycle"
    >
      <span className="label">Anonymous cleanup</span>
      <p className={styles.muted}>
        Anonymous Shows and Events expire after 7 days. They are deleted once they have been expired
        for 7 days and unused for 7 days (open Boards and Devices count as use), and can be restored
        for 30 days.
      </p>
      {error && <p className={home.error}>{error}</p>}
      {scopes?.length === 0 && <p className={styles.muted}>Nothing near expiry.</p>}
      <ul className={styles.list}>
        {scopes?.map((scope) => (
          <li
            key={scope.id}
            className={styles.row}
            data-testid="lifecycle-row"
            data-state={scope.state}
          >
            <strong>{scope.title}</strong>
            <span className={styles.muted}>
              {scope.kind === 'event' ? `Event · ${String(scope.shows)} Shows` : 'Show'} ·{' '}
              {STATE_LABEL[scope.state]} · last active {time(scope.lastActiveAt)}
              {scope.deletedAt === null
                ? ` · expires ${time(scope.expiresAt)}`
                : ` · deleted ${time(scope.deletedAt)} · purged ${time(scope.purgeAt)}`}
            </span>
            {scope.state === 'deleted' && can('platform.lifecycle') && (
              <button
                type="button"
                className={home.secondary}
                aria-label={`Restore ${scope.title}`}
                onClick={() => {
                  setRestoring(scope.id);
                  setReason('');
                }}
              >
                Restore…
              </button>
            )}
            {restoring === scope.id && (
              <form
                className={styles.confirm}
                onSubmit={(e) => {
                  e.preventDefault();
                  restoreLifecycleScope(scope.kind, scope.id, reason).then(
                    () => {
                      setRestoring(null);
                      load();
                      refresh();
                    },
                    (err: unknown) => {
                      setError(message(err, 'Could not restore'));
                    },
                  );
                }}
              >
                <input
                  className={home.textInput}
                  value={reason}
                  minLength={5}
                  maxLength={200}
                  required
                  placeholder="Reason"
                  aria-label="Reason for restoring"
                  onChange={(e) => {
                    setReason(e.target.value);
                  }}
                />
                <button type="submit" className={home.primary}>
                  Restore now
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

const WARNINGS: Record<SystemHealthDto['warnings'][number], string> = {
  bootstrap_list_set:
    'KLOCKR_PLATFORM_ADMINS is still set although an Owner exists; remove it from the environment.',
  secret_key_missing: 'KLOCKR_SECRET_KEY is missing: staff cannot set up two-factor sign-in.',
};

const counts = (record: Record<string, number>) => {
  const entries = Object.entries(record);
  return entries.length === 0 ? '0' : entries.map(([k, n]) => `${k} ${String(n)}`).join(' · ');
};

/**
 * M7 observability: database readiness, realtime connections and command outcomes of the server
 * since its start, and the worker heartbeat. Counts only, no user data.
 */
export function SystemPanel() {
  const { version } = usePlatform();
  const [system, setSystem] = useState<SystemHealthDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchSystemHealth().then(setSystem, (e: unknown) => {
      setError(message(e, 'Could not load system health'));
    });
  }, [version]);
  if (error) {
    return (
      <section className={styles.panel} aria-label="System">
        <span className="label">System</span>
        <p className={home.error}>{error}</p>
      </section>
    );
  }
  if (!system) return null;
  const worker = system.worker;
  return (
    <section className={styles.panel} aria-label="System" data-testid="support-system">
      <span className="label">System</span>
      <dl className={styles.stats}>
        <div>
          <dt>Server</dt>
          <dd>
            {system.server.version.slice(0, 7)} · up since {time(system.server.startedAt)}
          </dd>
        </div>
        <div>
          <dt>Database</dt>
          <dd data-testid="system-database" data-state={system.server.database}>
            {system.server.database}
          </dd>
        </div>
        <div>
          <dt>Worker</dt>
          <dd data-testid="system-worker" data-state={worker?.status ?? 'missing'}>
            {worker
              ? `${worker.status} · last cycle ${time(worker.beatAt)}${
                  worker.lastCycle.some((c) => !c.ok) ? ' · a job failed' : ''
                }`
              : 'no heartbeat'}
          </dd>
        </div>
        <div>
          <dt>Realtime connections</dt>
          <dd>{counts(system.realtime.connections)}</dd>
        </div>
        <div>
          <dt>Connects / rejected</dt>
          <dd>
            {system.realtime.connectsTotal} · rejected {counts(system.realtime.rejected)}
          </dd>
        </div>
        <div>
          <dt>Commands</dt>
          <dd>
            {system.commands.total}
            {system.commands.p95Ms !== null
              ? ` · p50 ${String(system.commands.p50Ms)} ms · p95 ${String(system.commands.p95Ms)} ms`
              : ''}
          </dd>
        </div>
        <div className={styles.wideStat}>
          <dt>Command results (HTTP status)</dt>
          <dd>{counts(system.commands.byStatus)}</dd>
        </div>
        {system.warnings.length > 0 && (
          <div className={styles.wideStat}>
            <dt>Configuration</dt>
            <dd data-testid="system-warnings">
              {system.warnings.map((w) => (
                <span key={w} className={styles.warning}>
                  {WARNINGS[w]}
                </span>
              ))}
            </dd>
          </div>
        )}
      </dl>
    </section>
  );
}
