import {
  createQuickTimer,
  getPublicNotice,
  guardShowCreation,
  createScopedBoardShare,
  executeShowCommand,
  previewBoard,
  getAuditTrail,
  getShowStateWithContext,
  readSharedBoard,
  runShowTimerCommand,
  showContextOf,
  timerCommandFromDto,
  toShowStateSnapshot,
  toTimerSnapshot,
} from '@klockr/application';
import {
  createQuickTimerRequestSchema,
  idSchema,
  showCommandSchema,
  timerCommandSchema,
  boardShareCreateRequestSchema,
  type AuditListResponse,
  type BoardShareResponse,
  type CreateQuickTimerResponse,
  type ShowCommandDto,
  type ShowCommandResponse,
  type TimerCommandDto,
} from '@klockr/contracts';
import { ANONYMOUS_SHOW_TTL_MS, ShowId } from '@klockr/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  boardFromRequest,
  hasBearer,
  managementFromRequest,
  ownerCookieName,
  sessionFromCookies,
  showPrincipalFromRequest,
} from './auth';
import { registerAccountRoutes } from './account-routes';
import type { ServerServices } from '../services';
import { registerCollaborationRoutes } from './collaboration-routes';
import { registerM5Routes } from './m5-routes';
import { registerPlatformRoutes } from './platform-routes';
import { errorBody, httpStatusOf, unauthenticated } from './errors';
import type { ServerMetrics } from '../infra/metrics';
import { noteCommand } from './command-log';
import { clientAddress } from '../infra/client-address';

export interface ApiOptions {
  readonly services: ServerServices;
  /** Set the Secure attribute on credential cookies (true behind HTTPS). */
  readonly secureCookies: boolean;
  /** M7: server-side facts for the platform System panel. */
  readonly system?: {
    readonly version: string;
    readonly metrics: ServerMetrics;
    readonly checkDatabase?: () => Promise<boolean>;
  };
}

const showParams = z.object({ showId: idSchema });

export function badRequest(reply: FastifyReply, issues: z.ZodError) {
  return reply.code(400).send({
    error: {
      code: 'validation_failed',
      message: 'Invalid request',
      details: { issues: z.treeifyError(issues) },
    },
  });
}

/**
 * Versioned HTTP API. Handlers only authenticate, validate with shared contracts and call
 * application use cases; no business rules live here.
 */
export function registerApiRoutes(app: FastifyInstance, options: ApiOptions): void {
  const { services } = options;

  /** V1.1 slice 11e: public — the maintenance banner and whether anonymous creation is paused. */
  app.get('/api/v1/notice', async () => getPublicNotice(services));

  app.post(
    '/api/v1/shows',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = createQuickTimerRequestSchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      // V1.1 slice 11e: "pause anonymous creation" — signed-in requesters may still create.
      const signedIn = (await sessionFromCookies(request.cookies, services)) !== null;
      const allowed = await guardShowCreation(signedIn, services);
      if (!allowed.ok) {
        return reply.code(httpStatusOf(allowed.error)).send(errorBody(allowed.error));
      }
      const created = await createQuickTimer(body.data, services);
      if (!created.ok)
        return reply.code(httpStatusOf(created.error)).send(errorBody(created.error));
      void services.abuseRecorder.record(
        'anonymous_show',
        clientAddress(request.headers, request.ip),
      );

      setOwnerCookie(
        reply,
        ownerCookieName(created.value.showId),
        created.value.ownerToken,
        options,
      );
      const response: CreateQuickTimerResponse = {
        showId: created.value.showId,
        boardShareToken: created.value.boardShareToken,
      };
      return reply.code(201).send(response);
    },
  );

  // Browser (cookie) and public API (`Bearer kla_…`) clients share these endpoints; API
  // requests are rate limited per client, browser requests are not.
  const apiRateLimit = {
    config: {
      rateLimit: {
        max: 300,
        timeWindow: '1 minute',
        allowList: (request: FastifyRequest) => !hasBearer(request),
      },
    },
  };

  app.get('/api/v1/shows/:showId/state', apiRateLimit, async (request, reply) => {
    const params = showParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const owner = await showPrincipalFromRequest(request, params.data.showId, services);
    if (!owner) return reply.code(401).send(unauthenticated);
    const state = await getShowStateWithContext(
      ShowId(params.data.showId),
      { actor: owner.actor },
      services,
    );
    if (!state.ok) return reply.code(httpStatusOf(state.error)).send(errorBody(state.error));
    return state.value;
  });

  app.post('/api/v1/shows/:showId/commands', apiRateLimit, async (request, reply) => {
    const params = showParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const owner = await showPrincipalFromRequest(request, params.data.showId, services);
    if (!owner) return reply.code(401).send(unauthenticated);
    const command = showCommandSchema.safeParse(request.body);
    if (!command.success) return badRequest(reply, command.error);
    // Integrations retry over unreliable networks: an API command without an idempotency key
    // could apply twice (ADR-0012), so it is refused at the boundary.
    if (owner.actor.kind === 'api_token' && command.data.idempotencyKey === undefined) {
      return reply.code(400).send(
        errorBody({
          code: 'validation_failed',
          message: 'API commands require an idempotencyKey',
        }),
      );
    }
    const showId = ShowId(params.data.showId);
    const context = { actor: owner.actor };
    noteCommand(request, {
      command: command.data.type,
      showId,
      actorKind: owner.actor.kind,
      ...(owner.actor.kind === 'user' && owner.actor.impersonatedBy !== undefined
        ? { impersonated: true }
        : {}),
    });

    // Timer commands (timer.*) and Queue commands (item.*, group.*, queue.*, show.*) share one
    // endpoint and envelope; each goes to its own application use case.
    const timer = timerCommandSchema.safeParse(command.data);
    if (timer.success) {
      const result = await runShowTimerCommand(
        showId,
        timerCommandFromDto(timer.data),
        context,
        services,
      );
      if (!result.ok) return reply.code(httpStatusOf(result.error)).send(errorBody(result.error));
      return {
        timer: toTimerSnapshot(result.value.queueItemId, result.value.state, services.clock.now()),
      };
    }
    // Every other command (Queues, items, groups, relations, suggestions, locks, Boards,
    // Messages) goes through the single Show mutation path.
    const result = await executeShowCommand(
      showId,
      command.data as Exclude<ShowCommandDto, TimerCommandDto>,
      context,
      services,
    );
    if (!result.ok) return reply.code(httpStatusOf(result.error)).send(errorBody(result.error));
    const meta = await services.shows.getShow(showId);
    if (!meta)
      return reply.code(404).send(errorBody({ code: 'not_found', message: 'Show not found' }));
    const response: ShowCommandResponse = {
      state: toShowStateSnapshot(
        meta,
        result.value.show,
        services.clock.now(),
        await showContextOf(meta, services),
      ),
      createdId: result.value.createdId,
    };
    return response;
  });

  app.get('/api/v1/shows/:showId/audit', async (request, reply) => {
    const params = showParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const query = z
      .object({ limit: z.coerce.number().int().min(1).max(500).default(100) })
      .safeParse(request.query);
    if (!query.success) return badRequest(reply, query.error);
    const owner = await managementFromRequest(request, params.data.showId, services);
    if (!owner) return reply.code(401).send(unauthenticated);
    const trail = await getAuditTrail(
      ShowId(params.data.showId),
      { actor: owner.actor },
      services,
      query.data.limit,
    );
    if (!trail.ok) return reply.code(httpStatusOf(trail.error)).send(errorBody(trail.error));
    const response: AuditListResponse = {
      events: trail.value.map((e) => ({
        id: e.id,
        at: e.at,
        actor: e.actor,
        action: e.action,
        resource: e.resource,
        details: { ...e.details },
      })),
    };
    return response;
  });

  app.post('/api/v1/shows/:showId/board-shares', async (request, reply) => {
    const params = showParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const owner = await managementFromRequest(request, params.data.showId, services);
    if (!owner) return reply.code(401).send(unauthenticated);
    const body = boardShareCreateRequestSchema.safeParse(request.body ?? {});
    if (!body.success) return badRequest(reply, body.error);
    const share = await createScopedBoardShare(
      { showId: ShowId(params.data.showId), eventId: null },
      body.data,
      { actor: owner.actor },
      services,
    );
    if (!share.ok) return reply.code(httpStatusOf(share.error)).send(errorBody(share.error));
    const response: BoardShareResponse = share.value;
    return reply.code(201).send(response);
  });

  /** Board preview for management (the same scoped projection a Board token receives). */
  app.get('/api/v1/shows/:showId/boards/:boardId/preview', async (request, reply) => {
    const params = showParams.extend({ boardId: idSchema }).safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const owner = await managementFromRequest(request, params.data.showId, services);
    if (!owner) return reply.code(401).send(unauthenticated);
    const preview = await previewBoard(
      ShowId(params.data.showId),
      params.data.boardId,
      { actor: owner.actor },
      services,
    );
    if (!preview.ok) return reply.code(httpStatusOf(preview.error)).send(errorBody(preview.error));
    return preview.value;
  });

  app.get(
    '/api/v1/board/state',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const board = await boardFromRequest(request, services);
      if (!board?.grant.boardId) return reply.code(401).send(unauthenticated);
      const state = await readSharedBoard(board.grant.boardId, { actor: board.actor }, services);
      if (!state.ok) return reply.code(httpStatusOf(state.error)).send(errorBody(state.error));
      return state.value;
    },
  );

  registerM5Routes(app, options);
  registerAccountRoutes(app, options);
  registerCollaborationRoutes(app, options);
  registerPlatformRoutes(app, options);
}

/** HttpOnly owner credential cookie (Show or Event). */
export function setOwnerCookie(
  reply: FastifyReply,
  name: string,
  token: string,
  options: Pick<ApiOptions, 'secureCookies'>,
): void {
  reply.setCookie(name, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: options.secureCookies,
    path: '/',
    // Outlives the nominal 7-day expiry by a day so management access does not vanish first.
    maxAge: Math.floor(ANONYMOUS_SHOW_TTL_MS / 1000) + 24 * 60 * 60,
  });
}
