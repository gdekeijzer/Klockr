import type { PlatformAuditRecord } from '@klockr/domain';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from './client';
import { runMigrations } from './migrate';
import { PgSystemStore } from './system-store';

/**
 * V1.1 slice 11e on PostgreSQL. Settings and backup status are platform-wide and other files
 * (and the server tests) run in parallel: this file restores what it changes and never pauses
 * anonymous creation for real.
 */

const url = process.env.DATABASE_URL ?? 'postgres://klockr:klockr@localhost:54329/klockr_dev';
const handle = createDatabase(url);
const system = new PgSystemStore(handle.db);

beforeAll(async () => {
  await runMigrations(handle);
});
afterAll(async () => {
  await handle.close();
});

const audit = (action: string): PlatformAuditRecord => ({
  id: randomUUID(),
  at: Date.UTC(1960, 0, 1),
  adminAccountId: null,
  adminEmail: 'admin@klockr.example',
  action,
  target: { kind: 'setting', id: 'test' },
  details: {},
});

describe('V1.1 slice 11e: settings, backup status and outbox on PostgreSQL', () => {
  it('stores the banner and the pause switch with who changed them', async () => {
    const before = await handle.pool.query('select * from platform_settings');
    try {
      const change = { at: Date.UTC(2026, 11, 10, 9), by: 'admin@klockr.example' };
      await system.saveMaintenance(
        { text: 'Maintenance tonight', endsAt: Date.UTC(2026, 11, 10, 22) },
        change,
        audit('settings.maintenance.set'),
      );
      await system.saveAnonymousCreationPaused(
        false,
        change,
        audit('settings.anonymous_creation.resume'),
      );
      const s = await system.loadSettings();
      expect(s.maintenance).toEqual({
        text: 'Maintenance tonight',
        endsAt: Date.UTC(2026, 11, 10, 22),
      });
      expect(s.anonymousCreationPaused).toBe(false);
      expect(s.changed.maintenance).toEqual(change);
      await system.saveMaintenance(null, change, audit('settings.maintenance.clear'));
      expect((await system.loadSettings()).maintenance).toBeNull();
    } finally {
      await handle.pool.query('delete from platform_settings');
      for (const r of before.rows as Record<string, unknown>[]) {
        await handle.pool.query(
          'insert into platform_settings (key, value, updated_by, updated_at) values ($1, $2, $3, $4)',
          [r.key, r.value, r.updated_by, r.updated_at],
        );
      }
      await handle.pool.query(
        "delete from platform_audit_events where at = '1960-01-01T00:00:00Z'",
      );
    }
  });

  it('reads the backup service row as the backup script writes it', async () => {
    const before = await handle.pool.query('select * from backup_status');
    try {
      // The same upsert the backup service runs with psql (deploy/*/compose.yml).
      const report = (ok: boolean, file: string | null) =>
        handle.pool.query(
          `insert into backup_status (kind, last_run_at, last_ok, last_success_at, file, size_bytes, detail)
           values ('backup', now(), $1, case when $1 then now() end, $2, $3, $4)
           on conflict (kind) do update set last_run_at = excluded.last_run_at,
             last_ok = excluded.last_ok,
             last_success_at = coalesce(excluded.last_success_at, backup_status.last_success_at),
             file = coalesce(excluded.file, backup_status.file),
             size_bytes = coalesce(excluded.size_bytes, backup_status.size_bytes),
             detail = excluded.detail`,
          [ok, file, ok ? 2048 : null, ok ? null : 'pg_dump failed'],
        );
      await report(true, 'klockr-20261210-033000.dump');
      await report(false, null);
      const [b] = (await system.backupStatus()).filter((x) => x.kind === 'backup');
      expect(b).toMatchObject({
        lastOk: false,
        file: 'klockr-20261210-033000.dump',
        sizeBytes: 2048,
        detail: 'pg_dump failed',
      });
      expect(b?.lastSuccessAt).not.toBeNull();
    } finally {
      await handle.pool.query('delete from backup_status');
      for (const r of before.rows as Record<string, unknown>[]) {
        await handle.pool.query(
          `insert into backup_status (kind, last_run_at, last_ok, last_success_at, file, size_bytes, detail)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [r.kind, r.last_run_at, r.last_ok, r.last_success_at, r.file, r.size_bytes, r.detail],
        );
      }
    }
  });

  it('lists failing e-mail and retries only messages that can still be sent', async () => {
    const tag = randomUUID();
    const insert = async (attempts: number, body: string | null) => {
      const id = randomUUID();
      await handle.pool.query(
        `insert into email_outbox (id, recipient, subject, body, created_at, attempts, next_attempt_at, last_error)
         values ($1, $2, 'Sign in', $3, now(), $4, now() + interval '1 hour', 'connection refused')`,
        [id, `${tag}@example.com`, body, attempts],
      );
      return id;
    };
    const retrying = await insert(2, 'link');
    const givenUp = await insert(5, null);
    try {
      const problems = (await system.outboxProblems(1000)).filter((p) =>
        p.recipient.startsWith(tag),
      );
      expect(problems.map((p) => p.givenUp).sort()).toEqual([false, true]);
      expect(problems[0]?.lastError).toBe('connection refused');
      const summary = await system.outboxSummary(Date.now());
      expect(summary.retrying).toBeGreaterThanOrEqual(1);
      expect(summary.givenUp24h).toBeGreaterThanOrEqual(1);

      expect(await system.retryEmails(givenUp, Date.now(), audit('support.outbox.retry'))).toBe(0);
      const now = Date.now();
      expect(await system.retryEmails(retrying, now, audit('support.outbox.retry'))).toBe(1);
      const { rows } = await handle.pool.query<{ due: boolean }>(
        'select next_attempt_at <= $2 as due from email_outbox where id = $1',
        [retrying, new Date(now)],
      );
      expect(rows[0]?.due).toBe(true);
    } finally {
      await handle.pool.query('delete from email_outbox where recipient = $1', [
        `${tag}@example.com`,
      ]);
      await handle.pool.query(
        "delete from platform_audit_events where at = '1960-01-01T00:00:00Z'",
      );
    }
  });
});
