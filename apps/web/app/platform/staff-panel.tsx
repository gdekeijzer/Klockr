'use client';

import type { StaffMemberDto } from '@klockr/contracts';
import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  changeStaffRole,
  fetchStaff,
  inviteStaff,
  staffAction,
  type StaffRoleDto,
} from '../../lib/api';
import home from '../home.module.css';
import styles from './platform.module.css';
import { useStepUp } from './step-up';

const time = (ms: number | null) => (ms === null ? '—' : new Date(ms).toLocaleString());
const message = (e: unknown, fallback: string) =>
  e instanceof ApiError ? (e.code === 'cancelled' ? null : e.message) : fallback;

const ROLE_HELP: Record<StaffRoleDto, string> = {
  support: 'Support — inspect, revoke access, impersonate',
  admin: 'Admin — also restore/delete, account actions, settings',
  owner: 'Owner — also manage platform staff',
};
const ROLES: readonly StaffRoleDto[] = ['support', 'admin', 'owner'];

const STATUS: Record<StaffMemberDto['status'], string> = {
  invited: 'invited · two-factor not set up',
  active: 'active',
  suspended: 'suspended',
};

/**
 * V1.1 Staff page (Owner, `platform.staff.manage`). Every change needs a fresh second-factor
 * confirmation and is recorded in the platform audit trail. Nobody changes their own access; the
 * platform always keeps one active Owner.
 */
export function StaffPanel(props: { readonly selfId: string; readonly onChange: () => void }) {
  const [staff, setStaff] = useState<StaffMemberDto[] | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StaffRoleDto>('support');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { withStepUp, dialog } = useStepUp();

  const load = useCallback(() => {
    fetchStaff().then(
      (r) => {
        setStaff(r.staff);
      },
      (e: unknown) => {
        setError(message(e, 'Could not load platform staff'));
      },
    );
  }, []);
  useEffect(load, [load]);

  const run = (action: () => Promise<unknown>, done: string) => {
    setError(null);
    setNotice(null);
    withStepUp(action).then(
      () => {
        setNotice(done);
        load();
        props.onChange();
      },
      (e: unknown) => {
        setError(message(e, 'That did not work'));
      },
    );
  };

  return (
    <section className={styles.panel} aria-label="Platform staff" data-testid="staff-panel">
      <span className="label">Platform staff</span>
      <p className={styles.muted}>
        Staff sign in with their own account plus an authenticator app. Changes need a fresh code
        and are recorded in the audit trail.
      </p>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            await inviteStaff(email, role);
            setEmail('');
          }, `Added ${email}. They set up two-factor sign-in on their first visit.`);
        }}
      >
        <input
          className={home.textInput}
          type="email"
          required
          value={email}
          placeholder="name@example.com"
          aria-label="E-mail address of the new staff member"
          onChange={(e) => {
            setEmail(e.target.value);
          }}
        />
        <select
          className={home.textInput}
          value={role}
          aria-label="Role of the new staff member"
          onChange={(e) => {
            setRole(e.target.value as StaffRoleDto);
          }}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_HELP[r]}
            </option>
          ))}
        </select>
        <button type="submit" className={home.secondary}>
          Add staff member
        </button>
      </form>
      {dialog}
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
      <ul className={styles.list}>
        {staff?.map((m) => {
          const self = m.accountId === props.selfId;
          return (
            <li
              key={m.accountId}
              className={styles.row}
              data-testid="staff-row"
              data-status={m.status}
            >
              <strong>{m.email}</strong>
              <span className={styles.muted}>
                {STATUS[m.status]} · added {m.addedByEmail ? `by ${m.addedByEmail}` : '(bootstrap)'}{' '}
                · last sign-in {time(m.lastSignInAt)}
                {self ? ' · you' : ''}
              </span>
              <select
                className={home.textInput}
                value={m.role}
                disabled={self}
                aria-label={`Role of ${m.email}`}
                onChange={(e) => {
                  const next = e.target.value as StaffRoleDto;
                  run(() => changeStaffRole(m.accountId, next), `${m.email} is now ${next}.`);
                }}
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              {!self && (
                <span className={styles.actions}>
                  {m.status === 'suspended' ? (
                    <button
                      type="button"
                      className={home.secondary}
                      onClick={() => {
                        run(
                          () => staffAction(m.accountId, 'reactivate'),
                          `${m.email} reactivated.`,
                        );
                      }}
                    >
                      Reactivate
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={home.secondary}
                      aria-label={`Suspend ${m.email}`}
                      onClick={() => {
                        run(
                          () => staffAction(m.accountId, 'suspend'),
                          `${m.email} suspended; their platform sessions ended.`,
                        );
                      }}
                    >
                      Suspend
                    </button>
                  )}
                  {m.totpEnrolled && (
                    <button
                      type="button"
                      className={home.secondary}
                      aria-label={`Reset two-factor sign-in of ${m.email}`}
                      onClick={() => {
                        run(
                          () => staffAction(m.accountId, 'reset-2fa'),
                          `${m.email} sets up two-factor sign-in again on their next visit.`,
                        );
                      }}
                    >
                      Reset 2FA
                    </button>
                  )}
                  <button
                    type="button"
                    className={home.secondary}
                    aria-label={`Remove ${m.email} from platform staff`}
                    onClick={() => {
                      if (!window.confirm(`Remove ${m.email} from platform staff?`)) return;
                      run(() => staffAction(m.accountId, 'remove'), `${m.email} removed.`);
                    }}
                  >
                    Remove
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
