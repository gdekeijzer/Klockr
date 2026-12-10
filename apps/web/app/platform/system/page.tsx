'use client';

import type { SystemOpsDto } from '@klockr/contracts';
import { useEffect, useState } from 'react';
import { fetchSystemOps, retryOutbox } from '../../../lib/api';
import home from '../../home.module.css';
import { message, sessionGone, time, usePlatform } from '../platform-context';
import styles from '../platform.module.css';
import { ReasonForm } from '../reason-form';
import { SystemPanel } from '../support-portal';

type Backup = SystemOpsDto['backups']['backup'];

const HEALTH: Readonly<Record<Backup['health'], string>> = {
  ok: 'OK',
  failed: 'Failed',
  stale: 'Overdue',
  unknown: 'Never reported',
};

const size = (bytes: number | null) =>
  bytes === null
    ? ''
    : bytes >= 1024 * 1024
      ? ` · ${(bytes / 1024 / 1024).toFixed(1)} MB`
      : ` · ${(bytes / 1024).toFixed(0)} kB`;

function BackupStat(props: {
  readonly label: string;
  readonly status: Backup;
  readonly id: string;
}) {
  const s = props.status;
  return (
    <div>
      <dt>{props.label}</dt>
      <dd data-testid={props.id} data-state={s.health}>
        <span className={s.health === 'ok' ? undefined : styles.badgeWarning}>
          {HEALTH[s.health]}
        </span>
        {s.lastSuccessAt !== null && ` · last success ${time(s.lastSuccessAt)}`}
        {s.file && ` · ${s.file}`}
        {size(s.sizeBytes)}
        {s.health === 'failed' && s.detail && ` · ${s.detail}`}
      </dd>
    </div>
  );
}

/**
 * V1.1 slice 11e: System (§5.8) — server/worker health (M7), the backup service's last backup
 * and restore test, and the e-mail outbox. Retrying is `platform.settings`; messages that were
 * given up cannot be resent (their body, possibly a sign-in link, was erased).
 */
export default function PlatformSystemPage() {
  const { version, sessionEnded, can, refresh } = usePlatform();
  const [ops, setOps] = useState<SystemOpsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    fetchSystemOps().then(setOps, (e: unknown) => {
      if (sessionGone(e)) sessionEnded();
      else setError(message(e, 'Could not load backups and e-mail'));
    });
  }, [version, sessionEnded]);

  const retry = (reason: string, emailId?: string) => {
    retryOutbox(reason, emailId).then(
      ({ retried }) => {
        setRetrying(null);
        setNotice(`${String(retried)} message(s) will be sent on the worker's next cycle.`);
        refresh();
      },
      (e: unknown) => {
        if (sessionGone(e)) sessionEnded();
        else setError(message(e, 'Could not retry'));
      },
    );
  };

  return (
    <>
      <h1 className={styles.title}>System</h1>
      <SystemPanel />
      {error && <p className={home.error}>{error}</p>}
      {ops && (
        <>
          <section className={styles.panel} aria-label="Backups" data-testid="system-backups">
            <span className="label">Backups</span>
            <dl className={styles.stats}>
              <BackupStat label="Daily backup" status={ops.backups.backup} id="backup-status" />
              <BackupStat
                label="Weekly restore test"
                status={ops.backups.restoreTest}
                id="restore-test-status"
              />
            </dl>
            {ops.backups.backup.health === 'unknown' && (
              <p className={styles.muted}>
                The backup service has not reported here yet (local development, or the backup
                container still runs the script from before migration 0018).
              </p>
            )}
          </section>
          <section className={styles.panel} aria-label="E-mail" data-testid="system-outbox">
            <span className="label">E-mail outbox</span>
            <dl className={styles.stats}>
              <div>
                <dt>Queued</dt>
                <dd data-testid="outbox-queued">{ops.outbox.queued}</dd>
              </div>
              <div>
                <dt>Retrying</dt>
                <dd data-testid="outbox-retrying">{ops.outbox.retrying}</dd>
              </div>
              <div>
                <dt>Given up (24 h)</dt>
                <dd>{ops.outbox.givenUp24h}</dd>
              </div>
              <div>
                <dt>Sent (24 h)</dt>
                <dd>{ops.outbox.sent24h}</dd>
              </div>
            </dl>
            {notice && <p role="status">{notice}</p>}
            {ops.outbox.problems.length > 0 && (
              <ul className={styles.list} data-testid="outbox-problems">
                {ops.outbox.problems.map((p) => (
                  <li key={p.id} className={styles.row} data-testid="outbox-problem">
                    <span>
                      {p.subject} → {p.recipient}
                    </span>
                    <span className={styles.muted}>
                      {time(p.createdAt)} · {p.attempts} attempt(s)
                      {p.lastError ? ` · ${p.lastError}` : ''}
                      {p.givenUp ? ' · given up (the recipient must request a new link)' : ''}
                    </span>
                    {!p.givenUp && can('platform.settings') && retrying !== p.id && (
                      <button
                        type="button"
                        className={home.secondary}
                        onClick={() => {
                          setRetrying(p.id);
                        }}
                      >
                        Retry now…
                      </button>
                    )}
                    {retrying === p.id && (
                      <ReasonForm
                        submitLabel="Retry"
                        onSubmit={(reason) => {
                          retry(reason, p.id);
                        }}
                        onCancel={() => {
                          setRetrying(null);
                        }}
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
            {ops.outbox.retrying > 0 && can('platform.settings') && retrying !== 'all' && (
              <div className={styles.actionsRow}>
                <button
                  type="button"
                  className={home.secondary}
                  onClick={() => {
                    setRetrying('all');
                  }}
                >
                  Retry all now…
                </button>
              </div>
            )}
            {retrying === 'all' && (
              <ReasonForm
                submitLabel="Retry all"
                onSubmit={(reason) => {
                  retry(reason);
                }}
                onCancel={() => {
                  setRetrying(null);
                }}
              >
                <p>Every message still being retried is sent on the worker&apos;s next cycle.</p>
              </ReasonForm>
            )}
          </section>
        </>
      )}
    </>
  );
}
