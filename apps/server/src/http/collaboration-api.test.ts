import {
  accessSnapshotSchema,
  createRoleLinkResponseSchema,
  membersResponseSchema,
  redeemRoleLinkResponseSchema,
} from '@klockr/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { connectError, cookieFrom, nextEvent, startTestServer } from '../testing/harness';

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

async function createShow(s: Server) {
  const res = await s.app.inject({
    method: 'POST',
    url: '/api/v1/shows',
    payload: { durationMs: 300_000 },
  });
  return {
    showId: res.json<{ showId: string }>().showId,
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
  return { showId: show.showId, session };
}

describe('M6 collaboration HTTP API and realtime', () => {
  it('a role link becomes a scoped HttpOnly cookie: Operator controls timers, not structure', async () => {
    server = await startTestServer();
    const show = await createShow(server);
    const created = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${show.showId}/role-links`,
      headers: { cookie: show.cookie },
      payload: { role: 'operator', label: 'Stage left' },
    });
    expect(created.statusCode).toBe(201);
    const link = createRoleLinkResponseSchema.parse(created.json());

    const redeemed = await server.app.inject({
      method: 'POST',
      url: '/api/v1/role-links/redeem',
      payload: { token: link.roleLinkToken },
    });
    expect(redeemResponse(redeemed.json())).toMatchObject({
      scope: { kind: 'show', id: show.showId },
      role: 'operator',
      label: 'Stage left',
    });
    const header = String(redeemed.headers['set-cookie']);
    expect(header).toMatch(/^klockr_role_[0-9a-f]+=klr_/);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Strict/i);
    const cookie = cookieFrom(redeemed.headers['set-cookie']);

    const access = accessSnapshotSchema.parse(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/v1/shows/${show.showId}/access`,
          headers: { cookie },
        })
      ).json(),
    );
    expect(access).toMatchObject({ via: 'role_link', role: 'operator', label: 'Stage left' });
    expect(access.permissions).toContain('timer.control');
    expect(access.permissions).not.toContain('queue.manage');

    const state = await server.app.inject({
      method: 'GET',
      url: `/api/v1/shows/${show.showId}/state`,
      headers: { cookie },
    });
    const itemId = must(
      state.json<{ queues: { items: { id: string }[] }[] }>().queues[0]?.items[0],
    ).id;
    const start = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${show.showId}/commands`,
      headers: { cookie },
      payload: {
        commandId: crypto.randomUUID(),
        type: 'timer.start',
        payload: { queueItemId: itemId },
      },
    });
    expect(start.statusCode).toBe(200);
    const edit = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${show.showId}/commands`,
      headers: { cookie },
      payload: {
        commandId: crypto.randomUUID(),
        type: 'item.delete',
        payload: { queueItemId: itemId },
      },
    });
    expect(edit.statusCode).toBe(403);
    const links = await server.app.inject({
      method: 'GET',
      url: `/api/v1/shows/${show.showId}/role-links`,
      headers: { cookie },
    });
    expect(links.statusCode).toBe(403);
  });

  it('revoking a role link closes its realtime connection at once', async () => {
    server = await startTestServer();
    const show = await createShow(server);
    const link = createRoleLinkResponseSchema.parse(
      (
        await server.app.inject({
          method: 'POST',
          url: `/api/v1/shows/${show.showId}/role-links`,
          headers: { cookie: show.cookie },
          payload: { role: 'viewer' },
        })
      ).json(),
    );
    const cookie = cookieFrom(
      (
        await server.app.inject({
          method: 'POST',
          url: '/api/v1/role-links/redeem',
          payload: { token: link.roleLinkToken },
        })
      ).headers['set-cookie'],
    );
    const operator = server.connect({ role: 'operator', showId: show.showId }, cookie);
    const access = nextEvent(operator, 'access.state');
    const snapshot = nextEvent(operator, 'show.snapshot');
    expect(await access).toMatchObject({ via: 'role_link', role: 'viewer' });
    await snapshot;

    const revoked = nextEvent(operator, 'access.revoked');
    const res = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${show.showId}/role-links/${link.roleLink.id}/revoke`,
      headers: { cookie: show.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(await revoked).toEqual({ reason: 'access_revoked' });
    const again = server.connect({ role: 'operator', showId: show.showId }, cookie);
    expect((await connectError(again)).message).toBe('unauthorized');
  });

  it('invite -> accept signs the invitee in as member; role changes arrive live; removal cuts off', async () => {
    server = await startTestServer({ publicUrl: 'https://acc.klockr.live' });
    const { showId, session: owner } = await claimedShow(server);
    const invited = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${showId}/invitations`,
      headers: { cookie: owner },
      payload: { email: 'op@example.com', role: 'operator' },
    });
    expect(invited.statusCode).toBe(201);
    expect(server.store.outbox.at(-1)?.email.text).toContain(
      'https://acc.klockr.live/invite#token=kli_',
    );
    const accepted = await server.app.inject({
      method: 'POST',
      url: '/api/v1/invitations/accept',
      payload: { token: lastToken(server) },
    });
    expect(accepted.json()).toMatchObject({
      account: { email: 'op@example.com' },
      scope: { kind: 'show', id: showId },
      joined: true,
    });
    const op = cookieFrom(accepted.headers['set-cookie']);
    expect(op).toMatch(/^klockr_session=kls_/);

    const members = membersResponseSchema.parse(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/v1/shows/${showId}/members`,
          headers: { cookie: owner },
        })
      ).json(),
    );
    const opGrant = must(members.members.find((m) => m.email === 'op@example.com')).grantId;
    // The Operator may not see or manage members.
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/v1/shows/${showId}/members`,
          headers: { cookie: op },
        })
      ).statusCode,
    ).toBe(403);

    const socket = server.connect({ role: 'operator', showId }, op);
    const first = nextEvent(socket, 'access.state');
    const snap = nextEvent(socket, 'show.snapshot');
    expect(await first).toMatchObject({ via: 'account', role: 'operator' });
    await snap;

    const changed = nextEvent(socket, 'access.state');
    expect(
      (
        await server.app.inject({
          method: 'POST',
          url: `/api/v1/shows/${showId}/members/${opGrant}/role`,
          headers: { cookie: owner },
          payload: { role: 'viewer' },
        })
      ).statusCode,
    ).toBe(200);
    const downgraded = await changed;
    expect(downgraded.role).toBe('viewer');
    expect(downgraded.permissions).not.toContain('timer.control');

    const gone = nextEvent(socket, 'access.revoked');
    await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${showId}/members/${opGrant}/remove`,
      headers: { cookie: owner },
    });
    expect(await gone).toEqual({ reason: 'access_revoked' });

    // The last Owner cannot be removed.
    const ownerGrant = must(members.members.find((m) => m.role === 'owner')).grantId;
    const last = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${showId}/members/${ownerGrant}/remove`,
      headers: { cookie: owner },
    });
    expect(last.statusCode).toBe(409);
  });

  it('an anonymous owner cannot invite members (claim first)', async () => {
    server = await startTestServer();
    const show = await createShow(server);
    const res = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${show.showId}/invitations`,
      headers: { cookie: show.cookie },
      payload: { email: 'op@example.com', role: 'operator' },
    });
    expect(res.statusCode).toBe(403);
  });
});

function redeemResponse(body: unknown) {
  return redeemRoleLinkResponseSchema.parse(body);
}
