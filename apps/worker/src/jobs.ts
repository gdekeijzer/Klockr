import {
  DEFAULT_RETENTION,
  runAnonymousCleanup,
  runHousekeeping,
  runSignalRetention,
  type AbuseSignalRepository,
  type AuditSearchRepository,
  type LifecycleRepository,
} from '@klockr/application';
import type { Clock, EpochMs } from '@klockr/domain';

/**
 * Background job boundary (ADR-0010). Jobs are non-live work: expiry cleanup, lifecycle
 * warnings, email, housekeeping. They must be idempotent/retry-safe and must never own
 * authoritative live timer state. State changes go through @klockr/application commands.
 */
export interface JobContext {
  readonly now: EpochMs;
  readonly signal: AbortSignal;
}

export interface Job {
  readonly name: string;
  run(context: JobContext): Promise<void>;
}

export interface JobLogger {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface JobRunReport {
  readonly name: string;
  readonly ok: boolean;
  readonly durationMs: number;
}

/** Runs each job once, isolating failures so one broken job never blocks the others. */
export async function runJobsOnce(
  jobs: readonly Job[],
  clock: Clock,
  logger: JobLogger,
  signal: AbortSignal,
): Promise<JobRunReport[]> {
  const reports: JobRunReport[] = [];
  for (const job of jobs) {
    if (signal.aborted) break;
    const started = clock.now();
    try {
      await job.run({ now: started, signal });
      reports.push({ name: job.name, ok: true, durationMs: clock.now() - started });
    } catch (error) {
      logger.error({ job: job.name, err: error }, 'job failed');
      reports.push({ name: job.name, ok: false, durationMs: clock.now() - started });
    }
  }
  return reports;
}

/**
 * Registered jobs (M7). E-mail delivery has its own fast loop (main.ts). Without a database the
 * worker runs no jobs.
 * - `anonymous-cleanup`: soft-delete expired, inactive anonymous Shows/Events; purge soft
 *   deletes after the retention period (docs/IDENTITY_AUTH_LIFECYCLE.md).
 * - `housekeeping`: delete expired short-lived records (magic links, sessions, pairings,
 *   outbox, invitations, idempotency records).
 * - `signal-retention` (V1.1 slice 11d): abuse counters after 14 days, day salts after the day,
 *   platform audit after two years (decision D8).
 */
export function createJobs(
  deps: {
    readonly lifecycle: LifecycleRepository;
    readonly signals: AbuseSignalRepository & AuditSearchRepository;
    readonly clock: Clock;
    readonly ids: { uuid(): string };
  } | null,
  logger: JobLogger,
): readonly Job[] {
  if (!deps) return [];
  return [
    {
      name: 'anonymous-cleanup',
      async run({ signal }) {
        const report = await runAnonymousCleanup(deps, { signal });
        if (report.softDeleted + report.skipped + report.purged > 0) {
          logger.info({ job: 'anonymous-cleanup', ...report }, 'anonymous cleanup');
        }
      },
    },
    {
      name: 'housekeeping',
      async run() {
        const counts = await runHousekeeping(deps, DEFAULT_RETENTION);
        if (Object.values(counts).some((n) => n > 0)) {
          logger.info({ job: 'housekeeping', deleted: counts }, 'housekeeping');
        }
      },
    },
    {
      name: 'signal-retention',
      async run() {
        const deleted = await runSignalRetention({
          abuse: deps.signals,
          auditSearch: deps.signals,
          clock: deps.clock,
        });
        if (deleted.abuse + deleted.platformAudit > 0) {
          logger.info({ job: 'signal-retention', deleted }, 'signal retention');
        }
      },
    },
  ];
}
