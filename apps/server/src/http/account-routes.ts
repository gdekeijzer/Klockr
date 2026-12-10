import {
  claimEvent,
  claimShow,
  getAccountOverview,
  endImpersonation,
  getPlatformMe,
  logout,
  requestMagicLink,
  verifyMagicLink,
  type AppError,
} from '@klockr/application';
import {
  idSchema,
  magicLinkRequestSchema,
  magicLinkVerifySchema,
  type ClaimResponse,
  type MagicLinkVerifyResponse,
  type MeResponse,
} from '@klockr/contracts';
import { ACCOUNT_SESSION_TTL_MS, EventId, ShowId } from '@klockr/domain';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  anonymousManagementFromCookies,
  clearPlatformCookie,
  clearSupportCookies,
  eventOwnerFromCookies,
  impersonationFromCookies,
  ownSessionFromCookies,
  SESSION_COOKIE,
  sessionFromCookies,
} from './auth';
import { errorBody, httpStatusOf, unauthenticated } from './errors';
import { badRequest, type ApiOptions } from './routes';
import { clientAddress } from '../infra/client-address';

const fail = (reply: FastifyReply, error: AppError) =>
  reply.code(httpStatusOf(error)).send(errorBody(error));

/**
 * M6 HTTP API (ADR-0012): magic link login, session, account overview and claiming.
 * Thin handlers: authenticate, validate with shared contracts, call application use cases.
 */
export function registerAccountRoutes(app: FastifyInstance, options: ApiOptions): void {
  const { services } = options;

  const setSession = (reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: options.secureCookies,
      path: '/',
      maxAge: Math.floor(ACCOUNT_SESSION_TTL_MS / 1000),
    });

  /** Always 202 with the same body: never reveals whether the address has an Account. */
  app.post(
    '/api/v1/auth/magic-link',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = magicLinkRequestSchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      void services.abuseRecorder.record('magic_link', clientAddress(request.headers, request.ip));
      const result = await requestMagicLink(body.data, services);
      if (!result.ok) return fail(reply, result.error);
      return reply.code(202).send({ ok: true });
    },
  );

  app.post(
    '/api/v1/auth/verify',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = magicLinkVerifySchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      const result = await verifyMagicLink(body.data.token, services);
      if (!result.ok) {
        void services.abuseRecorder.record(
          'sign_in_failed',
          clientAddress(request.headers, request.ip),
        );
        return fail(reply, result.error);
      }
      setSession(reply, result.value.sessionToken);
      const { account } = result.value;
      const response: MagicLinkVerifyResponse = {
        account: { id: account.id, email: account.email, displayName: account.displayName },
        returnTo: result.value.returnTo,
      };
      return response;
    },
  );

  app.post('/api/v1/auth/logout', async (request, reply) => {
    // While impersonating, "sign out" only ends the impersonation (back to the admin's own
    // context); the admin's own session stays.
    const acting = await impersonationFromCookies(request.cookies, services);
    const own = await ownSessionFromCookies(request.cookies, services);
    if (acting && own) {
      await endImpersonation(own.account, acting, services);
      clearSupportCookies(reply);
      return reply.code(204).send();
    }
    const token = request.cookies[SESSION_COOKIE];
    if (token) await logout(token, services);
    // The platform session is bound to the Account session: it ends with it.
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    clearPlatformCookie(reply);
    clearSupportCookies(reply);
    return reply.code(204).send();
  });

  app.get('/api/v1/me', async (request, reply) => {
    const session = await sessionFromCookies(request.cookies, services);
    if (!session) return reply.code(401).send(unauthenticated);
    const own = await ownSessionFromCookies(request.cookies, services);
    const overview = await getAccountOverview(session.account.id, services);
    if (!overview.ok) return fail(reply, overview.error);
    const { account, scopes } = overview.value;
    const response: MeResponse = {
      account: { id: account.id, email: account.email, displayName: account.displayName },
      scopes: scopes.flatMap((s) =>
        s.grant.role
          ? [
              {
                grantId: s.grant.id,
                role: s.grant.role,
                kind: s.kind,
                id: s.id,
                title: s.title,
                event: s.event,
                createdAt: s.grant.createdAt,
              },
            ]
          : [],
      ),
      support: {
        platformAdmin: own
          ? (await getPlatformMe(own, undefined, services)).next !== 'none'
          : false,
        impersonation: session.impersonator
          ? {
              adminEmail: session.impersonator.email,
              startedAt: session.session.createdAt,
              expiresAt: session.session.expiresAt,
            }
          : null,
      },
    };
    return response;
  });

  /**
   * Claim needs BOTH a logged-in Account (401 otherwise) and the anonymous owner credential of
   * the Show / Event held by this browser (403 otherwise).
   */
  app.post('/api/v1/shows/:showId/claim', async (request, reply) => {
    const params = z.object({ showId: idSchema }).safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const session = await sessionFromCookies(request.cookies, services);
    if (!session) return reply.code(401).send(unauthenticated);
    const anonymous = await anonymousManagementFromCookies(
      request.cookies,
      params.data.showId,
      services,
    );
    if (!anonymous) {
      return fail(reply, {
        code: 'forbidden',
        message: 'Only the browser that created this Show can claim it',
      });
    }
    const result = await claimShow(
      ShowId(params.data.showId),
      { actor: anonymous.actor },
      session.account.id,
      services,
    );
    if (!result.ok) return fail(reply, result.error);
    const response: ClaimResponse = { ...result.value, showIds: [...result.value.showIds] };
    return response;
  });

  app.post('/api/v1/events/:eventId/claim', async (request, reply) => {
    const params = z.object({ eventId: idSchema }).safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const session = await sessionFromCookies(request.cookies, services);
    if (!session) return reply.code(401).send(unauthenticated);
    const anonymous = await eventOwnerFromCookies(request.cookies, params.data.eventId, services);
    if (!anonymous) {
      return fail(reply, {
        code: 'forbidden',
        message: 'Only the browser that created this Event can claim it',
      });
    }
    const result = await claimEvent(
      EventId(params.data.eventId),
      { actor: anonymous.actor },
      session.account.id,
      services,
    );
    if (!result.ok) return fail(reply, result.error);
    const response: ClaimResponse = { ...result.value, showIds: [...result.value.showIds] };
    return response;
  });
}
