import { ABUSE_THRESHOLDS } from '@klockr/domain';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAbuseAuditStore } from './abuse-audit-store';
import { createDatabase } from './client';
import { runMigrations } from './migrate';

/**
 * V1.1 slice 11d on PostgreSQL. Integration files share one database and run in parallel, so
 * this file counts on days in 2001, writes audit in 1960 and deletes only its own rows.
 */

const url = process.env.DATABASE_URL ?? 'postgres://klockr:klockr@localhost:54329/klockr_dev';
const handle = createDatabase(url);
const signals = new PgAbuseAuditStore(handle.db);

beforeAll(async () => {
  await runMigrations(handle);
});
afterAll(async () => {
  await handle.close();
});

describe('V1.1 slice 11d: abuse counters and audit search on PostgreSQL', () => {
  it('keeps one random salt per day and counts per client-day', async () => {
    const day = '2001-01-10';
    const salt = await signals.daySalt(day);
    expect(salt).toMatch(/^[0-9a-f]{64}$/);
    expect(await signals.daySalt(day)).toBe(salt);
    expect(await signals.daySalt('2001-01-11')).not.toBe(salt);

    const loud = `loud-${randomUUID()}`;
    const quiet = `quiet-${randomUUID()}`;
    for (let i = 0; i < ABUSE_THRESHOLDS.sign_in_failed; i++) {
      await signals.increment(day, loud, 'sign_in_failed');
    }
    await signals.increment(day, quiet, 'rate_limited');
    await signals.increment(day, quiet, 'rate_limited');

    const totals = await signals.dayTotals('2001-01-01');
    const jan10 = totals.find((t) => t.day === day);
    expect(jan10?.counts.sign_in_failed).toBeGreaterThanOrEqual(ABUSE_THRESHOLDS.sign_in_failed);

    const flagged = await signals.clientDaysReaching('2001-01-01', ABUSE_THRESHOLDS, 100_000);
    expect(flagged.map((r) => r.clientHash)).toContain(loud);
    expect(flagged.map((r) => r.clientHash)).not.toContain(quiet);
    const busiest = await signals.busiestClientDays('2001-01-01', 100_000);
    expect(busiest.find((r) => r.clientHash === quiet)?.counts.rate_limited).toBe(2);

    // Retention: counters before the cut-off and salts before the salt cut-off go.
    expect(await signals.purgeAbuse('2001-01-11', '2001-01-11')).toBeGreaterThanOrEqual(2);
    // Only this file's clients: other files and the E2E run count on current days.
    const left = (await signals.busiestClientDays('2001-01-01', 100_000)).map((r) => r.clientHash);
    expect(left).not.toContain(loud);
    expect(left).not.toContain(quiet);
    const { rows } = await handle.pool.query<{ day: string }>(
      "select day from abuse_salts where day like '2001-%' order by day",
    );
    expect(rows.map((r) => r.day)).toEqual(['2001-01-11']);
    await handle.pool.query("delete from abuse_salts where day like '2001-%'");
  });

  it('finds sign-in link floods per address', async () => {
    const email = `flood-${randomUUID()}@example.com`;
    const at = new Date(Date.UTC(2001, 0, 10, 12));
    for (let i = 0; i < 3; i++) {
      await handle.pool.query(
        `insert into magic_link_challenges (id, email, token_hash, created_at, expires_at)
         values ($1, $2, $3, $4, $4)`,
        [randomUUID(), email, randomUUID(), at],
      );
    }
    const floods = await signals.magicLinkRequests(Date.UTC(2001, 0, 10), 1000);
    expect(floods.find((f) => f.email === email)).toEqual({
      email,
      requests: 3,
      accountId: null,
      blockedAt: null,
    });
    await handle.pool.query('delete from magic_link_challenges where email = $1', [email]);
  });

  it('searches the platform and scoped audit together and purges old platform audit', async () => {
    const marker = randomUUID();
    const showId = randomUUID();
    // Before every other file's records (the lifecycle test writes platform audit at epoch 0),
    // so the retention purge below only ever removes this file's own record.
    const at = new Date(Date.UTC(1960, 5, 1));
    await handle.pool.query(
      `insert into platform_audit_events (id, at, admin_email, action, target_kind, target_id, details)
       values ($1, $2, 'support@klockr.example', 'support.scope.view', 'show', $3, '{}')`,
      [randomUUID(), at, marker],
    );
    await handle.pool.query(
      `insert into shows (id, title, ownership, primary_queue_id, created_at, last_active_at)
       values ($1, $2, 'account', $3, $4, $4)`,
      [showId, `Audit ${marker}`, randomUUID(), at],
    );
    await handle.pool.query(
      `insert into audit_events (id, show_id, at, actor_kind, actor_id, action, resource_kind, resource_id, details)
       values ($1, $2, $3, 'role_link', 'g1', 'timer.start', 'queue_item', $4, '{}')`,
      [randomUUID(), showId, new Date(Date.UTC(1960, 5, 2)), marker],
    );

    const found = await signals.searchAudit({
      source: 'all',
      actor: 'all',
      query: marker,
      action: '',
      from: null,
      to: null,
      limit: 50,
      offset: 0,
    });
    expect(found.rows.some((r) => r.source === 'platform' && r.actor.family === 'staff')).toBe(
      true,
    );
    expect(found.rows[0]).toMatchObject({
      source: 'scope',
      actor: { family: 'other', kind: 'role_link' },
      scope: { kind: 'show', id: showId },
    });
    const others = await signals.searchAudit({
      source: 'scope',
      actor: 'other',
      query: marker,
      action: 'timer.',
      from: Date.UTC(1960, 5, 2),
      to: Date.UTC(1960, 5, 3),
      limit: 50,
      offset: 0,
    });
    expect(others.total).toBe(1);
    const staff = await signals.searchAudit({
      source: 'platform',
      actor: 'staff',
      query: marker,
      action: 'support.',
      from: null,
      to: null,
      limit: 50,
      offset: 0,
    });
    expect(staff.total).toBe(1);

    expect(await signals.purgePlatformAuditBefore(Date.UTC(1961, 0, 1))).toBeGreaterThanOrEqual(1);
    const after = await signals.searchAudit({
      source: 'platform',
      actor: 'all',
      query: marker,
      action: '',
      from: null,
      to: null,
      limit: 50,
      offset: 0,
    });
    expect(after.total).toBe(0);
    await handle.pool.query('delete from shows where id = $1', [showId]);
  });
});
