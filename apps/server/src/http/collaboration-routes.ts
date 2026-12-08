import {
  acceptMemberInvitation,
  changeMemberRole,
  createApiCredential,
  listApiCredentials,
  revokeApiCredential,
  createRoleLink,
  describeAccess,
  inviteMember,
  listMembers,
  listRoleLinks,
  redeemRoleLink,
  regenerateRoleLink,
  removeMember,
  revokeInvitation,
  revokeRoleLink,
  type AppError,
  type OwnerScope,
} from '@klockr/application';
import {
  acceptInvitationRequestSchema,
  changeMemberRoleRequestSchema,
  createApiCredentialRequestSchema,
  createRoleLinkRequestSchema,
  idSchema,
  inviteMemberRequestSchema,
  redeemRoleLinkRequestSchema,
  type AcceptInvitationResponse,
  type AccessSnapshot,
  type RedeemRoleLinkResponse,
} from '@klockr/contracts';
import { ACCOUNT_SESSION_TTL_MS, EventId, ShowId } from '@klockr/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  eventOwnerFromRequest,
  managementFromRequest,
  roleLinkCookieName,
  SESSION_COOKIE,
  type ManagementPrincipal,
} from './auth';
import { errorBody, httpStatusOf, unauthenticated } from './errors';
import { badRequest, type ApiOptions } from './routes';

const fail = (reply: FastifyReply, error: AppError) =>
  reply.code(httpStatusOf(error)).send(errorBody(error));

/**
 * M6 HTTP API for collaboration (ADR-0012): effective access, members and invitations, and
 * temporary role links. Thin handlers: authenticate, validate with shared contracts, call the
 * application use cases (which check capabilities).
 */
export function registerCollaborationRoutes(app: FastifyInstance, options: ApiOptions): void {
  const { services } = options;

  async function principalOf(
    request: FastifyRequest,
    kind: 'show' | 'event',
    id: string,
  ): Promise<{ scope: OwnerScope; principal: ManagementPrincipal } | null> {
    const principal =
      kind === 'show'
        ? await managementFromRequest(request, id, services)
        : await eventOwnerFromRequest(request, id, services);
    if (!principal) return null;
    return {
      scope:
        kind === 'show'
          ? { showId: ShowId(id), eventId: null }
          : { showId: null, eventId: EventId(id) },
      principal,
    };
  }

  for (const kind of ['show', 'event'] as const) {
    const base = kind === 'show' ? '/api/v1/shows/:id' : '/api/v1/events/:id';
    const params = z.object({ id: idSchema });

    /** Effective access of the requesting browser (UI gating; every command re-checks). */
    app.get(`${base}/access`, async (request, reply) => {
      const parsed = params.safeParse(request.params);
      if (!parsed.success) return badRequest(reply, parsed.error);
      const p = await principalOf(request, kind, parsed.data.id);
      if (!p) return reply.code(401).send(unauthenticated);
      const access = await describeAccess(
        p.principal.actor,
        { kind, id: parsed.data.id },
        services,
      );
      if (!access)
        return reply.code(403).send(errorBody({ code: 'forbidden', message: 'No access' }));
      const body: AccessSnapshot = { ...access, permissions: [...access.permissions] };
      return body;
    });

    app.get(`${base}/members`, async (request, reply) => {
      const parsed = params.safeParse(request.params);
      if (!parsed.success) return badRequest(reply, parsed.error);
      const p = await principalOf(request, kind, parsed.data.id);
      if (!p) return reply.code(401).send(unauthenticated);
      const result = await listMembers(p.scope, p.principal, services);
      return result.ok ? result.value : fail(reply, result.error);
    });

    app.post(
      `${base}/invitations`,
      { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
      async (request, reply) => {
        const parsed = params.safeParse(request.params);
        if (!parsed.success) return badRequest(reply, parsed.error);
        const p = await principalOf(request, kind, parsed.data.id);
        if (!p) return reply.code(401).send(unauthenticated);
        const body = inviteMemberRequestSchema.safeParse(request.body);
        if (!body.success) return badRequest(reply, body.error);
        const result = await inviteMember(p.scope, body.data, p.principal, services);
        return result.ok ? reply.code(201).send(result.value) : fail(reply, result.error);
      },
    );

    app.post(`${base}/invitations/:invitationId/revoke`, async (request, reply) => {
      const parsed = params.extend({ invitationId: idSchema }).safeParse(request.params);
      if (!parsed.success) return badRequest(reply, parsed.error);
      const p = await principalOf(request, kind, parsed.data.id);
      if (!p) return reply.code(401).send(unauthenticated);
      const result = await revokeInvitation(
        p.scope,
        parsed.data.invitationId,
        p.principal,
        services,
      );
      return result.ok ? { ok: true } : fail(reply, result.error);
    });

    app.post(`${base}/members/:grantId/role`, async (request, reply) => {
      const parsed = params.extend({ grantId: idSchema }).safeParse(request.params);
      if (!parsed.success) return badRequest(reply, parsed.error);
      const p = await principalOf(request, kind, parsed.data.id);
      if (!p) return reply.code(401).send(unauthenticated);
      const body = changeMemberRoleRequestSchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      const result = await changeMemberRole(
        p.scope,
        parsed.data.grantId,
        body.data.role,
        p.principal,
        services,
      );
      return result.ok ? { ok: true } : fail(reply, result.error);
    });

    app.post(`${base}/members/:grantId/remove`, async (request, reply) => {
      const parsed = params.extend({ grantId: idSchema }).safeParse(request.params);
      if (!parsed.success) return badRequest(reply, parsed.error);
      const p = await principalOf(request, kind, parsed.data.id);
      if (!p) return reply.code(401).send(unauthenticated);
      const result = await removeMember(p.scope, parsed.data.grantId, p.principal, services);
      return result.ok ? { ok: true } : fail(reply, result.error);
    });

    app.get(`${base}/role-links`, async (request, reply) => {
      const parsed = params.safeParse(request.params);
      if (!parsed.success) return badRequest(reply, parsed.error);
      const p = await principalOf(request, kind, parsed.data.id);
      if (!p) return reply.code(401).send(unauthenticated);
      const result = await listRoleLinks(p.scope, p.principal, services);
      return result.ok ? result.value : fail(reply, result.error);
    });

    app.post(`${base}/role-links`, async (request, reply) => {
      const parsed = params.safeParse(request.params);
      if (!parsed.success) return badRequest(reply, parsed.error);
      const p = await principalOf(request, kind, parsed.data.id);
      if (!p) return reply.code(401).send(unauthenticated);
      const body = createRoleLinkRequestSchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      const result = await createRoleLink(p.scope, body.data, p.principal, services);
      return result.ok ? reply.code(201).send(result.value) : fail(reply, result.error);
    });

    app.post(`${base}/role-links/:linkId/regenerate`, async (request, reply) => {
      const parsed = params.extend({ linkId: idSchema }).safeParse(request.params);
      if (!parsed.success) return badRequest(reply, parsed.error);
      const p = await principalOf(request, kind, parsed.data.id);
      if (!p) return reply.code(401).send(unauthenticated);
      const result = await regenerateRoleLink(p.scope, parsed.data.linkId, p.principal, services);
      return result.ok ? reply.code(201).send(result.value) : fail(reply, result.error);
    });

    app.post(`${base}/role-links/:linkId/revoke`, async (request, reply) => {
      const parsed = params.extend({ linkId: idSchema }).safeParse(request.params);
      if (!parsed.success) return badRequest(reply, parsed.error);
      const p = await principalOf(request, kind, parsed.data.id);
      if (!p) return reply.code(401).send(unauthenticated);
      const result = await revokeRoleLink(p.scope, parsed.data.linkId, p.principal, services);
      return result.ok ? { ok: true } : fail(reply, result.error);
    });

    // API credentials: managed in the browser by an Owner with an Account; the secret is shown
    // once. Never manageable with an API credential itself (cookie principals only).
    app.get(`${base}/api-credentials`, async (request, reply) => {
      const parsed = params.safeParse(request.params);
      if (!parsed.success) return badRequest(reply, parsed.error);
      const p = await principalOf(request, kind, parsed.data.id);
      if (!p) return reply.code(401).send(unauthenticated);
      const result = await listApiCredentials(p.scope, p.principal, services);
      return result.ok ? result.value : fail(reply, result.error);
    });

    app.post(
      `${base}/api-credentials`,
      { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
      async (request, reply) => {
        const parsed = params.safeParse(request.params);
        if (!parsed.success) return badRequest(reply, parsed.error);
        const p = await principalOf(request, kind, parsed.data.id);
        if (!p) return reply.code(401).send(unauthenticated);
        const body = createApiCredentialRequestSchema.safeParse(request.body);
        if (!body.success) return badRequest(reply, body.error);
        const result = await createApiCredential(p.scope, body.data, p.principal, services);
        return result.ok ? reply.code(201).send(result.value) : fail(reply, result.error);
      },
    );

    app.post(`${base}/api-credentials/:credentialId/revoke`, async (request, reply) => {
      const parsed = params.extend({ credentialId: idSchema }).safeParse(request.params);
      if (!parsed.success) return badRequest(reply, parsed.error);
      const p = await principalOf(request, kind, parsed.data.id);
      if (!p) return reply.code(401).send(unauthenticated);
      const result = await revokeApiCredential(
        p.scope,
        parsed.data.credentialId,
        p.principal,
        services,
      );
      return result.ok ? { ok: true } : fail(reply, result.error);
    });
  }

  /**
   * Redeem a role link: the secret moves from the URL fragment into a scoped HttpOnly cookie
   * that expires with the link.
   */
  app.post(
    '/api/v1/role-links/redeem',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = redeemRoleLinkRequestSchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      const result = await redeemRoleLink(body.data.token, services);
      if (!result.ok) return fail(reply, result.error);
      const { grant, scope } = result.value;
      const expiresAt = grant.expiresAt ?? services.clock.now();
      reply.setCookie(roleLinkCookieName(scope.id), body.data.token, {
        httpOnly: true,
        sameSite: 'strict',
        secure: options.secureCookies,
        path: '/',
        maxAge: Math.max(1, Math.floor((expiresAt - services.clock.now()) / 1000)),
      });
      const response: RedeemRoleLinkResponse = {
        scope,
        role: grant.role ?? 'viewer',
        label: grant.label,
        expiresAt,
      };
      return response;
    },
  );

  /** Accept a member invitation: signs the invited address in (session cookie) and joins. */
  app.post(
    '/api/v1/invitations/accept',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = acceptInvitationRequestSchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      const result = await acceptMemberInvitation(body.data.token, services);
      if (!result.ok) return fail(reply, result.error);
      reply.setCookie(SESSION_COOKIE, result.value.sessionToken, {
        httpOnly: true,
        sameSite: 'strict',
        secure: options.secureCookies,
        path: '/',
        maxAge: Math.floor(ACCOUNT_SESSION_TTL_MS / 1000),
      });
      const { account, scope, joined } = result.value;
      const response: AcceptInvitationResponse = {
        account: { id: account.id, email: account.email, displayName: account.displayName },
        scope,
        joined,
      };
      return response;
    },
  );
}
