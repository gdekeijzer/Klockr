import {
  createDatabase,
  PgAccountStore,
  PgIdempotencyStore,
  PgLifecycleStore,
  PgAccountAdminStore,
  PgScopeAdminStore,
  PgAbuseAuditStore,
  PgSystemStore,
  PgDemoStore,
  PgPlatformStaffStore,
  PgPlatformStore,
  PgShowStore,
  runMigrations,
} from '@klockr/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_RETENTION } from '@klockr/application';
import { ManualClock } from '@klockr/domain';
import { runDemoFlow, runDemoOffer, runSelfServiceDemo } from './testing/demo-flow';
import { cookieFrom, nextEvent, startTestServer } from './testing/harness';

const url = process.env.DATABASE_URL ?? 'postgres://klockr:klockr@localhost:54329/klockr_dev';
const handle = createDatabase(url);
const persistence = () => ({
  store: new PgShowStore(handle.db),
  idempotency: new PgIdempotencyStore(handle.db),
  accounts: new PgAccountStore(handle.db),
  platform: new PgPlatformStore(handle.db),
  lifecycle: new PgLifecycleStore(handle.db),
  staff: new PgPlatformStaffStore(handle.db),
  accountAdmin: new PgAccountAdminStore(handle.db),
  scopeAdmin: new PgScopeAdminStore(handle.db),
  signals: new PgAbuseAuditStore(handle.db),
  system: new PgSystemStore(handle.db),
  demos: new PgDemoStore(handle.db),
});

beforeAll(async () => {
  await runMigrations(handle);
});
afterAll(async () => {
  await handle.close();
});

describe('server + PostgreSQL (requires PostgreSQL)', () => {
  it('runs a demo Event from making it to its expiry (ADR-0015)', async () => {
    const clock = new ManualClock(Date.UTC(2011, 2, 3, 9, 42));
    const server = await startTestServer({ persistence: persistence(), clock, demos: true });
    try {
      await runDemoFlow(server, clock);
    } finally {
      await server.close();
    }
  });

  it('offers a demo by mail, renews, extends and withdraws it; the address is erased', async () => {
    const start = Date.UTC(2012, 2, 3, 9, 42);
    const clock = new ManualClock(start);
    const server = await startTestServer({ persistence: persistence(), clock, demos: true });
    let address = '';
    const count = async () =>
      (await handle.pool.query('select 1 from demos where customer_email = $1', [address]))
        .rowCount;
    try {
      await runDemoOffer(server, clock, async (to) => {
        address = to;
        const { rows } = await handle.pool.query<{ body: string }>(
          'select body from email_outbox where recipient = $1',
          [to],
        );
        return rows.map((r) => r.body);
      });
      const policy = { ...DEFAULT_RETENTION };
      const day = 86_400_000;
      const lifecycle = new PgLifecycleStore(handle.db);
      await lifecycle.purgeExpiredRecords(clock.now() + 29 * day, policy);
      expect(await count()).toBe(1);
      await lifecycle.purgeExpiredRecords(clock.now() + 31 * day, policy);
      expect(await count()).toBe(0);
    } finally {
      await handle.pool.query('delete from email_outbox where recipient = $1', [address]);
      await server.close();
    }
  });

  it('runs a self-service demo, which the ordinary cleanup removes', async () => {
    const day = 86_400_000;
    const clock = new ManualClock(Date.UTC(2013, 2, 3, 9, 42));
    const server = await startTestServer({ persistence: persistence(), clock, demos: true });
    const lifecycle = new PgLifecycleStore(handle.db);
    const made = clock.now();
    try {
      const id = await runSelfServiceDemo(server, clock);
      const due = async (at: number) =>
        (await lifecycle.findCleanupCandidates(at, 10_000)).some((c) => c.id === id);
      expect(await due(made + 13 * day)).toBe(false);
      expect(await due(made + 14 * day + 3_600_000)).toBe(true);
    } finally {
      await server.close();
    }
  });

  it('a Quick Timer survives a server restart; board token reads but cannot mutate', async () => {
    const first = await startTestServer({ persistence: persistence() });
    const created = await fetch(`${first.baseUrl}/api/v1/shows`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ durationMs: 120_000 }),
    });
    expect(created.status).toBe(201);
    const { showId, boardShareToken } = (await created.json()) as {
      showId: string;
      boardShareToken: string;
    };
    const cookie = cookieFrom(created.headers.getSetCookie());
    const state = (await (
      await fetch(`${first.baseUrl}/api/v1/shows/${showId}/state`, { headers: { cookie } })
    ).json()) as {
      queues: { items: { id: string }[] }[];
    };
    const itemId = state.queues[0]?.items[0]?.id ?? '';

    const start = await fetch(`${first.baseUrl}/api/v1/shows/${showId}/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        commandId: crypto.randomUUID(),
        type: 'timer.start',
        payload: { queueItemId: itemId },
      }),
    });
    expect(start.status).toBe(200);
    await first.close();

    // New process-equivalent: fresh app, fresh repositories, same database.
    const second = await startTestServer({ persistence: persistence() });
    try {
      const reloaded = await fetch(`${second.baseUrl}/api/v1/shows/${showId}/state`, {
        headers: { cookie },
      });
      expect(reloaded.status).toBe(200);
      expect(await reloaded.json()).toMatchObject({
        queues: [{ currentItemId: itemId, items: [{ timer: { status: 'running', revision: 1 } }] }],
      });

      const board = await fetch(`${second.baseUrl}/api/v1/board/state`, {
        headers: { authorization: `Bearer ${boardShareToken}` },
      });
      expect(board.status).toBe(200);
      expect(await board.json()).toMatchObject({
        queues: [{ timers: [{ status: 'running', revision: 1 }] }],
      });

      const socket = second.connect({ role: 'board', boardShareToken });
      expect((await nextEvent(socket, 'board.snapshot')).queues[0]?.timers[0]?.revision).toBe(1);

      const mutate = await fetch(`${second.baseUrl}/api/v1/shows/${showId}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${boardShareToken}` },
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          type: 'timer.stop',
          payload: { queueItemId: itemId },
        }),
      });
      expect(mutate.status).toBe(401);
      const after = await fetch(`${second.baseUrl}/api/v1/board/state`, {
        headers: { authorization: `Bearer ${boardShareToken}` },
      });
      expect(await after.json()).toMatchObject({ queues: [{ timers: [{ status: 'running' }] }] });
    } finally {
      await second.close();
    }
  });
});
