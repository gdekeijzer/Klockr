'use client';

import type { AccessTypeDto, PlatformScopeDetail, ScopeKindDto } from '@klockr/contracts';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  fetchPlatformScope,
  revokeAllOfType,
  scopeLifecycleAction,
  supportRevokeDevice,
  supportRevokeGrant,
  transferScopeOwnership,
} from '../../../../../lib/api';
import home from '../../../../home.module.css';
import { message, sessionGone, time, usePlatform } from '../../../platform-context';
import styles from '../../../platform.module.css';
import { ReasonForm } from '../../../reason-form';
import { ACCESS_LABEL } from '../../../scope-ui';
import { useStepUp } from '../../../step-up';

type Pending =
  | { readonly kind: 'delete' | 'restore' | 'transfer' }
  | { readonly kind: 'revoke-all'; readonly type: AccessTypeDto }
  | { readonly kind: 'grant'; readonly id: string }
  | { readonly kind: 'device'; readonly id: string };

/**
 * V1.1 slice 11c: one Show or Event (§5.3) — live impact, Shows of an Event, Devices, every grant,
 * audit — with revoke (one or all of a type), ownership transfer and soft delete / restore.
 * Viewing is audited; destructive actions need a reason and (delete, transfer) a fresh code.
 */
export default function PlatformScopePage() {
  const params = useParams<{ kind: string; id: string }>();
  const kind: ScopeKindDto = params.kind === 'event' ? 'event' : 'show';
  const { id } = params;
  const { can, refresh, version, sessionEnded } = usePlatform();
  const [detail, setDetail] = useState<PlatformScopeDetail | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [toEmail, setToEmail] = useState('');
  const [from, setFrom] = useState('');
  const [previousOwner, setPreviousOwner] = useState<'master' | 'remove'>('master');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { withStepUp, dialog } = useStepUp();

  const load = useCallback(() => {
    fetchPlatformScope(kind, id).then(setDetail, (e: unknown) => {
      if (sessionGone(e)) sessionEnded();
      else setError(message(e, 'Could not load'));
    });
  }, [kind, id, sessionEnded]);
  useEffect(load, [load, version]);

  if (!detail) return error ? <p className={home.error}>{error}</p> : null;
  const { scope, counts } = detail;
  const deleted = scope.deletedAt !== null;
  const label = kind === 'event' ? 'Event' : 'Show';
  const activeOf = (type: AccessTypeDto) =>
    type === 'device'
      ? detail.devices.filter((d) => d.revokedAt === null).length
      : detail.grants.filter((g) => g.kind === type && g.active && g.scope === kind).length;
  const owners = detail.grants.filter(
    (g) => g.kind === 'member' && g.role === 'owner' && g.active && g.scope === kind,
  );

  const fromEmail = owners.find((o) => o.accountId === from)?.accountEmail ?? 'The previous owner';

  const open = (next: Pending) => {
    setPending(next);
    setError(null);
    setNotice(null);
    setToEmail('');
    setFrom(owners[0]?.accountId ?? '');
    setPreviousOwner('master');
  };

  const done = (text: string) => () => {
    setPending(null);
    setNotice(text);
    refresh();
  };
  const failed = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'cancelled') return;
    setError(message(e, 'That did not work'));
  };

  const submit = (reason: string) => {
    if (!pending) return;
    setError(null);
    switch (pending.kind) {
      case 'delete':
        withStepUp(() => scopeLifecycleAction(kind, id, 'delete', reason)).then(
          done(`${label} deleted. It can be restored for 30 days.`),
          failed,
        );
        return;
      case 'restore':
        withStepUp(() => scopeLifecycleAction(kind, id, 'restore', reason)).then(
          done(`${label} restored.`),
          failed,
        );
        return;
      case 'transfer':
        withStepUp(() =>
          transferScopeOwnership(kind, id, {
            fromAccountId: from,
            toEmail,
            previousOwner,
            reason,
          }),
        ).then(done(`Ownership moved to ${toEmail.trim().toLowerCase()}.`), failed);
        return;
      case 'revoke-all':
        revokeAllOfType(kind, id, pending.type, reason).then((r) => {
          done(`${String(r.revoked)} revoked.`)();
        }, failed);
        return;
      case 'grant':
        supportRevokeGrant(pending.id, reason).then(done('Revoked.'), failed);
        return;
      case 'device':
        supportRevokeDevice(pending.id, reason).then(done('Device revoked.'), failed);
        return;
    }
  };

  const reasonForm = (submitLabel: string, explain: React.ReactNode, testId?: string) => (
    <ReasonForm
      submitLabel={submitLabel}
      onSubmit={submit}
      onCancel={() => {
        setPending(null);
      }}
      {...(testId ? { testId } : {})}
    >
      {explain}
    </ReasonForm>
  );

  const impact = `${String(counts.runningTimers)} running timer(s), ${String(
    detail.devices.filter((d) => d.online).length,
  )} Device(s) online, ${String(counts.boards)} Board(s)`;

  return (
    <>
      <p className={styles.breadcrumb}>
        <Link href="/platform/shows">Shows &amp; Events</Link> / {scope.title}
      </p>
      <h1 className={styles.title} data-testid="scope-title">
        {scope.title}
        <span className={styles.badge}>{label}</span>
        <span className={styles.badge}>
          {scope.ownership === 'account' ? 'saved' : 'anonymous'}
        </span>
        {deleted && (
          <span className={styles.badgeDanger} data-testid="scope-deleted">
            deleted
          </span>
        )}
      </h1>

      <section className={styles.panel} aria-label="Overview">
        <span className="label">Overview</span>
        <dl className={styles.stats}>
          <div>
            <dt>Owners</dt>
            <dd data-testid="scope-owners">{scope.owners.join(', ') || '—'}</dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>{time(scope.createdAt)}</dd>
          </div>
          <div>
            <dt>Last active</dt>
            <dd>{time(scope.lastActiveAt)}</dd>
          </div>
          <div>
            <dt>Live now</dt>
            <dd>{impact}</dd>
          </div>
          <div>
            <dt>Content</dt>
            <dd>
              {kind === 'event' ? `${String(counts.rooms)} Room(s) · ` : ''}
              {counts.queues} Queue(s) · {counts.items} item(s)
            </dd>
          </div>
          <div>
            <dt>Id</dt>
            <dd className={styles.mono}>{scope.id}</dd>
          </div>
          {scope.eventId && (
            <div className={styles.wideStat}>
              <dt>Part of Event</dt>
              <dd>
                <Link href={`/platform/shows/event/${scope.eventId}`}>{scope.eventName}</Link>
              </dd>
            </div>
          )}
          {deleted && (
            <div className={styles.wideStat}>
              <dt>Deleted</dt>
              <dd>
                {time(scope.deletedAt)} · purged {time(detail.purgeAt)}
              </dd>
            </div>
          )}
          {scope.ownership === 'anonymous' && scope.expiresAt !== null && !deleted && (
            <div className={styles.wideStat}>
              <dt>Anonymous lifetime</dt>
              <dd>expires {time(scope.expiresAt)}</dd>
            </div>
          )}
        </dl>
      </section>

      <section className={styles.panel} aria-label="Actions">
        <span className="label">Actions</span>
        <div className={styles.actionsRow}>
          {can('platform.ownership.transfer') &&
            scope.ownership === 'account' &&
            !deleted &&
            owners.length > 0 && (
              <button
                type="button"
                className={home.secondary}
                onClick={() => {
                  open({ kind: 'transfer' });
                }}
              >
                Transfer ownership…
              </button>
            )}
          {can('platform.lifecycle') && !deleted && !(kind === 'show' && scope.eventId) && (
            <button
              type="button"
              className={home.secondary}
              onClick={() => {
                open({ kind: 'delete' });
              }}
            >
              Delete…
            </button>
          )}
          {can('platform.lifecycle') && deleted && !(kind === 'show' && scope.eventId) && (
            <button
              type="button"
              className={home.secondary}
              onClick={() => {
                open({ kind: 'restore' });
              }}
            >
              Restore…
            </button>
          )}
          {owners.map((o) => (
            <Link
              key={o.id}
              className={home.secondary}
              href={`/platform/accounts/${o.accountId ?? ''}`}
            >
              Owner {o.accountEmail}
            </Link>
          ))}
        </div>
        {dialog}
        {pending?.kind === 'delete' &&
          reasonForm(
            `Delete ${label}`,
            <p>
              The {label}
              {kind === 'event' ? ' and all its Shows' : ''} become unreachable at once:{' '}
              <strong>{impact}</strong> stop. Restorable for 30 days, then removed for good.
            </p>,
            'scope-action-confirm',
          )}
        {pending?.kind === 'restore' &&
          reasonForm(
            `Restore ${label}`,
            <p>The {label} becomes reachable again for its owners, Boards and Devices.</p>,
            'scope-action-confirm',
          )}
        {pending?.kind === 'transfer' &&
          reasonForm(
            'Transfer ownership',
            <>
              <p>
                Both accounts are told by e-mail. The new owner must already have a KLOCKR account.
              </p>
              {owners.length > 1 && (
                <select
                  className={home.textInput}
                  aria-label="Current owner"
                  value={from}
                  onChange={(e) => {
                    setFrom(e.target.value);
                  }}
                >
                  {owners.map((o) => (
                    <option key={o.id} value={o.accountId ?? ''}>
                      {o.accountEmail}
                    </option>
                  ))}
                </select>
              )}
              <input
                className={home.textInput}
                type="email"
                required
                value={toEmail}
                placeholder="new owner e-mail"
                aria-label="New owner e-mail"
                onChange={(e) => {
                  setToEmail(e.target.value);
                }}
              />
              <select
                className={home.textInput}
                aria-label="Previous owner"
                value={previousOwner}
                onChange={(e) => {
                  setPreviousOwner(e.target.value === 'remove' ? 'remove' : 'master');
                }}
              >
                <option value="master">{fromEmail} stays as Master</option>
                <option value="remove">{fromEmail} loses access</option>
              </select>
            </>,
            'scope-action-confirm',
          )}
        {notice && (
          <p className={styles.muted} role="status">
            {notice}
          </p>
        )}
        {error && (
          <p className={home.error} role="alert">
            {error}
          </p>
        )}
      </section>

      {kind === 'event' && (
        <section className={styles.panel} aria-label="Shows in this Event">
          <span className="label">Shows</span>
          {detail.shows.length === 0 && <p className={styles.muted}>No Shows.</p>}
          <ul className={styles.list}>
            {detail.shows.map((s) => (
              <li key={s.id} className={styles.row}>
                <Link className={styles.rowLink} href={`/platform/shows/show/${s.id}`}>
                  {s.title}
                </Link>
                <span className={styles.muted}>{s.roomName ?? 'no Room'}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={styles.panel} aria-label="Access" data-testid="scope-access">
        <span className="label">Access</span>
        {can('platform.access.revoke') && (
          <div className={styles.actionsRow}>
            {(Object.keys(ACCESS_LABEL) as AccessTypeDto[])
              .filter((t) => activeOf(t) > 0)
              .map((t) => (
                <button
                  key={t}
                  type="button"
                  className={home.secondary}
                  onClick={() => {
                    open({ kind: 'revoke-all', type: t });
                  }}
                >
                  Revoke all {ACCESS_LABEL[t]} ({activeOf(t)})…
                </button>
              ))}
          </div>
        )}
        {pending?.kind === 'revoke-all' &&
          reasonForm(
            `Revoke ${String(activeOf(pending.type))}`,
            <p>
              Every active {ACCESS_LABEL[pending.type]} of this {label} stops working; open
              connections close at once.
            </p>,
          )}
        <ul className={styles.list}>
          {detail.grants.map((g) => (
            <li
              key={g.id}
              className={styles.row}
              data-testid="support-grant-row"
              data-kind={g.kind}
            >
              <strong>
                {(ACCESS_LABEL as Record<string, string | undefined>)[g.kind] ?? g.kind}
              </strong>
              <span className={styles.muted}>
                {[g.role, g.label, g.accountEmail, g.apiScopes?.join(' ')]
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
                    open({ kind: 'grant', id: g.id });
                  }}
                >
                  Revoke…
                </button>
              )}
              {pending?.kind === 'grant' &&
                pending.id === g.id &&
                reasonForm('Revoke now', <p>Open connections of this grant close at once.</p>)}
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.panel} aria-label="Devices">
        <span className="label">Devices</span>
        {detail.devices.length === 0 && <p className={styles.muted}>No Devices.</p>}
        <ul className={styles.list}>
          {detail.devices.map((d) => (
            <li key={d.id} className={styles.row}>
              <strong>{d.name}</strong>
              <span className={styles.muted}>
                {d.boardName ?? 'no Board'} ·{' '}
                {d.revokedAt !== null
                  ? `revoked ${time(d.revokedAt)}`
                  : d.online
                    ? 'online'
                    : `last seen ${time(d.lastSeenAt)}`}
              </span>
              {d.revokedAt === null && can('platform.access.revoke') && (
                <button
                  type="button"
                  className={home.secondary}
                  onClick={() => {
                    open({ kind: 'device', id: d.id });
                  }}
                >
                  Revoke…
                </button>
              )}
              {pending?.kind === 'device' &&
                pending.id === d.id &&
                reasonForm(
                  'Revoke Device',
                  <p>The display disconnects and must be paired again.</p>,
                )}
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.panel} aria-label="Audit">
        <span className="label">Recent audit of this {label}</span>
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
      </section>
    </>
  );
}
