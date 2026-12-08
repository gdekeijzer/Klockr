import {
  apiCredentialsResponseSchema,
  createApiCredentialResponseSchema,
  createRoleLinkResponseSchema,
} from '@klockr/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { cookieFrom, startTestServer } from '../testing/harness';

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

async function issue(s: Server, showId: string, session: string, scopes: string[]) {
  const res = await s.app.inject({
    method: 'POST',
    url: `/api/v1/shows/${showId}/api-credentials`,
    headers: { cookie: session },
    payload: { label: 'Companion', scopes },
  });
  expect(res.statusCode).toBe(201);
  return createApiCredentialResponseSchema.parse(res.json());
}

async function firstItem(s: Server, showId: string, auth: Record<string, string>) {
  const state = await s.app.inject({
    method: 'GET',
    url: `/api/v1/shows/${showId}/state`,
    headers: auth,
  });
  expect(state.statusCode).toBe(200);
  return must(state.json<{ queues: { items: { id: string }[] }[] }>().queues[0]?.items[0]).id;
}

function command(type: string, payload: object, idempotencyKey?: string) {
  return {
    commandId: crypto.randomUUID(),
    type,
    payload,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
}

describe('M6 public control API (Bearer kla_)', () => {
  it('a scoped credential reads state and controls timers, with a required idempotency key', async () => {
    server = await startTestServer();
    const { showId, session } = await claimedShow(server);
    const { apiToken, apiCredential } = await issue(server, showId, session, [
      'show.read',
      'timer.control',
    ]);
    expect(apiToken).toMatch(/^kla_/);
    const auth = { authorization: `Bearer ${apiToken}` };
    const itemId = await firstItem(server, showId, auth);
    const post = (payload: object) =>
      must(server).app.inject({
        method: 'POST',
        url: `/api/v1/shows/${showId}/commands`,
        headers: auth,
        payload,
      });

    const noKey = await post(command('timer.start', { queueItemId: itemId }));
    expect(noKey.statusCode).toBe(400);
    const start = command('timer.start', { queueItemId: itemId }, 'companion-btn-1');
    expect((await post(start)).statusCode).toBe(200);
    // A retry with the same key does not apply twice.
    const retry = await post(start);
    expect(retry.statusCode).toBe(200);
    expect(
      (await post(command('item.delete', { queueItemId: itemId }, 'k-delete-1'))).statusCode,
    ).toBe(403);
    const message = {
      text: 'Wrap up',
      audiences: ['stage'],
      priority: 'normal',
    };
    expect((await post(command('message.send', message, 'k-message-1'))).statusCode).toBe(403);
    const messenger = await issue(server, showId, session, ['message.send']);
    const sent = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${showId}/commands`,
      headers: { authorization: `Bearer ${messenger.apiToken}` },
      payload: command('message.send', message, 'k-message-2'),
    });
    expect(sent.statusCode).toBe(200);

    const audit = server.store.audit.filter((a) => a.action === 'api_credential.create');
    expect(audit).toHaveLength(2);
    const listed = apiCredentialsResponseSchema.parse(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/v1/shows/${showId}/api-credentials`,
          headers: { cookie: session },
        })
      ).json(),
    );
    expect(listed.apiCredentials.map((c) => c.id)).toContain(apiCredential.id);
    expect(listed.apiCredentials).toHaveLength(2);
    // The credential itself never manages credentials.
    const manage = await server.app.inject({
      method: 'GET',
      url: `/api/v1/shows/${showId}/api-credentials`,
      headers: auth,
    });
    expect(manage.statusCode).toBe(401);
  });

  it('other secrets are never API credentials, and a bearer header disables the cookie fallback', async () => {
    server = await startTestServer();
    const show = await createShow(server);
    const link = createRoleLinkResponseSchema.parse(
      (
        await server.app.inject({
          method: 'POST',
          url: `/api/v1/shows/${show.showId}/role-links`,
          headers: { cookie: show.cookie },
          payload: { role: 'operator' },
        })
      ).json(),
    );
    for (const secret of [show.boardShareToken, link.roleLinkToken, 'kla_not-a-real-token']) {
      const res = await server.app.inject({
        method: 'GET',
        url: `/api/v1/shows/${show.showId}/state`,
        headers: { authorization: `Bearer ${secret}`, cookie: show.cookie },
      });
      expect(res.statusCode).toBe(401);
    }
    // An anonymous owner cannot issue API credentials (claim first).
    const anon = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${show.showId}/api-credentials`,
      headers: { cookie: show.cookie },
      payload: { label: 'x', scopes: ['show.read'] },
    });
    expect(anon.statusCode).toBe(403);
  });

  it('revocation is immediate and a credential never reaches another Show', async () => {
    server = await startTestServer();
    const { showId, session } = await claimedShow(server);
    const other = await createShow(server);
    const { apiToken, apiCredential } = await issue(server, showId, session, ['show.read']);
    const auth = { authorization: `Bearer ${apiToken}` };
    const elsewhere = await server.app.inject({
      method: 'GET',
      url: `/api/v1/shows/${other.showId}/state`,
      headers: auth,
    });
    expect(elsewhere.statusCode).toBe(403);
    const revoked = await server.app.inject({
      method: 'POST',
      url: `/api/v1/shows/${showId}/api-credentials/${apiCredential.id}/revoke`,
      headers: { cookie: session },
    });
    expect(revoked.statusCode).toBe(200);
    const after = await server.app.inject({
      method: 'GET',
      url: `/api/v1/shows/${showId}/state`,
      headers: auth,
    });
    expect(after.statusCode).toBe(401);
  });
});
