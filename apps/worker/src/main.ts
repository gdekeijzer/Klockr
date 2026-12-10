import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { deliverPendingEmails, type MailTransport } from '@klockr/application';
import {
  createDatabase,
  PgAccountStore,
  PgLifecycleStore,
  PgAbuseAuditStore,
  PgWorkerHeartbeatStore,
  type DatabaseHandle,
} from '@klockr/db';
import { randomUUID } from 'node:crypto';
import { systemClock } from '@klockr/domain';
import pino from 'pino';
import { loadConfig } from './config';
import { createJobs, runJobsOnce } from './jobs';
import { logTransport, smtpTransport } from './mail';

const config = loadConfig();
const logger = pino({
  level: config.LOG_LEVEL,
  base: { service: 'worker', version: config.KLOCKR_VERSION },
  // Never log SMTP credentials.
  redact: ['SMTP_PASSWORD', '*.SMTP_PASSWORD'],
});
const controller = new AbortController();

function shutdown(signal: string): void {
  logger.info({ signal }, 'shutting down');
  controller.abort();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

async function sleep(ms: number): Promise<void> {
  try {
    await delay(ms, undefined, { signal: controller.signal });
  } catch {
    // Aborted during the wait.
  }
}

const startedAt = systemClock.now();

/** M7: after every cycle — heartbeat row (System panel) and file (container healthcheck). */
async function heartbeat(
  reports: Awaited<ReturnType<typeof runJobsOnce>>,
  store: PgWorkerHeartbeatStore | null,
): Promise<void> {
  const beatAt = systemClock.now();
  try {
    await writeFile(config.HEARTBEAT_FILE, String(beatAt));
    await store?.record({
      name: 'worker',
      version: config.KLOCKR_VERSION,
      startedAt,
      beatAt,
      lastCycle: reports,
      // V1.1 slice 11e: lets the System page warn when HTTPS environments do not send mail.
      mailTransport: config.MAIL_TRANSPORT,
    });
  } catch (error) {
    logger.error({ err: error }, 'heartbeat failed');
  }
}

async function jobLoop(
  jobs: ReturnType<typeof createJobs>,
  beats: PgWorkerHeartbeatStore | null,
): Promise<void> {
  while (!controller.signal.aborted) {
    const reports = await runJobsOnce(jobs, systemClock, logger, controller.signal);
    logger.debug({ reports }, 'job cycle complete');
    await heartbeat(reports, beats);
    await sleep(config.WORKER_INTERVAL_MS);
  }
}

/** Fast loop for the e-mail outbox: a login link should arrive within seconds. */
async function mailLoop(database: DatabaseHandle, transport: MailTransport): Promise<void> {
  const outbox = new PgAccountStore(database.db);
  while (!controller.signal.aborted) {
    try {
      const report = await deliverPendingEmails({ outbox, transport, clock: systemClock });
      if (report.failed > 0) logger.warn(report, 'e-mail delivery');
      else if (report.sent > 0) logger.info(report, 'e-mail delivery');
    } catch (error) {
      logger.error({ err: error }, 'e-mail delivery failed');
    }
    await sleep(config.MAIL_POLL_INTERVAL_MS);
  }
}

const database = config.DATABASE_URL ? createDatabase(config.DATABASE_URL) : null;
const jobs = createJobs(
  database
    ? {
        lifecycle: new PgLifecycleStore(database.db),
        signals: new PgAbuseAuditStore(database.db),
        clock: systemClock,
        ids: { uuid: randomUUID },
      }
    : null,
  logger,
);
const transport =
  config.MAIL_TRANSPORT === 'smtp'
    ? smtpTransport(config)
    : config.MAIL_TRANSPORT === 'log'
      ? logTransport((obj, msg) => {
          logger.info(obj, msg);
        })
      : null;

logger.info(
  {
    jobs: jobs.map((j) => j.name),
    intervalMs: config.WORKER_INTERVAL_MS,
    mail: config.MAIL_TRANSPORT,
    ...(config.MAIL_TRANSPORT === 'smtp'
      ? { smtpHost: config.SMTP_HOST, smtpPort: config.SMTP_PORT }
      : {}),
  },
  'worker started',
);
if (config.MAIL_TRANSPORT === 'log') {
  logger.warn('MAIL_TRANSPORT=log prints login links to the log: local development only');
}

await Promise.all([
  jobLoop(jobs, database ? new PgWorkerHeartbeatStore(database.db) : null),
  database && transport ? mailLoop(database, transport) : Promise.resolve(),
]);
await database?.close();
logger.info('worker stopped');
