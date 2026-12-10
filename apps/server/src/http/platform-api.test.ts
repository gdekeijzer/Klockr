import type { InMemoryLifecycle } from '@klockr/application/testing';
import {
  confirmEnrolmentResponseSchema,
  platformMeResponseSchema,
  staffListResponseSchema,
  startEnrolmentResponseSchema,
  lifecycleQueueResponseSchema,
  systemHealthSchema,
  meResponseSchema,
  platformAuditResponseSchema,
  supportShowDetailSchema,
  supportAccountDetailSchema,
  supportAccountsResponseSchema,
  confirmEmailChangeResponseSchema,
  platformAccessResponseSchema,
  platformScopeDetailSchema,
  platformScopesResponseSchema,
  platformAbuseResponseSchema,
  platformAuditSearchResponseSchema,
  platformSettingsSchema,
  publicNoticeSchema,
  systemOpsSchema,
} from '@klockr/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { base32Decode, hotp } from '../infra/totp';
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

/** The current authenticator code for a base32 secret (RFC 6238, 30-second steps). */
function totpNow(secret: string, offsetSteps = 0): string {
  return hotp(base32Decode(secret), Math.floor(Date.now() / 30_000) + offsetSteps);
}

/**
 * Sign in and set up two-factor sign-in (bootstrap Owner or invited staff): returns the cookies
 * of the Account session plus the platform session, and the authenticator secret.
 */
async function staffLoginWithSecret(s: Server, email: string) {
  const session = await login(s, email);
  const started = await s.app.inject({
    method: 'POST',
    url: '/api/v1/platform/enrol/start',
    headers: { cookie: session },
  });
  expect(started.statusCode).toBe(200);
  const { secret } = startEnrolmentResponseSchema.parse(started.json());
  const confirmed = await s.app.inject({
    method: 'POST',
    url: '/api/v1/platform/enrol/confirm',
    headers: { cookie: session },
    payload: { code: totpNow(secret) },
  });
  expect(confirmed.statusCode).toBe(200);
  const platform = cookiesFrom(confirmed.headers['set-cookie']);
  return {
    cookie: `${session}; ${platform}`,
    session,
    secret,
    setCookie: confirmed.headers['set-cookie'],
    recoveryCodes: confirmEnrolmentResponseSchema.parse(confirmed.json()).recoveryCodes,
  };
}

async function staffLogin(s: Server, email: string): Promise<string> {
  return (await staffLoginWithSecret(s, email)).cookie;
}

async function me(s: Server, cookie: string) {
  const res = await s.app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } });
  return res.statusCode === 200 ? meResponseSchema.parse(res.json()) : res.statusCode;
}

describe('M6 platform support HTTP API', () => {
  it('only staff in a platform session reach the support API, never via Show RBAC', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const { showId, session } = await claimedShow(server);
    const { cookie: admin, session: adminSession } = await staffLoginWithSecret(server, ADMIN);
    const get = (url: string, cookie?: string) =>
      must(server).app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
    expect((await get('/api/v1/platform/overview')).statusCode).toBe(401);
    expect((await get('/api/v1/platform/overview', session)).statusCode).toBe(403);
    // The Account session alone (no second factor) is not enough.
    expect((await get('/api/v1/platform/overview', adminSession)).statusCode).toBe(403);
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
    const admin = await staffLogin(server, ADMIN);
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
    const admin = await staffLogin(server, ADMIN);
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
    expect(trail.events.map((e) => e.action).filter((a) => a.startsWith('support.'))).toEqual([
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
      ownership: 'anonymous',
      id,
      title: 'Forgotten timer',
      createdAt: now - 30 * 86_400_000,
      lastActiveAt: now - 30 * 86_400_000,
      expiresAt: now - 23 * 86_400_000,
      deletedAt: now - 86_400_000,
      shows: 1,
    });
    const admin = await staffLogin(server, ADMIN);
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

    const admin = await staffLogin(server, ADMIN);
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

describe('V1.1 platform staff login HTTP API (ADR-0014)', () => {
  const meOf = async (s: Server, cookie: string) =>
    platformMeResponseSchema.parse(
      (
        await s.app.inject({ method: 'GET', url: '/api/v1/platform/me', headers: { cookie } })
      ).json(),
    );

  it('walks sign in → enrol → ready, with a strict HttpOnly cookie bound to the session', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    expect((await meOf(server, '')).next).toBe('sign_in');
    const jan = await login(server, 'jan@example.com');
    expect((await meOf(server, jan)).next).toBe('none');
    const enrol = await server.app.inject({
      method: 'POST',
      url: '/api/v1/platform/enrol/start',
      headers: { cookie: jan },
    });
    expect(enrol.statusCode).toBe(403);

    const first = await login(server, ADMIN);
    expect(await meOf(server, first)).toMatchObject({ next: 'enrol', bootstrap: true });
    const { cookie, session, setCookie, recoveryCodes } = await staffLoginWithSecret(server, ADMIN);
    const header = (Array.isArray(setCookie) ? setCookie : [setCookie ?? '']).join('\n');
    expect(header).toMatch(/klockr_platform=klx_[^;]+;.*HttpOnly/i);
    expect(header).toMatch(/SameSite=Strict/i);
    expect(recoveryCodes).toHaveLength(10);
    expect(await meOf(server, cookie)).toMatchObject({
      next: 'ready',
      staff: { role: 'owner', status: 'active', totpEnrolled: true },
    });
    // The platform cookie in another browser (another Account session) is worthless.
    const otherBrowser = await login(server, ADMIN);
    const platformOnly = cookie.replace(session, '').replace(/^; /, '');
    expect((await meOf(server, `${otherBrowser}; ${platformOnly}`)).next).toBe('verify');

    // Signing out of the platform keeps the Account session.
    const out = await server.app.inject({
      method: 'POST',
      url: '/api/v1/platform/session/end',
      headers: { cookie },
    });
    expect(out.statusCode).toBe(204);
    expect((await meOf(server, cookie)).next).toBe('verify');
    // A recovery code opens a new platform session.
    const again = await server.app.inject({
      method: 'POST',
      url: '/api/v1/platform/session',
      headers: { cookie: session },
      payload: { code: recoveryCodes[0] },
    });
    expect(again.statusCode).toBe(204);
  });

  it('pauses after five wrong codes per account', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const { session } = await staffLoginWithSecret(server, ADMIN);
    const attempt = (code: string) =>
      must(server).app.inject({
        method: 'POST',
        url: '/api/v1/platform/session',
        headers: { cookie: session },
        payload: { code },
      });
    for (let i = 0; i < 5; i++) expect((await attempt('000000')).statusCode).toBe(400);
    const paused = await attempt('000000');
    expect(paused.statusCode).toBe(429);
  });

  it('staff management needs the Owner role and a fresh step-up; the list never leaks secrets', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const { cookie: owner, secret } = await staffLoginWithSecret(server, ADMIN);
    const invite = (cookie: string, email: string, role = 'support') =>
      must(server).app.inject({
        method: 'POST',
        url: '/api/v1/platform/staff',
        headers: { cookie },
        payload: { email, role },
      });
    expect((await invite(owner, 'ana@klockr.example')).statusCode).toBe(201);
    expect(server.store.outbox.at(-1)?.email.to).toBe('ana@klockr.example');
    const ana = await staffLogin(server, 'ana@klockr.example');
    // Support staff cannot manage staff.
    expect((await invite(ana, 'bob@klockr.example')).statusCode).toBe(403);
    const list = await server.app.inject({
      method: 'GET',
      url: '/api/v1/platform/staff',
      headers: { cookie: owner },
    });
    const staff = staffListResponseSchema.parse(list.json()).staff;
    expect(staff.map((m) => [m.email, m.role, m.status])).toEqual([
      [ADMIN, 'owner', 'active'],
      ['ana@klockr.example', 'support', 'active'],
    ]);
    expect(JSON.stringify(list.json())).not.toMatch(
      /totpSecret|PendingSecret|LastStep|recoveryCode|Hash|v1\./,
    );

    // Outside the step-up window an Owner must confirm with a code first.
    const ownerId = must([...server.store.accounts.values()].find((a) => a.email === ADMIN)).id;
    for (const entry of server.store.platformSessions.values()) {
      if (entry.session.accountId === ownerId) {
        server.store.platformSessions.set(entry.session.id, {
          ...entry,
          session: { ...entry.session, stepUpAt: entry.session.stepUpAt - 11 * 60_000 },
        });
      }
    }
    const stale = await invite(owner, 'bob@klockr.example');
    expect(stale.statusCode).toBe(403);
    expect(stale.json()).toMatchObject({ error: { code: 'step_up_required' } });
    const stepUp = await server.app.inject({
      method: 'POST',
      url: '/api/v1/platform/step-up',
      headers: { cookie: owner },
      payload: { code: totpNow(secret, 1) },
    });
    expect(stepUp.statusCode).toBe(204);
    expect((await invite(owner, 'bob@klockr.example')).statusCode).toBe(201);

    const anaId = must(staff.find((m) => m.email === 'ana@klockr.example')).accountId;
    const suspend = await server.app.inject({
      method: 'POST',
      url: `/api/v1/platform/staff/${anaId}/suspend`,
      headers: { cookie: owner },
    });
    expect(suspend.statusCode).toBe(200);
    expect((await meOf(server, ana)).next).toBe('none');
    const self = await server.app.inject({
      method: 'POST',
      url: `/api/v1/platform/staff/${ownerId}/remove`,
      headers: { cookie: owner },
    });
    expect(self.statusCode).toBe(400);
  });

  it('reports a missing KLOCKR_SECRET_KEY instead of enrolling', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN], secretBox: null });
    const session = await login(server, ADMIN);
    expect((await meOf(server, session)).configured).toBe(false);
    const started = await server.app.inject({
      method: 'POST',
      url: '/api/v1/platform/enrol/start',
      headers: { cookie: session },
    });
    expect(started.statusCode).toBe(503);
  });
});

describe('V1.1 slice 11b: accounts HTTP API', () => {
  it('lists and inspects accounts; blocks (sessions end), unblocks and changes the address', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const s = server;
    const { session: jan } = await claimedShow(s);
    const admin = await staffLogin(s, ADMIN);
    const call = (method: 'GET' | 'POST', url: string, payload?: object, cookie = admin) =>
      s.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

    const list = supportAccountsResponseSchema.parse(
      (await call('GET', '/api/v1/platform/accounts?query=jan@&status=all')).json(),
    );
    expect(list.total).toBe(1);
    const janId = must(list.accounts[0]).id;
    const detail = supportAccountDetailSchema.parse(
      (await call('GET', `/api/v1/platform/accounts/${janId}`)).json(),
    );
    expect(detail.scopes.map((x) => x.role)).toEqual(['owner']);
    expect(detail.sessions).toHaveLength(1);
    expect((await call('GET', '/api/v1/platform/accounts?status=nope')).statusCode).toBe(400);

    const block = `/api/v1/platform/accounts/${janId}/block`;
    expect((await call('POST', block, { reason: 'x' })).statusCode).toBe(400);
    expect((await call('POST', block, { reason: 'Abuse report 9' })).statusCode).toBe(200);
    expect(await me(s, jan)).toBe(401);
    const blocked = supportAccountsResponseSchema.parse(
      (await call('GET', '/api/v1/platform/accounts?status=blocked')).json(),
    );
    expect(blocked.accounts.map((a) => a.email)).toEqual(['jan@example.com']);
    expect(
      (await call('POST', `/api/v1/platform/accounts/${janId}/unblock`, { reason: 'Resolved 9' }))
        .statusCode,
    ).toBe(200);

    const changed = await call('POST', `/api/v1/platform/accounts/${janId}/email`, {
      email: 'jan.new@example.com',
      reason: 'Customer request 9',
    });
    expect(changed.statusCode).toBe(202);
    expect(s.store.outbox.at(-1)?.email.to).toBe('jan.new@example.com');
    const confirm = await s.app.inject({
      method: 'POST',
      url: '/api/v1/account/email-change/confirm',
      payload: { token: lastToken(s) },
    });
    expect(confirm.statusCode).toBe(200);
    expect(confirmEmailChangeResponseSchema.parse(confirm.json()).email).toBe(
      'jan.new@example.com',
    );
    expect(s.store.outbox.at(-1)?.email.to).toBe('jan@example.com');

    // Signing out everywhere ends nothing more: the block already ended every session.
    expect(
      (
        await call('POST', `/api/v1/platform/accounts/${janId}/sign-out-everywhere`, {
          reason: 'Lost laptop 9',
        })
      ).json(),
    ).toEqual({ sessions: 0 });
  });
});

describe('V1.1 slice 11c: Shows/Events, access and account deletion HTTP API', () => {
  it('searches, inspects, transfers, revokes, deletes/restores Shows and deletes an account', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const s = server;
    const { showId, session: jan } = await claimedShow(s);
    const piet = await login(s, 'piet@example.com');
    const admin = await staffLogin(s, ADMIN);
    const call = (method: 'GET' | 'POST', url: string, payload?: object, cookie = admin) =>
      s.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

    const found = platformScopesResponseSchema.parse(
      (await call('GET', '/api/v1/platform/scopes?query=jan@&kind=show&state=claimed')).json(),
    );
    expect(found.scopes.map((x) => x.id)).toEqual([showId]);
    expect((await call('GET', '/api/v1/platform/scopes?state=nope')).statusCode).toBe(400);
    const base = `/api/v1/platform/scopes/show/${showId}`;
    const detail = platformScopeDetailSchema.parse((await call('GET', base)).json());
    expect(detail.scope.owners).toEqual(['jan@example.com']);
    expect(detail.counts.queues).toBe(1);

    const accounts = supportAccountsResponseSchema.parse(
      (await call('GET', '/api/v1/platform/accounts?query=jan@')).json(),
    );
    const janId = must(accounts.accounts[0]).id;
    expect(
      (
        await call('POST', `${base}/transfer`, {
          fromAccountId: janId,
          toEmail: 'piet@example.com',
          previousOwner: 'master',
          reason: 'Customer moved 9',
        })
      ).statusCode,
    ).toBe(200);
    const after = platformScopeDetailSchema.parse((await call('GET', base)).json());
    expect(after.scope.owners).toEqual(['piet@example.com']);

    const revoked = await call('POST', `${base}/revoke-all`, {
      type: 'role_link',
      reason: 'Leaked links 9',
    });
    expect(revoked.json()).toEqual({ revoked: 0 });
    const access = platformAccessResponseSchema.parse(
      (await call('GET', `/api/v1/platform/access?type=member&query=${showId}`)).json(),
    );
    expect(access.rows.map((r) => r.role).sort()).toEqual(['master', 'owner']);

    // Soft delete: the Show is unreachable for its members; restore brings it back.
    expect((await call('POST', `${base}/delete`, { reason: 'Abuse 9 9' })).statusCode).toBe(200);
    const operator = () =>
      s.app.inject({
        method: 'GET',
        url: `/api/v1/shows/${showId}/state`,
        headers: { cookie: jan },
      });
    expect((await operator()).statusCode).toBeGreaterThanOrEqual(400);
    expect((await call('POST', `${base}/restore`, { reason: 'Mistake 9' })).statusCode).toBe(200);

    // Delete piet (sole owner now): needs a decision; transfer back to jan.
    const pietId = must(
      supportAccountsResponseSchema.parse(
        (await call('GET', '/api/v1/platform/accounts?query=piet@')).json(),
      ).accounts[0],
    ).id;
    const del = `/api/v1/platform/accounts/${pietId}/delete`;
    expect((await call('POST', del, { reason: 'GDPR request 9', plan: [] })).statusCode).toBe(400);
    expect(
      (
        await call('POST', del, {
          reason: 'GDPR request 9',
          plan: [{ kind: 'show', id: showId, action: 'transfer', toEmail: 'jan@example.com' }],
        })
      ).statusCode,
    ).toBe(200);
    expect(await me(s, piet)).toBe(401);
    const gone = supportAccountDetailSchema.parse(
      (await call('GET', `/api/v1/platform/accounts/${pietId}`)).json(),
    );
    expect(gone.account.deletedAt).not.toBeNull();
    const restored = await call('POST', `/api/v1/platform/accounts/${pietId}/restore`, {
      reason: 'Mistake 9 9',
    });
    expect(restored.statusCode).toBe(200);
  });
});

describe('V1.1 slice 11d: abuse signals and audit search HTTP API', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('counts per hashed client, shows signals to staff only, searches and exports the audit', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const s = server;
    const client = { 'cf-connecting-ip': '203.0.113.9' };
    for (let i = 0; i < 2; i++) {
      await s.app.inject({
        method: 'POST',
        url: '/api/v1/shows',
        headers: client,
        payload: { durationMs: 300_000 },
      });
    }
    await s.app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify',
      headers: client,
      payload: { token: 'kml_not-a-real-token' },
    });
    // The sign-in link endpoint allows five per minute per client: the sixth is refused.
    for (let i = 0; i < 6; i++) {
      await s.app.inject({
        method: 'POST',
        url: '/api/v1/auth/magic-link',
        headers: client,
        payload: { email: `probe${String(i)}@example.com` },
      });
    }
    await settle();

    expect((await s.app.inject({ method: 'GET', url: '/api/v1/platform/abuse' })).statusCode).toBe(
      401,
    );
    const admin = await staffLogin(s, ADMIN);
    const call = (url: string) => s.app.inject({ method: 'GET', url, headers: { cookie: admin } });
    const res = await call('/api/v1/platform/abuse');
    expect(res.body).not.toContain('203.0.113.9');
    const abuse = platformAbuseResponseSchema.parse(res.json());
    const row = abuse.clients.find((c) => c.counts.anonymous_show === 2);
    expect(row).toMatchObject({
      counts: { anonymous_show: 2, sign_in_failed: 1, magic_link: 5, rate_limited: 1 },
      flags: [],
    });
    expect(abuse.emails.map((e) => e.email)).toContain('probe0@example.com');

    // Audit search: a staff view of the Show and the Show's own trail, found by its id.
    const { showId } = await createShow(s);
    await call(`/api/v1/platform/scopes/show/${showId}`);
    const found = platformAuditSearchResponseSchema.parse(
      (await call(`/api/v1/platform/audit/search?query=${showId}`)).json(),
    );
    expect(found.rows[0]).toMatchObject({
      source: 'platform',
      action: 'support.scope.view',
      actor: { family: 'staff', label: ADMIN },
    });
    expect((await call('/api/v1/platform/audit/search?actor=nope')).statusCode).toBe(400);

    const csv = await call(`/api/v1/platform/audit/export?source=platform&query=${showId}`);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toMatch(/attachment; filename="klockr-audit-/);
    expect(csv.body.split('\r\n')[0]).toMatch(/^at,source,actor_family/);
    const exports = platformAuditSearchResponseSchema.parse(
      (await call('/api/v1/platform/audit/search?action=support.audit.export')).json(),
    );
    expect(exports.total).toBe(1);
  });
});

describe('V1.1 slice 11e: System and Settings HTTP API', () => {
  it('pauses anonymous creation (signed-in still creates) and shows a banner publicly', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const s = server;
    const admin = await staffLogin(s, ADMIN);
    const put = (url: string, payload: object) =>
      s.app.inject({ method: 'PUT', url, headers: { cookie: admin }, payload });
    const notice = async () =>
      publicNoticeSchema.parse(
        (await s.app.inject({ method: 'GET', url: '/api/v1/notice' })).json(),
      );

    expect(
      (await s.app.inject({ method: 'GET', url: '/api/v1/platform/settings' })).statusCode,
    ).toBe(401);
    expect(
      (await put('/api/v1/platform/settings/anonymous-creation', { paused: true })).statusCode,
    ).toBe(400);
    const paused = await put('/api/v1/platform/settings/anonymous-creation', {
      paused: true,
      reason: 'Spam wave',
    });
    expect(platformSettingsSchema.parse(paused.json()).anonymousCreationPaused).toBe(true);
    expect((await notice()).anonymousCreationPaused).toBe(true);

    const anonymous = await s.app.inject({
      method: 'POST',
      url: '/api/v1/shows',
      payload: { durationMs: 300_000 },
    });
    expect(anonymous.statusCode).toBe(503);
    expect(anonymous.json()).toMatchObject({ error: { code: 'creation_paused' } });
    const anonymousEvent = await s.app.inject({
      method: 'POST',
      url: '/api/v1/events',
      payload: { name: 'Congres', timeZone: 'Europe/Amsterdam' },
    });
    expect(anonymousEvent.statusCode).toBe(503);
    const session = await login(s, 'jan@example.com');
    const signedIn = await s.app.inject({
      method: 'POST',
      url: '/api/v1/shows',
      headers: { cookie: session },
      payload: { durationMs: 300_000 },
    });
    expect(signedIn.statusCode).toBe(201);
    await put('/api/v1/platform/settings/anonymous-creation', {
      paused: false,
      reason: 'Spam over',
    });
    expect((await createShow(s)).showId).toBeTruthy();

    const banner = await put('/api/v1/platform/settings/maintenance', {
      text: 'Maintenance <b>tonight</b>',
      endsAt: Date.now() + 3_600_000,
      reason: 'Planned work',
    });
    expect(banner.statusCode).toBe(200);
    expect((await notice()).banner?.text).toBe('Maintenance <b>tonight</b>');
    await put('/api/v1/platform/settings/maintenance', {
      text: '',
      endsAt: null,
      reason: 'Done now',
    });
    expect((await notice()).banner).toBeNull();
  });

  it('reports backups and the outbox, and retries failing mail', async () => {
    server = await startTestServer({ platformAdmins: [ADMIN] });
    const s = server;
    const admin = await staffLogin(s, ADMIN);
    const ops = systemOpsSchema.parse(
      (
        await s.app.inject({
          method: 'GET',
          url: '/api/v1/platform/system/ops',
          headers: { cookie: admin },
        })
      ).json(),
    );
    expect(ops.backups.backup.health).toBe('unknown');
    const retry = await s.app.inject({
      method: 'POST',
      url: '/api/v1/platform/outbox/retry',
      headers: { cookie: admin },
      payload: { reason: 'SMTP fixed' },
    });
    expect(retry.json()).toEqual({ retried: 0 });
  });
});
