import {
  createDemo,
  extendDemo,
  getDemoState,
  listDemos,
  openDemo,
  renewDemoLink,
  restartDemo,
  withdrawDemo,
  type AppError,
  type StaffContext,
} from '@klockr/application';
import {
  createDemoRequestSchema,
  idSchema,
  openDemoRequestSchema,
  renewDemoLinkRequestSchema,
  type OpenDemoResponse,
} from '@klockr/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { demoMarkerCookieName, roleLinkCookieName } from './auth';
import { errorBody, httpStatusOf } from './errors';
import { badRequest, type ApiOptions } from './routes';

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

  const limit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  app.post('/api/v1/demos/open', limit, async (request, reply) => {
    const body = openDemoRequestSchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const result = await openDemo(body.data.token, services);
    if (!result.ok) return fail(reply, result.error);
    const { eventId, expiresAt } = result.value;
    const cookie = {
      sameSite: 'strict' as const,
      secure: options.secureCookies,
      path: '/',
      maxAge: Math.max(1, Math.floor((expiresAt - services.clock.now()) / 1000)),
    };
    reply.setCookie(roleLinkCookieName(eventId), body.data.token, { ...cookie, httpOnly: true });
    // No secret: only tells the web client to show the demo bar on management views.
    reply.setCookie(demoMarkerCookieName(eventId), '1', { ...cookie, httpOnly: false });
    const response: OpenDemoResponse = { eventId };
    return response;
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
}
