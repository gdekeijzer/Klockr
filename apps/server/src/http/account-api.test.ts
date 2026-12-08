import { meResponseSchema, showStateSnapshotSchema } from '@klockr/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { connectError, cookieFrom, nextEvent, startTestServer } from '../testing/harness';

/** Narrow a value the test just established (instead of a non-null assertion). */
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

/** The token of the newest e-mail in the (in-memory) outbox. */
function lastToken(s: Server): string {
  const text = s.store.outbox.at(-1)?.email.text ?? '';
  return /#token=(\S+)/.exec(text)?.[1] ?? '';
}

async function login(s: Server, email = 'jan@example.com') {
  const asked = await s.app.inject({
    method: 'POST',
    url: '/api/v1/auth/magic-link',
    payload: { email },
  });
  expect(asked.statusCode).toBe(202);
  const verified = await s.app.inject({
    method: 'POST',
    url: '/api/v1/auth/verify',
    payload: { token: lastToken(s) },
  });
  expect(verified.statusCode).toBe(200);
  return {
    cookie: cookieFrom(verified.headers['set-cookie']),
    setCookie: verified.headers['set-cookie'],
  };
}

describe('M6 account HTTP API', () => {
  it('answers a magic link request identically for any address and never trusts the Host header', async () => {
    server = await startTestServer({ publicUrl: 'https://acc.klockr.live' });
    const a = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/magic-link',
      headers: { host: 'evil.example' },
      payload: { email: 'jan@example.com' },
    });
    const b = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/magic-link',
      payload: { email: 'nobody@example.com' },
    });
    expect([a.statusCode, b.statusCode]).toEqual([202, 202]);
    expect(a.body).toBe(b.body);
    expect(server.store.outbox[0]?.email.text).toContain(
      'https://acc.klockr.live/auth/verify#token=',
    );
    expect(server.store.outbox[0]?.email.text).not.toContain('evil.example');
  });

  it('refuses magic links (503) when no public origin is configured', async () => {
    server = await startTestServer({ publicUrl: null });
    const res = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/magic-link',
      payload: { email: 'jan@example.com' },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: { code: 'not_configured' } });
  });

  it('verify sets an HttpOnly, SameSite=Strict session; /me and logout work; reuse is 410', async () => {
    server = await startTestServer();
    expect((await server.app.inject({ method: 'GET', url: '/api/v1/me' })).statusCode).toBe(401);
    const asked = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/magic-link',
      payload: { email: 'Jan@Example.com', returnTo: '/show/x/master' },
    });
    expect(asked.statusCode).toBe(202);
    const token = lastToken(server);
    const verified = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify',
      payload: { token },
    });
    expect(verified.json()).toMatchObject({
      account: { email: 'jan@example.com' },
      returnTo: '/show/x/master',
    });
    const header = String(verified.headers['set-cookie']);
    expect(header).toMatch(/^klockr_session=kls_/);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Strict/i);
    const cookie = cookieFrom(verified.headers['set-cookie']);

    const me = await server.app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } });
    expect(meResponseSchema.parse(me.json())).toMatchObject({
      account: { email: 'jan@example.com' },
      scopes: [],
    });

    const again = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify',
      payload: { token },
    });
    expect(again.statusCode).toBe(410);
    expect(again.json()).toMatchObject({ error: { code: 'expired' } });

    const out = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie },
    });
    expect(out.statusCode).toBe(204);
    expect(
      (await server.app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } }))
        .statusCode,
    ).toBe(401);
  });

  it('claiming needs the session (401) and the anonymous owner cookie (403); then the Account manages the Show anywhere', async () => {
    server = await startTestServer();
    const show = await createShow(server);
    const { cookie: session } = await login(server);
    const claim = (cookie?: string) =>
      must(server).app.inject({
        method: 'POST',
        url: `/api/v1/shows/${show.showId}/claim`,
        ...(cookie ? { headers: { cookie } } : {}),
      });

    expect((await claim(show.cookie)).statusCode).toBe(401);
    expect((await claim(session)).statusCode).toBe(403);
    const claimed = await claim(`${show.cookie}; ${session}`);
    expect(claimed.statusCode).toBe(200);
    expect(claimed.json()).toEqual({ claimed: true, showIds: [show.showId] });
    expect((await claim(`${show.cookie}; ${session}`)).json()).toEqual({
      claimed: false,
      showIds: [],
    });

    // Another browser with only the session reads and controls the Show.
    const state = await server.app.inject({
      method: 'GET',
      url: `/api/v1/shows/${show.showId}/state`,
      headers: { cookie: session },
    });
    expect(state.statusCode).toBe(200);
    const snapshot = showStateSnapshotSchema.parse(state.json());
    expect(snapshot.show).toMatchObject({ ownership: 'account', expiresAt: null });
    const me = meResponseSchema.parse(
      (
        await server.app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie: session } })
      ).json(),
    );
    expect(me.scopes).toMatchObject([{ kind: 'show', id: show.showId, role: 'owner' }]);

    // Realtime: the session alone is enough for the operator channel.
    const operator = server.connect({ role: 'operator', showId: show.showId }, session);
    expect((await nextEvent(operator, 'show.snapshot')).show.id).toBe(show.showId);

    // Another Account cannot claim it, even with the anonymous cookie.
    const other = await login(server, 'piet@example.com');
    const stolen = await claim(`${show.cookie}; ${other.cookie}`);
    expect(stolen.statusCode).toBe(409);
  });

  it('a session without access to a Show is not a management credential', async () => {
    server = await startTestServer();
    const show = await createShow(server);
    const { cookie: session } = await login(server);
    const state = await server.app.inject({
      method: 'GET',
      url: `/api/v1/shows/${show.showId}/state`,
      headers: { cookie: session },
    });
    expect(state.statusCode).toBe(401);
    const operator = server.connect({ role: 'operator', showId: show.showId }, session);
    expect((await connectError(operator)).message).toBe('unauthorized');
  });

  it('claims an Event with its Shows', async () => {
    server = await startTestServer();
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/v1/events',
      payload: { name: 'Congress', timeZone: 'Europe/Amsterdam' },
    });
    const eventId = created.json<{ eventId: string }>().eventId;
    const eventCookie = cookieFrom(created.headers['set-cookie']);
    const inside = await server.app.inject({
      method: 'POST',
      url: `/api/v1/events/${eventId}/shows`,
      headers: { cookie: eventCookie },
      payload: { title: 'Main stage' },
    });
    expect(inside.statusCode).toBe(201);
    const { cookie: session } = await login(server);
    const claimed = await server.app.inject({
      method: 'POST',
      url: `/api/v1/events/${eventId}/claim`,
      headers: { cookie: `${eventCookie}; ${session}` },
    });
    expect(claimed.json()).toEqual({
      claimed: true,
      showIds: [inside.json<{ showId: string }>().showId],
    });
    const state = await server.app.inject({
      method: 'GET',
      url: `/api/v1/events/${eventId}/state`,
      headers: { cookie: session },
    });
    expect(state.statusCode).toBe(200);
    expect(state.json()).toMatchObject({ event: { ownership: 'account' } });
  });
});
