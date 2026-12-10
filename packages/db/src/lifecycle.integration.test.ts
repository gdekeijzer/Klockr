import {
  authenticateToken,
  createEvent,
  createQuickTimer,
  createShowInEvent,
  DEFAULT_RETENTION,
  GrantAuthorizer,
  type LifecycleScopeRef,
  type PlatformDeps,
} from '@klockr/application';
import { FakeTokenService, RecordingEventPublisher } from '@klockr/application/testing';
import {
  ANONYMOUS_SHOW_TTL_MS,
  EventId,
  ManualClock,
  MINUTE_MS,
  ShowId,
  type EpochMs,
  type PlatformAuditRecord,
} from '@klockr/domain';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from './client';
import { PgLifecycleStore } from './lifecycle-store';
import { PgPlatformStore, PgWorkerHeartbeatStore } from './platform-store';
import { runMigrations } from './migrate';
import { PgIdempotencyStore, PgShowStore } from './repositories';

/**
 * M7 anonymous lifecycle on PostgreSQL. Integration files share one database and run in
 * parallel, so this test works in 2010 (far before every other file's clock) and only ever
 * deletes the scopes it created itself — never a global cleanup pass.
 */

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

const DAY = 86_400_000;
const url = process.env.DATABASE_URL ?? 'postgres://klockr:klockr@localhost:54329/klockr_dev';
const handle = createDatabase(url);
const tokens = new FakeTokenService(randomUUID().slice(0, 8));
const store = new PgShowStore(handle.db);
const lifecycle = new PgLifecycleStore(handle.db);

beforeAll(async () => {
  await runMigrations(handle);
});
afterAll(async () => {
  await handle.close();
});

function deps(clock: ManualClock): PlatformDeps {
  return {
    clock,
    shows: store,
    state: store,
    timers: store,
    grants: store,
    audit: store,
    locator: store,
    tokens,
    ids: { uuid: () => randomUUID() },
    idempotency: new PgIdempotencyStore(handle.db),
    events: new RecordingEventPublisher(),
    authorizer: new GrantAuthorizer({ grants: store, locator: store, clock }),
    eventStore: store,
    deviceStore: store,
    presence: { isConnected: () => false },
  };
}

const audit = (action: string, ref: { kind: string; id: string }): PlatformAuditRecord => ({
  id: randomUUID(),
  at: 0,
  adminAccountId: null,
  adminEmail: 'system:worker',
  action,
  target: { kind: ref.kind, id: ref.id },
  details: {},
});

async function auditActions(targetId: string): Promise<string[]> {
  const { rows } = await handle.pool.query<{ action: string }>(
    'select action from platform_audit_events where target_id = $1 order by seq',
    [targetId],
  );
  return rows.map((r) => r.action);
}

const isCandidate = async (id: string, now: EpochMs) =>
  (await lifecycle.findCleanupCandidates(now, 10_000)).some((c) => c.id === id);

describe('M7 anonymous lifecycle on PostgreSQL', () => {
  it('soft-deletes an expired, inactive Show, hides it, restores and purges it', async () => {
    const t0 = Date.UTC(2010, 0, 1, 9, 0);
    const clock = new ManualClock(t0);
    const created = await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps(clock));
    if (!created.ok) throw new Error('setup');
    const showId = ShowId(created.value.showId);
    const ref: LifecycleScopeRef = { kind: 'show', id: showId, title: 'Quick Timer' };

    // Expired at day 7; grace after expiry runs to day 14.
    const before = t0 + 14 * DAY - 1;
    expect(await isCandidate(showId, before)).toBe(false);
    expect(await lifecycle.softDelete(ref, before, audit('lifecycle.soft_delete', ref))).toBe(
      false,
    );

    // Activity (an open Board, for example) at day 10 protects it until day 17.
    await lifecycle.recordActivity({ showIds: [showId], eventIds: [] }, t0 + 10 * DAY);
    // Activity never moves backwards.
    await lifecycle.recordActivity({ showIds: [showId], eventIds: [] }, t0);
    const day14 = t0 + 14 * DAY;
    expect(await isCandidate(showId, day14)).toBe(false);
    expect(await lifecycle.softDelete(ref, day14, audit('lifecycle.soft_delete', ref))).toBe(false);

    const day17 = t0 + 17 * DAY;
    expect(await isCandidate(showId, day17)).toBe(true);
    expect(await lifecycle.softDelete(ref, day17, audit('lifecycle.soft_delete', ref))).toBe(true);
    // Idempotent.
    expect(await lifecycle.softDelete(ref, day17, audit('lifecycle.soft_delete', ref))).toBe(false);

    // Unreachable: no metadata, no aggregate, no credential works.
    clock.set(day17);
    expect(await store.getShow(showId)).toBeNull();
    expect(await store.loadShowAggregate(showId)).toBeNull();
    expect(await authenticateToken(created.value.ownerToken, 'owner', deps(clock))).toBeNull();
    expect(await authenticateToken(created.value.boardShareToken, 'board', deps(clock))).toBeNull();
    expect(await lifecycle.findLifecycleScope('show', showId)).toMatchObject({
      deletedAt: day17,
    });

    // Support restore: reachable again with fresh activity and a fresh lifetime.
    const day20 = t0 + 20 * DAY;
    expect(
      await lifecycle.restore(
        ref,
        day20,
        day20 + ANONYMOUS_SHOW_TTL_MS,
        audit('support.lifecycle.restore', ref),
      ),
    ).toBe(true);
    expect(await store.getShow(showId)).toMatchObject({
      lastActiveAt: day20,
      expiresAt: day20 + ANONYMOUS_SHOW_TTL_MS,
    });
    clock.set(day20);
    expect(await authenticateToken(created.value.ownerToken, 'owner', deps(clock))).not.toBeNull();

    // Deleted again later, purged only after 30 days.
    const day40 = t0 + 40 * DAY;
    expect(await lifecycle.softDelete(ref, day40, audit('lifecycle.soft_delete', ref))).toBe(true);
    expect(await lifecycle.purge(ref, day40 + 30 * DAY - 1, audit('lifecycle.purge', ref))).toBe(
      false,
    );
    expect(await lifecycle.purge(ref, day40 + 30 * DAY, audit('lifecycle.purge', ref))).toBe(true);
    const { rows } = await handle.pool.query('select id from shows where id = $1', [showId]);
    expect(rows).toHaveLength(0);
    expect(await lifecycle.findLifecycleScope('show', showId)).toBeNull();
    expect(await auditActions(showId)).toEqual([
      'lifecycle.soft_delete',
      'support.lifecycle.restore',
      'lifecycle.soft_delete',
      'lifecycle.purge',
    ]);
  });

  it('handles an anonymous Event together with its Shows; a used Show protects the Event', async () => {
    const t0 = Date.UTC(2010, 2, 1, 9, 0);
    const clock = new ManualClock(t0);
    const event = await createEvent({ name: 'Old congress', timeZone: 'UTC' }, deps(clock));
    if (!event.ok) throw new Error('setup');
    const eventId = event.value.eventId;
    const owner = must(await authenticateToken(event.value.ownerToken, 'event', deps(clock)));
    const inside = await createShowInEvent(
      eventId,
      { title: 'Main stage' },
      { actor: owner.actor },
      deps(clock),
    );
    if (!inside.ok) throw new Error('setup');
    const showId = inside.value.showId;
    const ref: LifecycleScopeRef = { kind: 'event', id: eventId, title: 'Old congress' };

    // A Show in an Event is never a cleanup candidate on its own.
    const day30 = t0 + 30 * DAY;
    expect(
      (await lifecycle.findCleanupCandidates(day30, 10_000)).some((c) => c.id === showId),
    ).toBe(false);

    // Activity on the Show at day 20 protects the whole Event until day 27.
    await lifecycle.recordActivity({ showIds: [showId], eventIds: [] }, t0 + 20 * DAY);
    const day26 = t0 + 26 * DAY;
    expect(await isCandidate(eventId, day26)).toBe(false);
    expect(await lifecycle.softDelete(ref, day26, audit('lifecycle.soft_delete', ref))).toBe(false);

    const day27 = t0 + 27 * DAY;
    expect(await isCandidate(eventId, day27)).toBe(true);
    expect(await lifecycle.softDelete(ref, day27, audit('lifecycle.soft_delete', ref))).toBe(true);
    expect(await store.loadEvent(EventId(eventId))).toBeNull();
    expect(await store.getShow(ShowId(showId))).toBeNull();
    clock.set(day27);
    expect(await authenticateToken(event.value.ownerToken, 'event', deps(clock))).toBeNull();

    // Restore brings back the Event and the Shows deleted with it.
    const day28 = t0 + 28 * DAY;
    expect(
      await lifecycle.restore(
        ref,
        day28,
        day28 + ANONYMOUS_SHOW_TTL_MS,
        audit('support.lifecycle.restore', ref),
      ),
    ).toBe(true);
    expect(await store.loadEvent(EventId(eventId))).not.toBeNull();
    expect(await store.getShow(ShowId(showId))).toMatchObject({ lastActiveAt: day28 });

    // The restored Shows got a fresh lifetime (expiry day 35, grace to day 42).
    const day41 = t0 + 41 * DAY;
    expect(await lifecycle.softDelete(ref, day41, audit('lifecycle.soft_delete', ref))).toBe(false);
    // Purge removes the Event and its Shows.
    const day42 = t0 + 42 * DAY;
    expect(await lifecycle.softDelete(ref, day42, audit('lifecycle.soft_delete', ref))).toBe(true);
    expect(await lifecycle.purge(ref, day42 + 30 * DAY, audit('lifecycle.purge', ref))).toBe(true);
    const { rows } = await handle.pool.query(
      'select id from shows where id = $1 union all select id from events where id = $2',
      [showId, eventId],
    );
    expect(rows).toHaveLength(0);
  });

  it('never deletes a claimed Show', async () => {
    const t0 = Date.UTC(2010, 5, 1, 9, 0);
    const clock = new ManualClock(t0);
    const created = await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps(clock));
    if (!created.ok) throw new Error('setup');
    const showId = created.value.showId;
    await handle.pool.query(
      `update shows set ownership = 'account', expires_at = null, claimed_at = $2 where id = $1`,
      [showId, new Date(t0)],
    );
    const later = t0 + 400 * DAY;
    expect(await isCandidate(showId, later)).toBe(false);
    const ref: LifecycleScopeRef = { kind: 'show', id: showId, title: 'Quick Timer' };
    expect(await lifecycle.softDelete(ref, later, audit('lifecycle.soft_delete', ref))).toBe(false);
  });

  it('housekeeping deletes only records past their retention', async () => {
    const old = new Date(Date.UTC(2005, 0, 1));
    const recent = new Date(Date.UTC(2009, 11, 31, 12));
    const oldId = randomUUID();
    const recentId = randomUUID();
    for (const [id, at] of [
      [oldId, old],
      [recentId, recent],
    ] as const) {
      await handle.pool.query(
        `insert into magic_link_challenges (id, email, token_hash, created_at, expires_at)
         values ($1, 'old@example.com', $2, $3, $3)`,
        [id, `hash-${id}`, at],
      );
    }
    const key = `lifecycle-${randomUUID()}`;
    await handle.pool.query(
      `insert into idempotency_records (scope, key, fingerprint, result, created_at)
       values ('test', $1, 'f', '{}'::jsonb, $2)`,
      [key, old],
    );
    const counts = await lifecycle.purgeExpiredRecords(Date.UTC(2010, 0, 1), DEFAULT_RETENTION);
    expect(counts.magicLinks).toBeGreaterThanOrEqual(1);
    expect(counts.idempotency).toBeGreaterThanOrEqual(1);
    const { rows } = await handle.pool.query<{ id: string }>(
      'select id from magic_link_challenges where id = any($1)',
      [[oldId, recentId]],
    );
    expect(rows.map((r) => r.id)).toEqual([recentId]);
    const idem = await handle.pool.query('select 1 from idempotency_records where key = $1', [key]);
    expect(idem.rows).toHaveLength(0);
    await handle.pool.query('delete from magic_link_challenges where id = $1', [recentId]);
  });

  it('records the worker heartbeat (upsert) and reads the latest one', async () => {
    const name = `test-worker-${randomUUID().slice(0, 8)}`;
    const beats = new PgWorkerHeartbeatStore(handle.db);
    const far = Date.UTC(2100, 0, 1);
    try {
      await beats.record({ name, version: 'a', startedAt: far, beatAt: far, lastCycle: [] });
      await beats.record({
        name,
        version: 'b',
        startedAt: far,
        beatAt: far + 60_000,
        lastCycle: [{ name: 'housekeeping', ok: true, durationMs: 4 }],
        mailTransport: 'smtp',
      });
      expect(await new PgPlatformStore(handle.db).latestWorkerHeartbeat()).toEqual({
        name,
        version: 'b',
        startedAt: far,
        beatAt: far + 60_000,
        lastCycle: [{ name: 'housekeeping', ok: true, durationMs: 4 }],
        mailTransport: 'smtp',
      });
    } finally {
      await handle.pool.query('delete from worker_heartbeats where name = $1', [name]);
    }
  });
});
