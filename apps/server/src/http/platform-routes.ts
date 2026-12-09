import {
  endImpersonation,
  getLifecycleQueue,
  getSystemHealth,
  getSupportOverview,
  getSupportShow,
  listPlatformAudit,
  platformAdminOf,
  restoreScopeAsSupport,
  revokeGrantAsSupport,
  searchSupportAccounts,
  searchSupportShows,
  startImpersonation,
  type AppError,
} from '@klockr/application';
import {
  idSchema,
  restoreScopeRequestSchema,
  startImpersonationRequestSchema,
  supportRevokeGrantRequestSchema,
  type StartImpersonationResponse,
} from '@klockr/contracts';
import type { Account } from '@klockr/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  clearSupportCookies,
  impersonationFromCookies,
  ownSessionFromCookies,
  SUPPORT_COOKIE,
  SUPPORT_MARKER_COOKIE,
} from './auth';
import { errorBody, httpStatusOf, unauthenticated } from './errors';
import { badRequest, type ApiOptions } from './routes';

const fail = (reply: FastifyReply, error: AppError) =>
  reply.code(httpStatusOf(error)).send(errorBody(error));

const queryParams = z.object({ query: z.string().max(200).default('') });

/**
 * M6 platform support API (docs/ADMIN_PORTAL.md). Only the browser's OWN session of a configured
 * Platform Admin may call it (an impersonation session never can). Read-only inspection, support
 * revocation and explicit impersonation; every action except listing is audited.
 */
export function registerPlatformRoutes(app: FastifyInstance, options: ApiOptions): void {
  const { services } = options;

  /** The calling Platform Admin, or a 401/403 already sent. */
  async function adminOf(request: FastifyRequest, reply: FastifyReply): Promise<Account | null> {
    const own = await ownSessionFromCookies(request.cookies, services);
    if (!own) {
      await reply.code(401).send(unauthenticated);
      return null;
    }
    const admin = platformAdminOf(own, services);
    if (!admin) {
      await reply
        .code(403)
        .send(errorBody({ code: 'forbidden', message: 'Platform support only' }));
      return null;
    }
    return admin;
  }

  app.get('/api/v1/platform/overview', async (request, reply) => {
    const admin = await adminOf(request, reply);
    if (!admin) return reply;
    const result = await getSupportOverview(admin, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.get('/api/v1/platform/accounts', async (request, reply) => {
    const query = queryParams.safeParse(request.query);
    if (!query.success) return badRequest(reply, query.error);
    const admin = await adminOf(request, reply);
    if (!admin) return reply;
    const result = await searchSupportAccounts(admin, query.data.query, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.get('/api/v1/platform/shows', async (request, reply) => {
    const query = queryParams.safeParse(request.query);
    if (!query.success) return badRequest(reply, query.error);
    const admin = await adminOf(request, reply);
    if (!admin) return reply;
    const result = await searchSupportShows(admin, query.data.query, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.get('/api/v1/platform/shows/:showId', async (request, reply) => {
    const params = z.object({ showId: idSchema }).safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const admin = await adminOf(request, reply);
    if (!admin) return reply;
    const result = await getSupportShow(admin, params.data.showId, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.post('/api/v1/platform/grants/:grantId/revoke', async (request, reply) => {
    const params = z.object({ grantId: idSchema }).safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = supportRevokeGrantRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await adminOf(request, reply);
    if (!admin) return reply;
    const result = await revokeGrantAsSupport(
      admin,
      params.data.grantId,
      body.data.reason,
      services,
    );
    return result.ok ? { ok: true } : fail(reply, result.error);
  });

  /** M7 observability: server counters, database readiness and the worker heartbeat. */
  app.get('/api/v1/platform/system', async (request, reply) => {
    const admin = await adminOf(request, reply);
    if (!admin) return reply;
    const system = options.system;
    const database = system?.checkDatabase
      ? (await system.checkDatabase())
        ? ('ok' as const)
        : ('fail' as const)
      : ('skipped' as const);
    const counters = system?.metrics.snapshot();
    const result = await getSystemHealth(
      admin,
      {
        server: {
          version: system?.version ?? 'unknown',
          startedAt: system?.metrics.startedAt ?? services.clock.now(),
          database,
        },
        realtime: counters?.realtime ?? {
          connections: {},
          connectsTotal: 0,
          disconnectsTotal: 0,
          rejected: {},
        },
        commands: counters?.commands ?? { total: 0, byStatus: {}, p50Ms: null, p95Ms: null },
      },
      services,
    );
    return result.ok ? result.value : fail(reply, result.error);
  });

  /** M7: anonymous cleanup queue (near/past expiry, soft-deleted with purge date). */
  app.get('/api/v1/platform/lifecycle', async (request, reply) => {
    const admin = await adminOf(request, reply);
    if (!admin) return reply;
    const result = await getLifecycleQueue(admin, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  /** M7: undo a cleanup soft delete (reason required, audited). */
  app.post('/api/v1/platform/lifecycle/:kind/:id/restore', async (request, reply) => {
    const params = z
      .object({ kind: z.enum(['show', 'event']), id: idSchema })
      .safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = restoreScopeRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await adminOf(request, reply);
    if (!admin) return reply;
    const result = await restoreScopeAsSupport(
      admin,
      { kind: params.data.kind, id: params.data.id, reason: body.data.reason },
      services,
    );
    return result.ok ? { ok: true } : fail(reply, result.error);
  });

  app.get('/api/v1/platform/audit', async (request, reply) => {
    const admin = await adminOf(request, reply);
    if (!admin) return reply;
    const result = await listPlatformAudit(admin, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  /** Start impersonating: a separate HttpOnly support cookie; the own session stays intact. */
  app.post(
    '/api/v1/platform/impersonation',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = startImpersonationRequestSchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      const admin = await adminOf(request, reply);
      if (!admin) return reply;
      // One impersonation at a time: end the current one first.
      const current = await impersonationFromCookies(request.cookies, services);
      if (current) await endImpersonation(admin, current, services);
      const result = await startImpersonation(admin, body.data, services);
      if (!result.ok) return fail(reply, result.error);
      const maxAge = Math.max(
        1,
        Math.floor((result.value.expiresAt - services.clock.now()) / 1000),
      );
      const cookie = {
        sameSite: 'strict' as const,
        secure: options.secureCookies,
        path: '/',
        maxAge,
      };
      reply.setCookie(SUPPORT_COOKIE, result.value.token, { ...cookie, httpOnly: true });
      reply.setCookie(SUPPORT_MARKER_COOKIE, '1', { ...cookie, httpOnly: false });
      const response: StartImpersonationResponse = {
        account: result.value.account,
        expiresAt: result.value.expiresAt,
      };
      return reply.code(201).send(response);
    },
  );

  /** Exit back to the Platform Admin context. Idempotent. */
  app.post('/api/v1/platform/impersonation/end', async (request, reply) => {
    const admin = await adminOf(request, reply);
    if (!admin) return reply;
    const current = await impersonationFromCookies(request.cookies, services);
    const result = await endImpersonation(admin, current, services);
    clearSupportCookies(reply);
    return result.ok ? { ok: true } : fail(reply, result.error);
  });
}
