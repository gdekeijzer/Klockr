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
});
