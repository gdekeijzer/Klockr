import type { HealthResponse } from '@klockr/contracts';
import { systemClock, type Clock } from '@klockr/domain';
import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import type { ServerServices } from './services';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { registerCommandLog } from './http/command-log';
import { clientAddress } from './infra/client-address';
import { registerApiRoutes } from './http/routes';
import type { ServerMetrics } from './infra/metrics';

export interface AppOptions {
  readonly version: string;
  readonly logLevel?: string;
  readonly clock?: Clock;
  /** Readiness probe for PostgreSQL; omitted when no database is configured. */
  readonly checkDatabase?: () => Promise<boolean>;
  /** M7: whether the realtime (Socket.IO) service is attached and accepting connections. */
  readonly checkRealtime?: () => boolean;
  /** Application services; when omitted only health endpoints are served. */
  readonly services?: ServerServices;
  readonly secureCookies?: boolean;
  /** M7: in-process counters (realtime, commands) for the platform System panel. */
  readonly metrics?: ServerMetrics;
}

/**
 * Builds the Fastify app. Routes stay thin: they validate input with @klockr/contracts and call
 * @klockr/application use cases.
 */
export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const clock = options.clock ?? systemClock;
  const app = Fastify({
    logger: {
      level: options.logLevel ?? 'info',
      // Never log credentials (owner cookies, board bearer tokens).
      redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    },
    // Behind the reverse proxy / Next rewrites; client IP for rate limiting comes from it.
    trustProxy: true,
    bodyLimit: 16 * 1024,
  });

  app.get('/health', (): HealthResponse => ({
    status: 'ok',
    service: 'server',
    version: options.version,
    time: new Date(clock.now()).toISOString(),
  }));

  app.get('/health/ready', async (_request, reply): Promise<HealthResponse> => {
    const database = options.checkDatabase
      ? (await options.checkDatabase())
        ? 'ok'
        : 'fail'
      : 'skipped';
    const realtime = options.checkRealtime ? (options.checkRealtime() ? 'ok' : 'fail') : 'skipped';
    const status = database === 'fail' || realtime === 'fail' ? 'degraded' : 'ok';
    if (status !== 'ok') reply.code(503);
    return {
      status,
      service: 'server',
      version: options.version,
      time: new Date(clock.now()).toISOString(),
      checks: { database, realtime },
    };
  });

  // M7 security review: never leak internals. Unexpected errors are logged with the request id
  // and answered generically; client errors (malformed JSON, wrong content type, body too large,
  // rate limit) keep their status in the API error envelope.
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      request.log.error({ err: error }, 'unhandled error');
      return reply.code(500).send({ error: { code: 'internal', message: 'Internal error' } });
    }
    const code =
      status === 429 ? 'rate_limited' : status === 401 ? 'unauthenticated' : 'validation_failed';
    return reply.code(status).send({ error: { code, message: error.message } });
  });

  // M7: API responses are never cached and never sniffed (security review).
  app.addHook('onSend', (_request, reply, payload, done) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    if (!reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
    done(null, payload);
  });

  const { services } = options;
  if (services) {
    await app.register(fastifyCookie);
    // Per real client behind the Cloudflare Tunnel (CF-Connecting-IP), see infra/client-address.
    await app.register(fastifyRateLimit, {
      global: false,
      keyGenerator: (request) => clientAddress(request.headers, request.ip),
      // V1.1 slice 11d: every refusal counts as an abuse signal for the (hashed) client.
      onExceeded: (request, key) => {
        void services.abuseRecorder.record('rate_limited', key);
      },
    });
    registerCommandLog(app, options.metrics);
    registerApiRoutes(app, {
      services,
      secureCookies: options.secureCookies ?? false,
      ...(options.metrics
        ? {
            system: {
              version: options.version,
              metrics: options.metrics,
              ...(options.checkDatabase ? { checkDatabase: options.checkDatabase } : {}),
            },
          }
        : {}),
    });
  }

  return app;
}
