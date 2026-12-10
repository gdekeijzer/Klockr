'use client';

import type {
  AccessSnapshot,
  ApiCredentialDto,
  ApiScopeDto,
  MembersResponse,
  RoleKeyDto,
  RoleLinkDto,
} from '@klockr/contracts';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { can } from '../../lib/access';
import {
  ApiError,
  changeMemberRole,
  createApiCredential,
  createRoleLink,
  fetchApiCredentials,
  fetchMembers,
  fetchRoleLinks,
  inviteMember,
  regenerateRoleLink,
  removeMember,
  revokeApiCredential,
  revokeInvitation,
  revokeRoleLink,
  roleLinkUrl,
  type Scope,
} from '../../lib/api';
import { formatRemaining } from '../../lib/format-remaining';
import styles from '../../app/show/[showId]/show.module.css';
import m5 from '../devices/devices.module.css';
import pm from './people.module.css';

const HOUR = 60 * 60 * 1000;
const LINK_ROLES = [
  { value: 'operator', label: 'Operator' },
  { value: 'viewer', label: 'Viewer' },
  { value: 'master', label: 'Master' },
] as const;
const MEMBER_ROLES: readonly { value: RoleKeyDto; label: string }[] = [
  { value: 'owner', label: 'Owner' },
  { value: 'master', label: 'Master' },
  { value: 'operator', label: 'Operator' },
  { value: 'viewer', label: 'Viewer' },
];
const DURATIONS = [
  { value: 4 * HOUR, label: '4 hours' },
  { value: 12 * HOUR, label: '12 hours' },
  { value: 24 * HOUR, label: '24 hours' },
  { value: 3 * 24 * HOUR, label: '3 days' },
  { value: 7 * 24 * HOUR, label: '7 days' },
] as const;

const API_SCOPES: readonly { value: ApiScopeDto; label: string }[] = [
  { value: 'show.read', label: 'Read state' },
  { value: 'timer.control', label: 'Control timers' },
  { value: 'item.control', label: 'Set current / next' },
  { value: 'message.send', label: 'Send messages' },
];

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/**
 * People of one Show or Event (ADR-0012): temporary role links for production staff without an
 * account, and — on a scope saved to an account — members and invitations. What is shown follows
 * the capabilities in `access`; the server checks every action again.
 */
export function PeopleManager(props: {
  scope: Scope;
  access: AccessSnapshot | null;
  now: number;
  disabled?: boolean;
}) {
  const api = can(props.access, 'api.manage');
  return (
    <div className={pm.layout} data-columns={api ? 2 : 1}>
      <div className={pm.column}>
        {can(props.access, 'role_link.manage') && (
          <RoleLinks scope={props.scope} now={props.now} disabled={props.disabled ?? false} />
        )}
        {can(props.access, 'member.manage') ? (
          <Members scope={props.scope} disabled={props.disabled ?? false} />
        ) : (
          props.access?.via === 'anonymous' && (
            <section className={styles.panel} aria-label="Members">
              <span className="label">Members</span>
              <p className={styles.muted}>
                To invite people with their own login, first save this{' '}
                {props.scope.kind === 'show' ? 'Show' : 'Event'} to your account (see the notice in
                Master). Role links work right away.
              </p>
            </section>
          )
        )}
      </div>
      {api && (
        <div className={pm.column}>
          <ApiCredentials scope={props.scope} disabled={props.disabled ?? false} />
        </div>
      )}
    </div>
  );
}

function useScope(scope: Scope): Scope {
  const { kind, id } = scope;
  return useMemo<Scope>(() => ({ kind, id }), [kind, id]);
}

function RoleLinks(props: { scope: Scope; now: number; disabled: boolean }) {
  const scope = useScope(props.scope);
  const [links, setLinks] = useState<readonly RoleLinkDto[]>([]);
  const [role, setRole] = useState<'operator' | 'viewer' | 'master'>('operator');
  const [label, setLabel] = useState('');
  const [ttl, setTtl] = useState<number>(24 * HOUR);
  const [created, setCreated] = useState<{ url: string; role: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = () => {
    setVersion((v) => v + 1);
  };

  useEffect(() => {
    let cancelled = false;
    fetchRoleLinks(scope).then(
      (r) => {
        if (!cancelled) setLinks(r.roleLinks);
      },
      (e: unknown) => {
        if (!cancelled) setError(message(e, 'Could not load role links'));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [scope, version]);

  const show = (token: string, r: string) => {
    setCreated({ url: roleLinkUrl(token), role: r });
  };

  return (
    <section className={styles.panel} aria-label="Role links" data-testid="role-links">
      <span className="label">Role links</span>
      <p className={styles.muted}>
        Give production staff access without an account. A role link expires on its own; revoke it
        when it is no longer needed. The link is shown once.
      </p>
      <div className={m5.form}>
        <select
          className={styles.input}
          value={role}
          aria-label="Role"
          onChange={(e) => {
            setRole(e.target.value as typeof role);
          }}
        >
          {LINK_ROLES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
        <input
          className={styles.input}
          value={label}
          maxLength={80}
          placeholder="Label, e.g. Stage left"
          aria-label="Role link label"
          onChange={(e) => {
            setLabel(e.target.value);
          }}
        />
        <select
          className={styles.input}
          value={ttl}
          aria-label="Valid for"
          onChange={(e) => {
            setTtl(Number(e.target.value));
          }}
        >
          {DURATIONS.map((d) => (
            <option key={d.value} value={d.value}>
              {d.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={styles.button}
          disabled={props.disabled}
          onClick={() => {
            setError(null);
            void createRoleLink(scope, {
              role,
              ttlMs: ttl,
              ...(label.trim() ? { label: label.trim() } : {}),
            })
              .then((r) => {
                show(r.roleLinkToken, r.roleLink.role);
                setLabel('');
                reload();
              })
              .catch((e: unknown) => {
                setError(message(e, 'Could not create the role link'));
              });
          }}
        >
          New role link
        </button>
      </div>
      {created && (
        <div className={styles.column}>
          <span className={styles.rowSub}>New {created.role} link — copy it now:</span>
          <input
            className={`${styles.input} mono`}
            readOnly
            value={created.url}
            aria-label="New role link"
            data-testid="new-role-link"
            onFocus={(e) => {
              e.target.select();
            }}
          />
        </div>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <ul className={styles.list}>
        {links.map((l) => (
          <li
            key={l.id}
            className={`${m5.deviceRow} ${pm.actionRow}`}
            data-testid="role-link-row"
            data-role={l.role}
          >
            <div className={m5.deviceMain}>
              <strong>{l.label ?? 'Unlabeled link'}</strong>
              <span className={styles.rowSub}>
                {l.role} · expires in {formatRemaining(l.expiresAt - props.now)}
              </span>
            </div>
            <button
              type="button"
              className={`${styles.button} ${styles.small}`}
              aria-label={`New secret for ${l.label ?? l.role} link`}
              title="The old link stops working"
              disabled={props.disabled}
              onClick={() => {
                void regenerateRoleLink(scope, l.id).then(
                  (r) => {
                    show(r.roleLinkToken, r.roleLink.role);
                    reload();
                  },
                  (e: unknown) => {
                    setError(message(e, 'Could not regenerate the link'));
                  },
                );
              }}
            >
              Regenerate
            </button>
            <button
              type="button"
              className={`${styles.button} ${styles.small}`}
              aria-label={`Revoke ${l.label ?? l.role} link`}
              disabled={props.disabled}
              onClick={() => {
                void revokeRoleLink(scope, l.id).then(reload, reload);
              }}
            >
              Revoke
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Members(props: { scope: Scope; disabled: boolean }) {
  const scope = useScope(props.scope);
  const [data, setData] = useState<MembersResponse | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<RoleKeyDto>('operator');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = () => {
    setVersion((v) => v + 1);
  };

  useEffect(() => {
    let cancelled = false;
    fetchMembers(scope).then(
      (r) => {
        if (!cancelled) setData(r);
      },
      (e: unknown) => {
        if (!cancelled) setError(message(e, 'Could not load members'));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [scope, version]);

  const act = (run: () => Promise<unknown>, fallback: string) => {
    setError(null);
    setNotice(null);
    void run().then(reload, (e: unknown) => {
      setError(message(e, fallback));
      reload();
    });
  };

  return (
    <section className={styles.panel} aria-label="Members" data-testid="members">
      <span className="label">Members</span>
      <p className={styles.muted}>
        Members sign in with their own e-mail address. An invitation is valid for 7 days.
      </p>
      <form
        className={m5.form}
        onSubmit={(e) => {
          e.preventDefault();
          const to = email.trim();
          act(async () => {
            await inviteMember(scope, to, role);
            setEmail('');
            setNotice(`Invitation sent to ${to}.`);
          }, 'Could not send the invitation');
        }}
      >
        <input
          className={styles.input}
          type="email"
          required
          value={email}
          placeholder="name@example.com"
          aria-label="E-mail address to invite"
          onChange={(e) => {
            setEmail(e.target.value);
          }}
        />
        <select
          className={styles.input}
          value={role}
          aria-label="Role for the invitation"
          onChange={(e) => {
            setRole(e.target.value as RoleKeyDto);
          }}
        >
          {MEMBER_ROLES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
        <button type="submit" className={styles.button} disabled={props.disabled}>
          Invite
        </button>
      </form>
      {notice && (
        <p className={styles.muted} role="status" data-testid="invite-notice">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <ul className={styles.list}>
        {data?.members.map((m) => (
          <li
            key={m.grantId}
            className={`${m5.deviceRow} ${pm.memberRow}`}
            data-testid="member-row"
            data-role={m.role}
          >
            <div className={m5.deviceMain}>
              <strong className={pm.email} title={m.email}>
                {m.email}
                {m.isYou ? ' (you)' : ''}
              </strong>
            </div>
            <select
              className={styles.input}
              value={m.role}
              aria-label={`Role of ${m.email}`}
              disabled={props.disabled}
              onChange={(e) => {
                act(
                  () => changeMemberRole(scope, m.grantId, e.target.value as RoleKeyDto),
                  'Could not change the role',
                );
              }}
            >
              {MEMBER_ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`${styles.button} ${styles.small}`}
              aria-label={`Remove ${m.email}`}
              disabled={props.disabled}
              onClick={() => {
                act(() => removeMember(scope, m.grantId), 'Could not remove the member');
              }}
            >
              Remove
            </button>
          </li>
        ))}
        {data?.invitations.map((i) => (
          <li key={i.id} className={m5.deviceRow} data-testid="invitation-row">
            <div className={m5.deviceMain}>
              <strong>{i.email}</strong>
              <span className={styles.rowSub}>invited as {i.role} · pending</span>
            </div>
            <button
              type="button"
              className={`${styles.button} ${styles.small}`}
              aria-label={`Withdraw invitation for ${i.email}`}
              disabled={props.disabled}
              onClick={() => {
                act(() => revokeInvitation(scope, i.id), 'Could not withdraw the invitation');
              }}
            >
              Withdraw
            </button>
          </li>
        ))}
      </ul>
      <p className={styles.muted}>
        Manage your own Shows and Events on <Link href="/account">your account</Link>.
      </p>
    </section>
  );
}

/**
 * API credentials for integrations (Stream Deck, Companion, scripts): one per integration, with
 * explicit scopes, shown once, revocable. Only Owners of a saved Show/Event see this.
 */
function ApiCredentials(props: { scope: Scope; disabled: boolean }) {
  const scope = useScope(props.scope);
  const [credentials, setCredentials] = useState<readonly ApiCredentialDto[]>([]);
  const [label, setLabel] = useState('');
  const [scopes, setScopes] = useState<readonly ApiScopeDto[]>(['show.read', 'timer.control']);
  const [created, setCreated] = useState<{ token: string; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = () => {
    setVersion((v) => v + 1);
  };

  useEffect(() => {
    let cancelled = false;
    fetchApiCredentials(scope).then(
      (r) => {
        if (!cancelled) setCredentials(r.apiCredentials);
      },
      (e: unknown) => {
        if (!cancelled) setError(message(e, 'Could not load API credentials'));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [scope, version]);

  const scopeLabel = (s: ApiScopeDto) => API_SCOPES.find((x) => x.value === s)?.label ?? s;

  return (
    <section className={styles.panel} aria-label="API credentials" data-testid="api-credentials">
      <span className="label">API credentials</span>
      <p className={styles.muted}>
        One credential per integration. It can only do what its scopes allow, never edit the show or
        manage access. The secret is shown once; revoke it when the integration is retired.
      </p>
      <form
        className={pm.apiForm}
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          void createApiCredential(scope, { label: label.trim(), scopes: [...scopes] })
            .then((r) => {
              setCreated({ token: r.apiToken, label: r.apiCredential.label });
              setLabel('');
              reload();
            })
            .catch((err: unknown) => {
              setError(message(err, 'Could not create the API credential'));
            });
        }}
      >
        <input
          className={styles.input}
          value={label}
          required
          maxLength={80}
          placeholder="Integration, e.g. Companion"
          aria-label="Integration name"
          onChange={(e) => {
            setLabel(e.target.value);
          }}
        />
        <fieldset className={pm.scopes} aria-label="Scopes">
          {API_SCOPES.map((s) => (
            <label key={s.value} className={pm.scope}>
              <input
                type="checkbox"
                checked={scopes.includes(s.value)}
                onChange={(e) => {
                  setScopes((current) =>
                    e.target.checked ? [...current, s.value] : current.filter((x) => x !== s.value),
                  );
                }}
              />{' '}
              {s.label}
            </label>
          ))}
        </fieldset>
        <div className={pm.submitRow}>
          <button
            type="submit"
            className={styles.button}
            disabled={props.disabled || scopes.length === 0 || !label.trim()}
          >
            New API credential
          </button>
        </div>
      </form>
      {created && (
        <div className={styles.column}>
          <span className={styles.rowSub}>
            Secret for {created.label} — copy it now, it is not shown again. Send it as{' '}
            <code>Authorization: Bearer …</code>
          </span>
          <input
            className={`${styles.input} mono`}
            readOnly
            value={created.token}
            aria-label="New API secret"
            data-testid="new-api-token"
            onFocus={(e) => {
              e.target.select();
            }}
          />
        </div>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <ul className={styles.list}>
        {credentials.map((c) => (
          <li key={c.id} className={m5.deviceRow} data-testid="api-credential-row">
            <div className={m5.deviceMain}>
              <strong>{c.label}</strong>
              <span className={styles.rowSub}>{c.scopes.map(scopeLabel).join(' · ')}</span>
            </div>
            <button
              type="button"
              className={`${styles.button} ${styles.small}`}
              aria-label={`Revoke ${c.label}`}
              disabled={props.disabled}
              onClick={() => {
                void revokeApiCredential(scope, c.id).then(reload, (e: unknown) => {
                  setError(message(e, 'Could not revoke the credential'));
                  reload();
                });
              }}
            >
              Revoke
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
