import { describe, expect, it } from 'vitest';
import { cookieFrom, startTestServer } from '../testing/harness';

/** M7 security review: boundary behavior that must not regress. */
describe('HTTP hardening', () => {
  it('refuses non-JSON bodies on commands (no form-based CSRF) and answers in the error envelope', async () => {
    const server = await startTestServer();
    try {
      const created = await server.app.inject({
        method: 'POST',
        url: '/api/v1/shows',
        payload: { durationMs: 300_000 },
      });
      const { showId } = created.json<{ showId: string }>();
      const cookie = cookieFrom(created.headers['set-cookie']);
      expect(created.headers['set-cookie']?.toString()).toMatch(/HttpOnly/i);
      expect(created.headers['set-cookie']?.toString()).toMatch(/SameSite=Strict/i);

      const form = await server.app.inject({
        method: 'POST',
        url: `/api/v1/shows/${showId}/commands`,
        headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'type=timer.start',
      });
      expect(form.statusCode).toBe(415);
      expect(form.json()).toMatchObject({ error: { code: 'validation_failed' } });

      const broken = await server.app.inject({
        method: 'POST',
        url: `/api/v1/shows/${showId}/commands`,
        headers: { cookie, 'content-type': 'application/json' },
        payload: '{"type":',
      });
      expect(broken.statusCode).toBe(400);
      expect(broken.json()).toMatchObject({ error: { code: 'validation_failed' } });

      const huge = await server.app.inject({
        method: 'POST',
        url: `/api/v1/shows/${showId}/commands`,
        headers: { cookie, 'content-type': 'application/json' },
        payload: JSON.stringify({ type: 'x', pad: 'a'.repeat(20_000) }),
      });
      expect(huge.statusCode).toBe(413);
    } finally {
      await server.close();
    }
  });

  it('answers unexpected failures generically, without internals', async () => {
    const server = await startTestServer();
    try {
      server.store.getShow = () => Promise.reject(new Error('relation "shows" does not exist'));
      const created = await server.app.inject({
        method: 'POST',
        url: '/api/v1/shows',
        payload: { durationMs: 300_000 },
      });
      const { showId } = created.json<{ showId: string }>();
      const res = await server.app.inject({
        method: 'GET',
        url: `/api/v1/shows/${showId}/state`,
        headers: { cookie: cookieFrom(created.headers['set-cookie']) },
      });
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain('relation');
      expect(res.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
    } finally {
      await server.close();
    }
  });

  it('rate-limits per real client behind the tunnel (CF-Connecting-IP), not per proxy', async () => {
    const server = await startTestServer();
    try {
      const verify = (client: string, xff?: string) =>
        server.app.inject({
          method: 'POST',
          url: '/api/v1/auth/verify',
          headers: { 'cf-connecting-ip': client, ...(xff ? { 'x-forwarded-for': xff } : {}) },
          payload: { token: 'klm_nope' },
        });
      // Spoofed X-Forwarded-For values do not create fresh budgets for one client.
      for (let i = 0; i < 20; i++) await verify('203.0.113.1', `198.51.100.${String(i)}`);
      expect((await verify('203.0.113.1', '198.51.100.99')).statusCode).toBe(429);
      // Another client behind the same tunnel is unaffected.
      expect((await verify('203.0.113.2')).statusCode).not.toBe(429);
    } finally {
      await server.close();
    }
  });
});
