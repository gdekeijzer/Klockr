import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ServerMetrics } from '../infra/metrics';

/** What a command request is about (never its payload: it may contain user text). */
export interface CommandNote {
  readonly command: string;
  readonly showId?: string;
  readonly eventId?: string;
  /** Actor kind only (user, management_grant, role_link, api_token, …), never a credential. */
  readonly actorKind: string;
  readonly impersonated?: boolean;
}

const notes = new WeakMap<FastifyRequest, CommandNote>();

/** Mark a request as a state-changing command once it is authenticated and parsed. */
export function noteCommand(request: FastifyRequest, note: CommandNote): void {
  notes.set(request, note);
}

/**
 * M7 observability (docs/OBSERVABILITY.md): one structured `command` log line per command with
 * the request id (correlation), command name, scope ids, actor kind, HTTP result and duration;
 * the same outcome feeds the in-process command metrics.
 */
export function registerCommandLog(app: FastifyInstance, metrics?: ServerMetrics): void {
  app.addHook('onResponse', (request, reply, done) => {
    const note = notes.get(request);
    if (note) {
      const durationMs = Math.round(reply.elapsedTime * 10) / 10;
      request.log.info({ ...note, statusCode: reply.statusCode, durationMs }, 'command');
      metrics?.command(reply.statusCode, durationMs);
    }
    done();
  });
}
