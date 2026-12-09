import type { InMemoryLifecycle } from '@klockr/application/testing';
import {
  lifecycleQueueResponseSchema,
  systemHealthSchema,
  meResponseSchema,
  platformAuditResponseSchema,
  supportShowDetailSchema,
} from '@klockr/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { cookieFrom, nextEvent, startTestServer } from '../testing/harness';

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

type Server = Awaited<ReturnType<typeof startTestServer>>;
let server: Server | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

/** All cookies of a Set-Cookie header as one Cookie header value. */
function cookiesFrom(setCookie: string | string[] | undefined): string {
  const headers = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return headers.map((h) => h.split(';')[0] ?? '').join('; ');
}

async function createShow(s: Server) {
  const res = await s.app.inject({
    method: 'POST',
    url: '/api/v1/shows',
    payload: { durationMs: 300_000 },
  });
  const body = res.json<{ showId: string; boardShareToken: string }>();
  return {
    showId: body.showId,
    boardShareToken: body.boardShareToken,
    cookie: cookieFrom(res.headers['set-cookie']),
  };
}

function lastToken(s: Server): string {
  return /#token=(\S+)/.exec(s.store.outbox.at(-1)?.email.text ?? '')?.[1] ?? '';
}

async function login(s: Server, email: string): Promise<string> {
  await s.app.inject({ method: 'POST', url: '/api/v1/auth/magic-link', payload: { email } });
  const verified = await s.app.inject({
    method: 'POST',
    url: '/api/v1/auth/verify',
    payload: { token: lastToken(s) },
  });
  return cookieFrom(verified.headers['set-cookie']);
}

/** A Show claimed by jan@example.com; returns the Owner's session cookie. */
async function claimedShow(s: Server) {
  const show = await createShow(s);
  const session = await login(s, 'jan@example.com');
  const claimed = await s.app.inject({
    method: 'POST',
    url: `/api/v1/shows/${show.showId}/claim`,
    headers: { cookie: `${show.cookie}; ${session}` },
  });
  expect(claimed.statusCode).toBe(200);
  return { ...show, session };
}

const ADMIN = 'support@klockr.example';

async function me(s: Server, cookie: string) {
  const res = await s.app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } });
  return res.statusCode === 200 ? meResponseSchema.parse(res.json()) : res.statusCode;
}

describe('M6 platform support HTTP API', () => {
  it('only a configured Platform Admin reaches the support API, never via Show RBAC', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const { showId, session } = await claimedShow(server);
    const admin = await login(server, ADMIN);
    const get = (url: string, cookie?: string) =>
      must(server).app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
    expect((await get('/api/v1/platform/overview')).statusCode).toBe(401);
    expect((await get('/api/v1/platform/overview', session)).statusCode).toBe(403);
    expect((await get('/api/v1/platform/overview', admin)).statusCode).toBe(200);
    // Platform Admin is not a Show capability.
    expect((await get(`/api/v1/shows/${showId}/state`, admin)).statusCode).toBe(401);
    const detail = supportShowDetailSchema.parse(
      (await get(`/api/v1/platform/shows/${showId}`, admin)).json(),
    );
    expect(detail.grants.map((g) => g.kind)).toContain('member');
    const meAdmin = await me(server, admin);
    expect(typeof meAdmin === 'object' && meAdmin.support).toEqual({
      platformAdmin: true,
      impersonation: null,
    });
  });

  it('support revokes a compromised share: the Board is cut off, both trails record it', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const { showId, boardShareToken } = await claimedShow(server);
    const admin = await login(server, ADMIN);
    const detail = supportShowDetailSchema.parse(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/v1/platform/shows/${showId}`,
          headers: { cookie: admin },
        })
      ).json(),
    );
    const share = must(detail.grants.find((g) => g.kind === 'board_share'));
    const revoked = await server.app.inject({
      method: 'POST',
      url: `/api/v1/platform/grants/${share.id}/revoke`,
      headers: { cookie: admin },
      payload: { reason: 'Shared on social media' },
    });
    expect(revoked.statusCode).toBe(200);
    const board = await server.app.inject({
      method: 'GET',
      url: '/api/v1/board/state',
      headers: { authorization: `Bearer ${boardShareToken}` },
    });
    expect(board.statusCode).toBe(401);
    expect(server.store.audit.at(-1)).toMatchObject({
      action: 'support.grant.revoke',
      actor: { kind: 'platform_admin' },
    });
  });

  it('impersonation: explicit, bound to the admin session, attributable, and exit cuts it off', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const { showId, session } = await claimedShow(server);
    const admin = await login(server, ADMIN);
    const janId = must(
      [...server.store.accounts.values()].find((a) => a.email === 'jan@example.com'),
    ).id;
    const noReason = await server.app.inject({
      method: 'POST',
      url: '/api/v1/platform/impersonation',
      headers: { cookie: admin },
      payload: { accountId: janId, reason: '' },
    });
    expect(noReason.statusCode).toBe(400);
    const notAdmin = await server.app.inject({
      method: 'POST',
      url: '/api/v1/platform/impersonation',
      headers: { cookie: session },
      payload: { accountId: janId, reason: 'Ticket 4711' },
    });
    expect(notAdmin.statusCode).toBe(403);

    const started = await server.app.inject({
      method: 'POST',
      url: '/api/v1/platform/impersonation',
      headers: { cookie: admin },
      payload: { accountId: janId, reason: 'Ticket 4711' },
    });
    expect(started.statusCode).toBe(201);
    const support = cookiesFrom(started.headers['set-cookie']);
    expect(support).toMatch(/klockr_support=kls_/);
    expect(support).toMatch(/klockr_support_active=1/);
    const acting = `${admin}; ${support}`;

    const asJan = await me(server, acting);
    expect(typeof asJan === 'object' && asJan.account.email).toBe('jan@example.com');
    expect(typeof asJan === 'object' && asJan.support.impersonation?.adminEmail).toBe(ADMIN);
    // A copied support cookie without the admin's own session is worthless.
    expect(await me(server, support)).toBe(401);

    // Acting as Jan: his grants, attributed to the admin.
    const state = await server.app.inject({
      method: 'GET',
      url: `/api/v1/shows/${showId}/state`,
      headers: { cookie: acting },
    });
    expect(state.statusCode).toBe(200);
    const link = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${showId}/role-links`,
      headers: { cookie: acting },
      payload: { role: 'viewer' },
    });
    expect(link.statusCode).toBe(201);
    const adminId = must([...server.store.accounts.values()].find((a) => a.email === ADMIN)).id;
    expect(server.store.audit.at(-1)?.actor).toEqual({
      kind: 'user',
      id: janId,
      impersonatedBy: adminId,
    });

    // An open realtime connection is closed when support exits.
    const socket = server.connect({ role: 'operator', showId }, acting);
    expect(await nextEvent(socket, 'access.state')).toMatchObject({ via: 'account' });
    const cut = nextEvent(socket, 'access.revoked');
    const ended = await server.app.inject({
      method: 'POST',
      url: '/api/v1/platform/impersonation/end',
      headers: { cookie: acting },
    });
    expect(ended.statusCode).toBe(200);
    expect(await cut).toEqual({ reason: 'access_revoked' });
    const back = await me(server, acting);
    expect(typeof back === 'object' && back.account.email).toBe(ADMIN);

    const trail = platformAuditResponseSchema.parse(
      (
        await server.app.inject({
          method: 'GET',
          url: '/api/v1/platform/audit',
          headers: { cookie: admin },
        })
      ).json(),
    );
    expect(trail.events.map((e) => e.action)).toEqual([
      'support.impersonation.end',
      'support.impersonation.start',
    ]);
  });
});

describe('M7 platform lifecycle HTTP API', () => {
  it('lists the cleanup queue and restores a soft-deleted Show with a reason (admins only)', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const lifecycle = server.services.lifecycle as InMemoryLifecycle;
    const id = '00000000-0000-4000-8000-000000000001';
    const now = server.services.clock.now();
    lifecycle.add({
      kind: 'show',
      id,
      title: 'Forgotten timer',
      createdAt: now - 30 * 86_400_000,
      lastActiveAt: now - 30 * 86_400_000,
      expiresAt: now - 23 * 86_400_000,
      deletedAt: now - 86_400_000,
      shows: 1,
    });
    const admin = await login(server, ADMIN);
    const user = await login(server, 'jan@example.com');

    const denied = await server.app.inject({
      method: 'GET',
      url: '/api/v1/platform/lifecycle',
      headers: { cookie: user },
    });
    expect(denied.statusCode).toBe(403);

    const queue = await server.app.inject({
      method: 'GET',
      url: '/api/v1/platform/lifecycle',
      headers: { cookie: admin },
    });
    expect(queue.statusCode).toBe(200);
    expect(lifecycleQueueResponseSchema.parse(queue.json()).scopes).toEqual([
      expect.objectContaining({ id, state: 'deleted', purgeAt: now + 29 * 86_400_000 }),
    ]);

    const restore = (cookie: string, reason: string) =>
      server?.app.inject({
        method: 'POST',
        url: `/api/v1/platform/lifecycle/show/${id}/restore`,
        headers: { cookie },
        payload: { reason },
      });
    expect((await restore(user, 'Customer asked'))?.statusCode).toBe(403);
    expect((await restore(admin, 'no'))?.statusCode).toBe(400);
    expect((await restore(admin, 'Customer asked for it back'))?.statusCode).toBe(200);
    expect(lifecycle.scopes.get(id)?.deletedAt).toBeNull();
    expect(lifecycle.audit.at(-1)).toMatchObject({
      action: 'support.lifecycle.restore',
      adminEmail: ADMIN,
    });
  });
});

describe('M7 platform System panel API', () => {
  it('reports realtime connections, command outcomes and the worker heartbeat to admins only', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const show = await createShow(server);
    const operator = server.connect({ role: 'operator', showId: show.showId }, show.cookie);
    await nextEvent(operator, 'show.snapshot');
    const rejected = server.connect({ role: 'board', boardShareToken: 'klb_nope' });
    await new Promise((resolve) => rejected.once('connect_error', resolve));
    const command = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${show.showId}/commands`,
      headers: { cookie: show.cookie },
      payload: {
        commandId: crypto.randomUUID(),
        type: 'timer.start',
        payload: { queueItemId: '00000000-0000-4000-8000-000000000000' },
      },
    });
    expect(command.statusCode).toBe(404);
    expect(command.headers['cache-control']).toBe('no-store');
    expect(command.headers['x-content-type-options']).toBe('nosniff');
    server.store.workerHeartbeat = {
      name: 'worker',
      version: 'abc',
      startedAt: server.services.clock.now() - 60_000,
      beatAt: server.services.clock.now() - 10_000,
      lastCycle: [{ name: 'anonymous-cleanup', ok: true, durationMs: 3 }],
    };

    const user = await login(server, 'jan@example.com');
    const denied = await server.app.inject({
      method: 'GET',
      url: '/api/v1/platform/system',
      headers: { cookie: user },
    });
    expect(denied.statusCode).toBe(403);

    const admin = await login(server, ADMIN);
    const res = await server.app.inject({
      method: 'GET',
      url: '/api/v1/platform/system',
      headers: { cookie: admin },
    });
    expect(res.statusCode).toBe(200);
    const system = systemHealthSchema.parse(res.json());
    expect(system.server).toMatchObject({ version: 'test', database: 'skipped' });
    expect(system.realtime.connections).toEqual({ operator: 1 });
    expect(system.realtime.rejected).toEqual({ unauthorized: 1 });
    expect(system.commands.total).toBe(1);
    expect(system.commands.byStatus[String(command.statusCode)]).toBe(1);
    expect(system.worker).toMatchObject({ version: 'abc', status: 'ok' });
  });
});
