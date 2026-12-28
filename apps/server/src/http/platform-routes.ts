import {
  authenticatePlatform,
  changeStaffRole,
  confirmEnrolment,
  endImpersonation,
  endPlatformSession,
  getLifecycleQueue,
  getPlatformMe,
  getSystemHealth,
  getSupportOverview,
  getSupportShow,
  inviteStaff,
  listPlatformAudit,
  exportAudit,
  getAbuseSignals,
  getPlatformSettings,
  getSystemOps,
  retryEmails,
  setAnonymousCreationPaused,
  setSelfServiceDemosPaused,
  updateMaintenanceBanner,
  searchAudit,
  listStaff,
  regenerateRecoveryCodes,
  removeStaff,
  resetStaffSecondFactor,
  restoreScopeAsSupport,
  setStaffSuspended,
  signInPlatform,
  startEnrolment,
  stepUpPlatform,
  type OpenedPlatformSession,
  type StaffContext,
  revokeGrantAsSupport,
  blockAccount,
  confirmEmailChange,
  getAccountDetail,
  listAccounts,
  requestEmailChange,
  signOutEverywhere,
  unblockAccount,
  searchSupportShows,
  startImpersonation,
  deleteAccount,
  getScopeDetail,
  listAccess,
  listScopes,
  restoreAccount,
  restoreScope,
  revokeAllAccess,
  revokeDeviceAsSupport,
  softDeleteScope,
  transferOwnership,
  type AppError,
} from '@klockr/application';
import {
  deleteAccountRequestSchema,
  platformAccessQuerySchema,
  platformAuditSearchQuerySchema,
  retryEmailsRequestSchema,
  setAnonymousCreationRequestSchema,
  setSelfServiceDemosRequestSchema,
  updateMaintenanceRequestSchema,
  platformScopesQuerySchema,
  revokeAllRequestSchema,
  transferOwnershipRequestSchema,
  changeEmailRequestSchema,
  confirmEmailChangeRequestSchema,
  staffReasonRequestSchema,
  supportAccountsQuerySchema,
  changeStaffRoleRequestSchema,
  idSchema,
  inviteStaffRequestSchema,
  platformCodeRequestSchema,
  restoreScopeRequestSchema,
  startImpersonationRequestSchema,
  supportRevokeGrantRequestSchema,
  type StartImpersonationResponse,
} from '@klockr/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  clearPlatformCookie,
  clearSupportCookies,
  impersonationFromCookies,
  ownSessionFromCookies,
  PLATFORM_COOKIE,
  SUPPORT_COOKIE,
  SUPPORT_MARKER_COOKIE,
} from './auth';
import { registerDemoRoutes } from './demo-routes';
import { errorBody, httpStatusOf, unauthenticated } from './errors';
import { badRequest, type ApiOptions } from './routes';

const fail = (reply: FastifyReply, error: AppError) =>
  reply.code(httpStatusOf(error)).send(errorBody(error));

const queryParams = z.object({ query: z.string().max(200).default('') });

/** Wrong second-factor codes per Account before a pause (on top of the per-client limit). */
const CODE_FAILURES_MAX = 5;
const CODE_FAILURES_WINDOW_MS = 5 * 60_000;

/**
 * Platform API (docs/ADMIN_PORTAL.md, V1.1 ADR-0014). Everything except `me`, enrolment and
 * sign-in needs a platform session: the browser's OWN Account session (never an impersonation)
 * plus the platform cookie opened with a second factor. Each use case checks the staff member's
 * capability; dangerous ones also a fresh second-factor confirmation (`step_up_required`).
 */
export function registerPlatformRoutes(app: FastifyInstance, options: ApiOptions): void {
  const { services } = options;
  const failures = new Map<string, number[]>();

  /** Per-Account brute-force pause for wrong codes. */
  function codeAttemptsLeft(accountId: string): boolean {
    const now = services.clock.now();
    const recent = (failures.get(accountId) ?? []).filter((t) => now - t < CODE_FAILURES_WINDOW_MS);
    failures.set(accountId, recent);
    return recent.length < CODE_FAILURES_MAX;
  }

  function recordCodeResult(accountId: string, error: AppError | null): void {
    if (error?.code === 'validation_failed') {
      failures.set(accountId, [...(failures.get(accountId) ?? []), services.clock.now()]);
    } else if (!error) {
      failures.delete(accountId);
    }
  }

  const tooManyCodes = {
    code: 'rate_limited' as const,
    message: 'Too many wrong codes. Wait a few minutes and try again.',
  };

  function setPlatformCookie(reply: FastifyReply, opened: OpenedPlatformSession): void {
    reply.setCookie(PLATFORM_COOKIE, opened.token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: options.secureCookies,
      path: '/',
      maxAge: Math.max(1, Math.floor((opened.session.expiresAt - services.clock.now()) / 1000)),
    });
  }

  /** The calling staff member in an open platform session, or a 401/403 already sent. */
  async function staffOf(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<StaffContext | null> {
    const own = await ownSessionFromCookies(request.cookies, services);
    if (!own) {
      await reply.code(401).send(unauthenticated);
      return null;
    }
    const ctx = await authenticatePlatform(own, request.cookies[PLATFORM_COOKIE], services);
    if (!ctx) {
      await reply.code(403).send(
        errorBody({
          code: 'forbidden',
          message: 'Platform sign-in required',
          details: { platformSignIn: true },
        }),
      );
      return null;
    }
    return ctx;
  }

  registerDemoRoutes(app, options, staffOf);

  const codeLimit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  /** Where this browser stands: sign in, not staff, set up 2FA, enter a code, or ready. */
  app.get('/api/v1/platform/me', async (request) => {
    const own = await ownSessionFromCookies(request.cookies, services);
    return getPlatformMe(own, request.cookies[PLATFORM_COOKIE], services, services.demosEnabled);
  });

  /** Start setting up the authenticator (invited staff, or the bootstrap Owner). */
  app.post('/api/v1/platform/enrol/start', codeLimit, async (request, reply) => {
    const own = await ownSessionFromCookies(request.cookies, services);
    const result = await startEnrolment(own, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  /** Confirm the authenticator with its first code: recovery codes and a platform session. */
  app.post('/api/v1/platform/enrol/confirm', codeLimit, async (request, reply) => {
    const body = platformCodeRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const own = await ownSessionFromCookies(request.cookies, services);
    if (!own) return reply.code(401).send(unauthenticated);
    if (!codeAttemptsLeft(own.account.id)) return fail(reply, tooManyCodes);
    const result = await confirmEnrolment(own, body.data.code, services);
    recordCodeResult(own.account.id, result.ok ? null : result.error);
    if (!result.ok) return fail(reply, result.error);
    setPlatformCookie(reply, result.value);
    return { recoveryCodes: result.value.recoveryCodes };
  });

  /** Open a platform session with an authenticator or recovery code. */
  app.post('/api/v1/platform/session', codeLimit, async (request, reply) => {
    const body = platformCodeRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const own = await ownSessionFromCookies(request.cookies, services);
    if (!own) return reply.code(401).send(unauthenticated);
    if (!codeAttemptsLeft(own.account.id)) return fail(reply, tooManyCodes);
    const result = await signInPlatform(own, body.data.code, services);
    recordCodeResult(own.account.id, result.ok ? null : result.error);
    if (!result.ok) return fail(reply, result.error);
    setPlatformCookie(reply, result.value);
    return reply.code(204).send();
  });

  /** Leave the platform (also ends an active impersonation of this browser). */
  app.post('/api/v1/platform/session/end', async (request, reply) => {
    const own = await ownSessionFromCookies(request.cookies, services);
    const ctx = await authenticatePlatform(own, request.cookies[PLATFORM_COOKIE], services);
    const acting = await impersonationFromCookies(request.cookies, services);
    if (own && acting) await endImpersonation(own.account, acting, services);
    if (ctx) await endPlatformSession(ctx, services);
    clearPlatformCookie(reply);
    clearSupportCookies(reply);
    return reply.code(204).send();
  });

  /** Re-confirm the second factor for dangerous actions (10 minutes). */
  app.post('/api/v1/platform/step-up', codeLimit, async (request, reply) => {
    const body = platformCodeRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const ctx = await staffOf(request, reply);
    if (!ctx) return reply;
    if (!codeAttemptsLeft(ctx.account.id)) return fail(reply, tooManyCodes);
    const result = await stepUpPlatform(ctx, body.data.code, services);
    recordCodeResult(ctx.account.id, result.ok ? null : result.error);
    return result.ok ? reply.code(204).send() : fail(reply, result.error);
  });

  /** Replace the own recovery codes (step-up); shown once. */
  app.post('/api/v1/platform/recovery-codes', async (request, reply) => {
    const ctx = await staffOf(request, reply);
    if (!ctx) return reply;
    const result = await regenerateRecoveryCodes(ctx, services);
    return result.ok ? { recoveryCodes: result.value } : fail(reply, result.error);
  });

  // --- Staff management (Owner) ------------------------------------------------------------

  app.get('/api/v1/platform/staff', async (request, reply) => {
    const ctx = await staffOf(request, reply);
    if (!ctx) return reply;
    const result = await listStaff(ctx, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.post('/api/v1/platform/staff', async (request, reply) => {
    const body = inviteStaffRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const ctx = await staffOf(request, reply);
    if (!ctx) return reply;
    const result = await inviteStaff(ctx, body.data, services);
    return result.ok ? reply.code(201).send({ ok: true }) : fail(reply, result.error);
  });

  const staffParams = z.object({ accountId: idSchema });

  app.post('/api/v1/platform/staff/:accountId/role', async (request, reply) => {
    const params = staffParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = changeStaffRoleRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const ctx = await staffOf(request, reply);
    if (!ctx) return reply;
    const result = await changeStaffRole(ctx, params.data.accountId, body.data.role, services);
    return result.ok ? { ok: true } : fail(reply, result.error);
  });

  for (const [action, run] of [
    ['suspend', (ctx: StaffContext, id: string) => setStaffSuspended(ctx, id, true, services)],
    ['reactivate', (ctx: StaffContext, id: string) => setStaffSuspended(ctx, id, false, services)],
    ['reset-2fa', (ctx: StaffContext, id: string) => resetStaffSecondFactor(ctx, id, services)],
    ['remove', (ctx: StaffContext, id: string) => removeStaff(ctx, id, services)],
  ] as const) {
    app.post(`/api/v1/platform/staff/:accountId/${action}`, async (request, reply) => {
      const params = staffParams.safeParse(request.params);
      if (!params.success) return badRequest(reply, params.error);
      const ctx = await staffOf(request, reply);
      if (!ctx) return reply;
      const result = await run(ctx, params.data.accountId);
      return result.ok ? { ok: true } : fail(reply, result.error);
    });
  }

  // --- Support (M6/M7, now behind the platform session) ------------------------------------

  app.get('/api/v1/platform/overview', async (request, reply) => {
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await getSupportOverview(admin, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  // --- Accounts (V1.1 slice 11b) ---------------------------------------------------------------

  app.get('/api/v1/platform/accounts', async (request, reply) => {
    const query = supportAccountsQuerySchema.safeParse(request.query);
    if (!query.success) return badRequest(reply, query.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await listAccounts(admin, query.data, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  const accountParams = z.object({ accountId: idSchema });

  app.get('/api/v1/platform/accounts/:accountId', async (request, reply) => {
    const params = accountParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await getAccountDetail(admin, params.data.accountId, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  for (const [action, run] of [
    ['sign-out-everywhere', signOutEverywhere],
    ['block', blockAccount],
    ['unblock', unblockAccount],
  ] as const) {
    app.post(`/api/v1/platform/accounts/:accountId/${action}`, async (request, reply) => {
      const params = accountParams.safeParse(request.params);
      if (!params.success) return badRequest(reply, params.error);
      const body = staffReasonRequestSchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      const admin = await staffOf(request, reply);
      if (!admin) return reply;
      const result = await run(
        admin,
        { accountId: params.data.accountId, reason: body.data.reason },
        services,
      );
      return result.ok ? (result.value ?? { ok: true }) : fail(reply, result.error);
    });
  }

  app.post('/api/v1/platform/accounts/:accountId/email', async (request, reply) => {
    const params = accountParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = changeEmailRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await requestEmailChange(
      admin,
      { accountId: params.data.accountId, ...body.data },
      services,
    );
    return result.ok ? reply.code(202).send({ ok: true }) : fail(reply, result.error);
  });

  /** Public: the link sent to the new address is the credential (single use, 24 h). */
  app.post(
    '/api/v1/account/email-change/confirm',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = confirmEmailChangeRequestSchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      const result = await confirmEmailChange(body.data.token, services);
      return result.ok ? result.value : fail(reply, result.error);
    },
  );

  app.post('/api/v1/platform/accounts/:accountId/delete', async (request, reply) => {
    const params = accountParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = deleteAccountRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await deleteAccount(
      admin,
      { accountId: params.data.accountId, ...body.data },
      services,
    );
    return result.ok ? { ok: true } : fail(reply, result.error);
  });

  app.post('/api/v1/platform/accounts/:accountId/restore', async (request, reply) => {
    const params = accountParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = staffReasonRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await restoreAccount(
      admin,
      { accountId: params.data.accountId, reason: body.data.reason },
      services,
    );
    return result.ok ? result.value : fail(reply, result.error);
  });

  // --- Shows/Events and access (V1.1 slice 11c) ------------------------------------------------

  app.get('/api/v1/platform/scopes', async (request, reply) => {
    const query = platformScopesQuerySchema.safeParse(request.query);
    if (!query.success) return badRequest(reply, query.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await listScopes(admin, query.data, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  const scopeParams = z.object({ kind: z.enum(['show', 'event']), id: idSchema });

  app.get('/api/v1/platform/scopes/:kind/:id', async (request, reply) => {
    const params = scopeParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await getScopeDetail(admin, params.data, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  for (const [action, run] of [
    ['delete', softDeleteScope],
    ['restore', restoreScope],
  ] as const) {
    app.post(`/api/v1/platform/scopes/:kind/:id/${action}`, async (request, reply) => {
      const params = scopeParams.safeParse(request.params);
      if (!params.success) return badRequest(reply, params.error);
      const body = staffReasonRequestSchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      const admin = await staffOf(request, reply);
      if (!admin) return reply;
      const result = await run(admin, { ...params.data, reason: body.data.reason }, services);
      return result.ok ? { ok: true } : fail(reply, result.error);
    });
  }

  app.post('/api/v1/platform/scopes/:kind/:id/transfer', async (request, reply) => {
    const params = scopeParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = transferOwnershipRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await transferOwnership(admin, { ...params.data, ...body.data }, services);
    return result.ok ? { ok: true } : fail(reply, result.error);
  });

  app.post('/api/v1/platform/scopes/:kind/:id/revoke-all', async (request, reply) => {
    const params = scopeParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = revokeAllRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await revokeAllAccess(admin, { ...params.data, ...body.data }, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.post('/api/v1/platform/devices/:deviceId/revoke', async (request, reply) => {
    const params = z.object({ deviceId: idSchema }).safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = staffReasonRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await revokeDeviceAsSupport(
      admin,
      { deviceId: params.data.deviceId, reason: body.data.reason },
      services,
    );
    return result.ok ? { ok: true } : fail(reply, result.error);
  });

  app.get('/api/v1/platform/access', async (request, reply) => {
    const query = platformAccessQuerySchema.safeParse(request.query);
    if (!query.success) return badRequest(reply, query.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await listAccess(admin, query.data, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.get('/api/v1/platform/shows', async (request, reply) => {
    const query = queryParams.safeParse(request.query);
    if (!query.success) return badRequest(reply, query.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await searchSupportShows(admin, query.data.query, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.get('/api/v1/platform/shows/:showId', async (request, reply) => {
    const params = z.object({ showId: idSchema }).safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await getSupportShow(admin, params.data.showId, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.post('/api/v1/platform/grants/:grantId/revoke', async (request, reply) => {
    const params = z.object({ grantId: idSchema }).safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = supportRevokeGrantRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await staffOf(request, reply);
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
    const admin = await staffOf(request, reply);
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
    const admin = await staffOf(request, reply);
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
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await restoreScopeAsSupport(
      admin,
      { kind: params.data.kind, id: params.data.id, reason: body.data.reason },
      services,
    );
    return result.ok ? { ok: true } : fail(reply, result.error);
  });

  // --- V1.1 slice 11e: System (backups, outbox) and Settings ---------------------------------

  app.get('/api/v1/platform/system/ops', async (request, reply) => {
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await getSystemOps(admin, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.post('/api/v1/platform/outbox/retry', async (request, reply) => {
    const body = retryEmailsRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await retryEmails(admin, body.data, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.get('/api/v1/platform/settings', async (request, reply) => {
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await getPlatformSettings(admin, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.put('/api/v1/platform/settings/maintenance', async (request, reply) => {
    const body = updateMaintenanceRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await updateMaintenanceBanner(admin, body.data, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.put('/api/v1/platform/settings/anonymous-creation', async (request, reply) => {
    const body = setAnonymousCreationRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await setAnonymousCreationPaused(admin, body.data, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.put('/api/v1/platform/settings/self-service-demos', async (request, reply) => {
    const body = setSelfServiceDemosRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await setSelfServiceDemosPaused(admin, body.data, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  // --- V1.1 slice 11d: abuse signals and audit search ---------------------------------------

  app.get('/api/v1/platform/abuse', async (request, reply) => {
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await getAbuseSignals(admin, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.get('/api/v1/platform/audit/search', async (request, reply) => {
    const query = platformAuditSearchQuerySchema.safeParse(request.query);
    if (!query.success) return badRequest(reply, query.error);
    const admin = await staffOf(request, reply);
    if (!admin) return reply;
    const result = await searchAudit(admin, query.data, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  /** CSV of the filtered audit (no secrets: audit details never hold any); the export is audited. */
  app.get(
    '/api/v1/platform/audit/export',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const query = platformAuditSearchQuerySchema.safeParse(request.query);
      if (!query.success) return badRequest(reply, query.error);
      const admin = await staffOf(request, reply);
      if (!admin) return reply;
      const result = await exportAudit(admin, query.data, services);
      if (!result.ok) return fail(reply, result.error);
      const day = new Date(services.clock.now()).toISOString().slice(0, 10);
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="klockr-audit-${day}.csv"`)
        .header('X-Klockr-Rows', String(result.value.rows))
        .header('X-Klockr-Total', String(result.value.total))
        .send(result.value.csv);
    },
  );

  app.get('/api/v1/platform/audit', async (request, reply) => {
    const admin = await staffOf(request, reply);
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
      const admin = await staffOf(request, reply);
      if (!admin) return reply;
      // One impersonation at a time: end the current one first.
      const current = await impersonationFromCookies(request.cookies, services);
      if (current) await endImpersonation(admin.account, current, services);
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

  /**
   * Exit back to the staff member's own context. Idempotent; works without a platform session
   * (the impersonation is bound to the own Account session).
   */
  app.post('/api/v1/platform/impersonation/end', async (request, reply) => {
    const own = await ownSessionFromCookies(request.cookies, services);
    if (!own) return reply.code(401).send(unauthenticated);
    const current = await impersonationFromCookies(request.cookies, services);
    const result = await endImpersonation(own.account, current, services);
    clearSupportCookies(reply);
    return result.ok ? { ok: true } : fail(reply, result.error);
  });
}
