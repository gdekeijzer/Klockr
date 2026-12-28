import {
  createDemo,
  extendDemo,
  getDemoState,
  listDemos,
  openDemo,
  ownEventOfDemo,
  renewDemoLink,
  restartDemo,
  resumeSelfServiceDemo,
  startSelfServiceDemo,
  withdrawDemo,
  type AppError,
  type StaffContext,
} from '@klockr/application';
import {
  createDemoRequestSchema,
  idSchema,
  openDemoRequestSchema,
  ownEventRequestSchema,
  renewDemoLinkRequestSchema,
  startDemoRequestSchema,
  type OpenDemoResponse,
} from '@klockr/contracts';
import { SELF_SERVICE_DEMOS_PER_CLIENT } from '@klockr/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { clientAddress } from '../infra/client-address';
import { FixedWindowLimiter } from '../infra/rate-limiter';
import {
  DEMO_MARKER_PREFIX,
  demoMarkerCookieName,
  eventCookieName,
  roleLinkCookieName,
  sessionFromCookies,
} from './auth';
import { errorBody, httpStatusOf } from './errors';
import { badRequest, setOwnerCookie, type ApiOptions } from './routes';

const fail = (reply: FastifyReply, error: AppError) =>
  reply.code(httpStatusOf(error)).send(errorBody(error));

const demoParams = z.object({ demoId: idSchema });
const eventParams = z.object({ eventId: idSchema });

/**
 * Demo Events (ADR-0015). Registered only where `KLOCKR_DEMOS` is on: elsewhere none of these
 * routes exist. The link secret moves into the ordinary role link cookie of the demo Event, so
 * Operator, Master and the Event Dashboard need nothing special.
 */
export function registerDemoRoutes(
  app: FastifyInstance,
  options: ApiOptions,
  staffOf: (request: FastifyRequest, reply: FastifyReply) => Promise<StaffContext | null>,
): void {
  const { services } = options;
  if (!services.demosEnabled) return;

  app.get('/api/v1/platform/demos', async (request, reply) => {
    const staff = await staffOf(request, reply);
    if (!staff) return reply;
    const result = await listDemos(staff, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.post('/api/v1/platform/demos', async (request, reply) => {
    const body = createDemoRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const staff = await staffOf(request, reply);
    if (!staff) return reply;
    const result = await createDemo(staff, body.data, services);
    return result.ok ? reply.code(201).send(result.value) : fail(reply, result.error);
  });

  app.post('/api/v1/platform/demos/:demoId/extend', async (request, reply) => {
    const params = demoParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const staff = await staffOf(request, reply);
    if (!staff) return reply;
    const result = await extendDemo(staff, params.data.demoId, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.post('/api/v1/platform/demos/:demoId/link', async (request, reply) => {
    const params = demoParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = renewDemoLinkRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const staff = await staffOf(request, reply);
    if (!staff) return reply;
    const result = await renewDemoLink(staff, params.data.demoId, body.data, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.post('/api/v1/platform/demos/:demoId/withdraw', async (request, reply) => {
    const params = demoParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const staff = await staffOf(request, reply);
    if (!staff) return reply;
    const result = await withdrawDemo(staff, params.data.demoId, services);
    return result.ok ? reply.code(204).send() : fail(reply, result.error);
  });

  /** The link secret goes into the cookies of this browser. */
  const welcome = (
    reply: FastifyReply,
    token: string,
    { eventId, expiresAt }: { readonly eventId: string; readonly expiresAt: number },
  ): OpenDemoResponse => {
    const cookie = {
      sameSite: 'strict' as const,
      secure: options.secureCookies,
      path: '/',
      maxAge: Math.max(1, Math.floor((expiresAt - services.clock.now()) / 1000)),
    };
    reply.setCookie(roleLinkCookieName(eventId), token, { ...cookie, httpOnly: true });
    // No secret: only tells the web client to show the demo bar on management views.
    reply.setCookie(demoMarkerCookieName(eventId), '1', { ...cookie, httpOnly: false });
    return { eventId };
  };

  const limit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  app.post('/api/v1/demos/open', limit, async (request, reply) => {
    const body = openDemoRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const result = await openDemo(body.data.token, services);
    if (!result.ok) return fail(reply, result.error);
    return welcome(reply, body.data.token, result.value);
  });

  // One client starts a few demos a day at most; the total is limited in the use case.
  const starts = new FixedWindowLimiter(SELF_SERVICE_DEMOS_PER_CLIENT, 86_400_000, () =>
    services.clock.now(),
  );

  app.post('/api/v1/demos', limit, async (request, reply) => {
    const body = startDemoRequestSchema.safeParse(request.body ?? {});
    if (!body.success) return badRequest(reply, body.error);
    // The demo this browser already has, instead of a second one.
    const mine = Object.keys(request.cookies).flatMap((name) => {
      if (!name.startsWith(DEMO_MARKER_PREFIX)) return [];
      const token = request.cookies[roleLinkCookieName(name.slice(DEMO_MARKER_PREFIX.length))];
      return token ? [token] : [];
    });
    const resumed = await resumeSelfServiceDemo(mine, services);
    if (resumed) return { eventId: resumed.eventId } satisfies OpenDemoResponse;
    const client = clientAddress(request.headers, request.ip);
    const result = await startSelfServiceDemo(body.data.language, services, () =>
      starts.allow(client),
    );
    if (!result.ok) return fail(reply, result.error);
    void services.abuseRecorder.record('self_service_demo', client);
    return welcome(reply.code(201), result.value.token, result.value);
  });

  app.get('/api/v1/demos/:eventId', async (request, reply) => {
    const params = eventParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const { eventId } = params.data;
    const token = request.cookies[roleLinkCookieName(eventId)];
    const result = await getDemoState(eventId, token, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  app.post('/api/v1/demos/:eventId/restart', limit, async (request, reply) => {
    const params = eventParams.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const { eventId } = params.data;
    const token = request.cookies[roleLinkCookieName(eventId)];
    const result = await restartDemo(eventId, token, services);
    return result.ok ? result.value : fail(reply, result.error);
  });

  /** Step 4: a new Event of this browser's own, begun from the demo. */
  app.post(
    '/api/v1/demos/:eventId/own-event',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const params = eventParams.safeParse(request.params);
      if (!params.success) return badRequest(reply, params.error);
      const body = ownEventRequestSchema.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      const { eventId } = params.data;
      const signedIn = (await sessionFromCookies(request.cookies, services)) !== null;
      const result = await ownEventOfDemo(
        eventId,
        request.cookies[roleLinkCookieName(eventId)],
        body.data,
        signedIn,
        services,
      );
      if (!result.ok) return fail(reply, result.error);
      void services.abuseRecorder.record(
        'anonymous_event',
        clientAddress(request.headers, request.ip),
      );
      const own = result.value;
      setOwnerCookie(reply, eventCookieName(own.eventId), own.ownerToken, options);
      return reply.code(201).send({ eventId: own.eventId } satisfies OpenDemoResponse);
    },
  );
}
