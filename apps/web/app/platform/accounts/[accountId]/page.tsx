'use client';

import type { AccountDeletionPlanItem, SupportAccountDetail } from '@klockr/contracts';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import {
  accountAction,
  ApiError,
  deleteSupportAccount,
  restoreSupportAccount,
  fetchSupportAccount,
  requestAccountEmailChange,
  startImpersonation,
} from '../../../../lib/api';
import home from '../../../home.module.css';
import { message, sessionGone, time, usePlatform } from '../../platform-context';
import styles from '../../platform.module.css';
import { useStepUp } from '../../step-up';

type Action =
  'impersonate' | 'sign-out-everywhere' | 'block' | 'unblock' | 'email' | 'delete' | 'restore';

/** Per Show/Event the Account owns alone: delete it with the Account, or transfer it. */
type Decision =
  { readonly action: 'delete' } | { readonly action: 'transfer'; readonly toEmail: string };

const LABEL: Record<Action, string> = {
  impersonate: 'Start impersonation',
  'sign-out-everywhere': 'Sign out everywhere',
  block: 'Block account',
  unblock: 'Unblock account',
  email: 'Send confirmation link',
  delete: 'Delete account',
  restore: 'Restore account',
};

/**
 * V1.1 slice 11b: one Account (§5.2) — profile, Shows/Events, sessions, API credentials, audit —
 * and the account actions. Every action needs a reason; block, unblock and e-mail change also a
 * fresh authenticator code. Viewing this page is itself audited.
 */
export default function PlatformAccountPage() {
  const { accountId } = useParams<{ accountId: string }>();
  const { me, can, refresh, version, sessionEnded } = usePlatform();
  const [detail, setDetail] = useState<SupportAccountDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [email, setEmail] = useState('');
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const { withStepUp, dialog } = useStepUp();

  const load = useCallback(() => {
    fetchSupportAccount(accountId).then(setDetail, (e: unknown) => {
      if (sessionGone(e)) sessionEnded();
      else setError(message(e, 'Could not load the account'));
    });
  }, [accountId, sessionEnded]);
  useEffect(load, [load, version]);

  if (!detail) {
    return error ? <p className={home.error}>{error}</p> : null;
  }
  const { account } = detail;
  const self = me.account?.id === account.id;
  const blocked = account.blockedAt !== null;
  const deleted = account.deletedAt !== null;
  const owned = detail.scopes.filter((s) => s.role === 'owner');
  const soleOwned = owned.filter((s) => s.soleOwner);
  const plan = (): AccountDeletionPlanItem[] =>
    soleOwned.map((s) => {
      const d = decisions[`${s.kind}:${s.id}`] ?? { action: 'delete' };
      return d.action === 'transfer'
        ? { kind: s.kind, id: s.id, action: 'transfer', toEmail: d.toEmail }
        : { kind: s.kind, id: s.id, action: 'delete' };
    });

  const open = (next: Action) => {
    setAction(next);
    setReason('');
    setEmail('');
    setDecisions({});
    setError(null);
    setNotice(null);
  };

  const submit = () => {
    if (!action) return;
    setError(null);
    if (action === 'impersonate') {
      startImpersonation(account.id, reason).then(
        () => {
          // Full page load: start the impersonated context from a clean client state.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign('/account');
        },
        (e: unknown) => {
          setError(message(e, 'Could not start impersonation'));
        },
      );
      return;
    }
    type Result = { ok: true } | { sessions: number } | { memberships: number; scopes: number };
    const run: () => Promise<Result> =
      action === 'email'
        ? () => requestAccountEmailChange(account.id, email, reason)
        : action === 'delete'
          ? () => deleteSupportAccount(account.id, reason, plan())
          : action === 'restore'
            ? () => restoreSupportAccount(account.id, reason)
            : () => accountAction(account.id, action, reason);
    withStepUp(run).then(
      (result) => {
        setAction(null);
        setNotice(
          action === 'email'
            ? `A confirmation link went to ${email.trim().toLowerCase()}. The address changes once it is confirmed.`
            : action === 'sign-out-everywhere' && 'sessions' in result
              ? `${String(result.sessions)} session(s) ended.`
              : action === 'block'
                ? 'Account blocked. Its Shows and Events keep running.'
                : action === 'delete'
                  ? 'Account deleted. It can be restored for 30 days.'
                  : action === 'restore' && 'memberships' in result
                    ? `Account restored with ${String(result.memberships)} membership(s) and ${String(result.scopes)} Show(s)/Event(s).`
                    : 'Done.',
        );
        // The refresh reloads this page's data too (and the dashboard counts).
        refresh();
      },
      (e: unknown) => {
        if (e instanceof ApiError && e.code === 'cancelled') return;
        setError(message(e, 'That did not work'));
      },
    );
  };

  return (
    <>
      <p className={styles.breadcrumb}>
        <Link href="/platform/accounts">Accounts</Link> / {account.email}
      </p>
      <h1 className={styles.title} data-testid="account-detail-email">
        {account.email}
        {blocked && (
          <span className={styles.badgeDanger} data-testid="account-blocked">
            blocked
          </span>
        )}
        {deleted && (
          <span className={styles.badgeDanger} data-testid="account-deleted">
            deleted
          </span>
        )}
        {detail.staff && (
          <span className={styles.badge}>
            staff · {detail.staff.role} · {detail.staff.status}
          </span>
        )}
      </h1>

      <section className={styles.panel} aria-label="Profile">
        <span className="label">Profile</span>
        <dl className={styles.stats}>
          <div>
            <dt>Created</dt>
            <dd>{time(account.createdAt)}</dd>
          </div>
          <div>
            <dt>Last sign-in</dt>
            <dd>{time(account.lastLoginAt)}</dd>
          </div>
          <div>
            <dt>Account id</dt>
            <dd className={styles.mono}>{account.id}</dd>
          </div>
          {blocked && (
            <div className={styles.wideStat}>
              <dt>Blocked</dt>
              <dd>
                {time(account.blockedAt)} · “{account.blockedReason}”
              </dd>
            </div>
          )}
          {deleted && (
            <div className={styles.wideStat}>
              <dt>Deleted</dt>
              <dd>
                {time(account.deletedAt)} · removed for good {time(account.purgeAt)}
              </dd>
            </div>
          )}
          {detail.pendingEmailChange && (
            <div className={styles.wideStat}>
              <dt>Address change waiting for confirmation</dt>
              <dd data-testid="pending-email-change">
                {detail.pendingEmailChange.newEmail} · link valid until{' '}
                {time(detail.pendingEmailChange.expiresAt)}
              </dd>
            </div>
          )}
        </dl>
      </section>

      {!self && (
        <section className={styles.panel} aria-label="Account actions">
          <span className="label">Actions</span>
          <div className={styles.actionsRow}>
            {can('platform.impersonate') && !detail.staff && !blocked && !deleted && (
              <button
                type="button"
                className={home.secondary}
                onClick={() => {
                  open('impersonate');
                }}
              >
                Impersonate…
              </button>
            )}
            {can('platform.access.revoke') && !deleted && (
              <button
                type="button"
                className={home.secondary}
                onClick={() => {
                  open('sign-out-everywhere');
                }}
              >
                Sign out everywhere…
              </button>
            )}
            {can('platform.account.manage') && !blocked && !deleted && (
              <button
                type="button"
                className={home.secondary}
                onClick={() => {
                  open('email');
                }}
              >
                Change e-mail…
              </button>
            )}
            {can('platform.account.manage') &&
              !deleted &&
              (blocked ? (
                <button
                  type="button"
                  className={home.secondary}
                  onClick={() => {
                    open('unblock');
                  }}
                >
                  Unblock…
                </button>
              ) : (
                <button
                  type="button"
                  className={home.secondary}
                  onClick={() => {
                    open('block');
                  }}
                >
                  Block…
                </button>
              ))}
            {can('platform.account.manage') && !detail.staff && (
              <button
                type="button"
                className={home.secondary}
                onClick={() => {
                  open(deleted ? 'restore' : 'delete');
                }}
              >
                {deleted ? 'Restore…' : 'Delete account…'}
              </button>
            )}
          </div>
          {dialog}
          {action && (
            <form
              className={styles.confirm}
              data-testid="account-action-confirm"
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              {action === 'impersonate' && (
                <p>
                  Act as <strong>{account.email}</strong> for at most one hour. Everything you do is
                  recorded as yours. A banner stays visible until you exit.
                </p>
              )}
              {action === 'sign-out-everywhere' && (
                <p>
                  Ends all {detail.sessions.length} active session(s) of this account in every
                  browser. The account can sign in again.
                </p>
              )}
              {action === 'block' && (
                <p>
                  The account can no longer sign in and all its sessions end.{' '}
                  {owned.length > 0 ? (
                    <>
                      Its {owned.length} Show(s)/Event(s) <strong>keep running</strong>: Boards,
                      Devices and role links keep working; API keys pause while every owner is
                      blocked.
                    </>
                  ) : (
                    'It owns no Shows or Events.'
                  )}
                </p>
              )}
              {action === 'unblock' && <p>The account can sign in again.</p>}
              {action === 'restore' && (
                <p>
                  The account can sign in again; its memberships and the Shows/Events deleted with
                  it come back. Shows/Events handed to another account stay there.
                </p>
              )}
              {action === 'delete' && (
                <>
                  <p>
                    The account can no longer sign in, its sessions end and its memberships are
                    removed. It can be restored for 30 days, then it is removed for good. The
                    account is told by e-mail.
                  </p>
                  {soleOwned.length > 0 && (
                    <p>
                      It is the only owner of {soleOwned.length} Show(s)/Event(s). Decide for each:
                    </p>
                  )}
                  {soleOwned.map((s) => {
                    const key = `${s.kind}:${s.id}`;
                    const d = decisions[key] ?? { action: 'delete' };
                    return (
                      <div
                        key={key}
                        className={`${styles.form} ${styles.fullRow}`}
                        data-testid="deletion-decision"
                      >
                        <strong>{s.title}</strong>
                        <select
                          className={home.textInput}
                          aria-label={`Decision for ${s.title}`}
                          value={d.action}
                          onChange={(e) => {
                            setDecisions({
                              ...decisions,
                              [key]:
                                e.target.value === 'transfer'
                                  ? { action: 'transfer', toEmail: '' }
                                  : { action: 'delete' },
                            });
                          }}
                        >
                          <option value="delete">Delete with the account</option>
                          <option value="transfer">Transfer to another account</option>
                        </select>
                        {d.action === 'transfer' && (
                          <input
                            className={home.textInput}
                            type="email"
                            required
                            value={d.toEmail}
                            placeholder="new owner e-mail"
                            aria-label={`New owner of ${s.title}`}
                            onChange={(e) => {
                              setDecisions({
                                ...decisions,
                                [key]: { action: 'transfer', toEmail: e.target.value },
                              });
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                </>
              )}
              {action === 'email' && (
                <>
                  <p>
                    A confirmation link goes to the new address (valid 24 hours). Only its
                    confirmation changes the sign-in address; the current address is told
                    afterwards.
                  </p>
                  <input
                    className={home.textInput}
                    type="email"
                    required
                    value={email}
                    placeholder="new@example.com"
                    aria-label="New e-mail address"
                    onChange={(e) => {
                      setEmail(e.target.value);
                    }}
                  />
                </>
              )}
              <input
                className={home.textInput}
                value={reason}
                minLength={5}
                maxLength={200}
                required
                placeholder="Reason, e.g. ticket number"
                aria-label="Reason"
                onChange={(e) => {
                  setReason(e.target.value);
                }}
              />
              <button type="submit" className={home.primary}>
                {LABEL[action]}
              </button>
              <button
                type="button"
                className={home.secondary}
                onClick={() => {
                  setAction(null);
                }}
              >
                Cancel
              </button>
            </form>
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
      )}

      <section className={styles.panel} aria-label="Shows and Events">
        <span className="label">Shows and Events</span>
        {detail.scopes.length === 0 && <p className={styles.muted}>No memberships.</p>}
        <ul className={styles.list}>
          {detail.scopes.map((s) => (
            <li key={`${s.kind}-${s.id}`} className={styles.row} data-testid="account-scope-row">
              <Link className={styles.rowLink} href={`/platform/shows/${s.kind}/${s.id}`}>
                {s.title}
              </Link>
              <span className={styles.muted}>
                {s.kind === 'event' ? 'Event' : 'Show'} · {s.role}
                {s.role === 'owner' && s.soleOwner ? ' (only owner)' : ''}
                {s.eventName ? ` · in ${s.eventName}` : ''}
              </span>
              <span className={styles.mono}>{s.id.slice(0, 8)}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.panel} aria-label="Sessions">
        <span className="label">Active sessions</span>
        {detail.sessions.length === 0 && <p className={styles.muted}>Not signed in anywhere.</p>}
        <ul className={styles.list}>
          {detail.sessions.map((s) => (
            <li key={s.id} className={styles.row} data-testid="account-session-row">
              <span className={styles.mono}>{time(s.createdAt)}</span>
              <span className={styles.muted}>
                until {time(s.expiresAt)}
                {s.impersonatedByEmail ? ` · impersonation by ${s.impersonatedByEmail}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.panel} aria-label="API credentials">
        <span className="label">API credentials of owned Shows/Events</span>
        {detail.apiCredentials.length === 0 && <p className={styles.muted}>None.</p>}
        <ul className={styles.list}>
          {detail.apiCredentials.map((c) => (
            <li key={c.id} className={styles.row}>
              <strong>{c.label ?? 'API credential'}</strong>
              <span className={styles.muted}>
                {c.scopeTitle} · {c.apiScopes.join(' ')} · created {time(c.createdAt)} ·{' '}
                {c.active
                  ? blocked
                    ? 'paused while every owner is blocked'
                    : 'active'
                  : 'revoked'}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.panel} aria-label="Account audit">
        <span className="label">Platform audit for this account</span>
        <ul className={styles.list} data-testid="account-audit">
          {detail.audit.map((e) => (
            <li key={e.id} className={styles.row}>
              <span className={styles.mono}>{time(e.at)}</span>
              <strong>{e.action}</strong>
              <span className={styles.muted}>
                {e.adminEmail}
                {typeof e.details.reason === 'string' ? ` · “${e.details.reason}”` : ''}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
