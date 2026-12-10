import {
  ANONYMOUS_SHOW_TTL_MS,
  type Clock,
  type EpochMs,
  type PlatformAuditRecord,
} from '@klockr/domain';

/**
 * M7 anonymous lifecycle cleanup and housekeeping (docs/IDENTITY_AUTH_LIFECYCLE.md,
 * ADR-0010 worker boundary). Runs in the worker, never in the live timing path.
 *
 * - Standalone anonymous Shows and anonymous Events (with their Shows) are soft-deleted once
 *   they have been expired for the grace period AND inactive for the grace period. Shows placed
 *   in an Event are only ever handled with their Event, so an anonymous Show in a claimed Event
 *   is never deleted.
 * - Eligibility is re-checked atomically in the repository (compare-and-set): activity recorded
 *   between selection and deletion wins. Running it twice is harmless (idempotent).
 * - Soft-deleted scopes are unreachable and restorable by platform support; they are purged for
 *   good after the retention period. Every deletion, purge and restore is in the platform audit.
 */

export type LifecycleScopeKind = 'show' | 'event';

export interface LifecycleScopeRef {
  readonly kind: LifecycleScopeKind;
  readonly id: string;
  readonly title: string;
}

/** Retention of short-lived records (OPEN_QUESTIONS #28: operational defaults, documented). */
export interface RetentionPolicy {
  /** Expired magic link challenges and pairing sessions. */
  readonly shortLivedMs: number;
  /** Expired or revoked account/impersonation sessions. */
  readonly sessionsMs: number;
  /** Delivered or given-up e-mail (bodies are already erased). */
  readonly outboxMs: number;
  /** Accepted, withdrawn or expired member invitations. */
  readonly invitationsMs: number;
  /** Remembered idempotent command outcomes. */
  readonly idempotencyMs: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_RETENTION: RetentionPolicy = {
  shortLivedMs: DAY_MS,
  sessionsMs: 7 * DAY_MS,
  outboxMs: 30 * DAY_MS,
  invitationsMs: 30 * DAY_MS,
  idempotencyMs: 7 * DAY_MS,
};

export interface HousekeepingCounts {
  readonly magicLinks: number;
  readonly sessions: number;
  readonly pairings: number;
  readonly outbox: number;
  readonly invitations: number;
  readonly idempotency: number;
}

export interface LifecycleQueueRow {
  readonly kind: LifecycleScopeKind;
  readonly id: string;
  readonly title: string;
  /** V1.1 slice 11c: saved scopes appear only when soft-deleted by staff. */
  readonly ownership: 'anonymous' | 'account';
  readonly createdAt: EpochMs;
  readonly lastActiveAt: EpochMs;
  /** Nominal expiry (an Event's is derived from its creation); null for a saved scope. */
  readonly expiresAt: EpochMs | null;
  readonly deletedAt: EpochMs | null;
  /** Shows in an Event (1 for a Show). */
  readonly shows: number;
}

export interface LifecycleRepository {
  /** Anonymous scopes that look eligible now (re-checked by `softDelete`). */
  findCleanupCandidates(now: EpochMs, limit: number): Promise<readonly LifecycleScopeRef[]>;
  /**
   * Soft-delete the scope only if it is STILL eligible (one transaction, with the audit record).
   * Returns false when it is no longer eligible or already deleted.
   */
  softDelete(ref: LifecycleScopeRef, now: EpochMs, audit: PlatformAuditRecord): Promise<boolean>;
  /** Soft-deleted scopes whose retention has passed. */
  findPurgeable(now: EpochMs, limit: number): Promise<readonly LifecycleScopeRef[]>;
  /** Hard-delete a soft-deleted scope whose retention has passed (with the audit record). */
  purge(ref: LifecycleScopeRef, now: EpochMs, audit: PlatformAuditRecord): Promise<boolean>;
  /**
   * Undo a soft delete: reachable again, activity = now, a Show's expiry at least `minExpiry`.
   * Returns false when the scope is not (or no longer) soft-deleted.
   */
  restore(
    ref: Pick<LifecycleScopeRef, 'kind' | 'id'>,
    now: EpochMs,
    minExpiry: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<boolean>;
  /** Record activity (open connections, Boards, Devices). Never moves activity backwards. */
  recordActivity(
    scopes: { readonly showIds: readonly string[]; readonly eventIds: readonly string[] },
    at: EpochMs,
  ): Promise<void>;
  /** Delete expired short-lived records per the retention policy. */
  purgeExpiredRecords(now: EpochMs, policy: RetentionPolicy): Promise<HousekeepingCounts>;
  /**
   * V1.1 slice 11c: Accounts deleted by staff whose retention has passed (D5, 30 days).
   */
  findPurgeableAccounts(now: EpochMs, limit: number): Promise<readonly LifecycleScopeRef[]>;
  /**
   * Hard-delete a deleted Account whose retention has passed (its sessions, memberships and
   * invitations go with it); its e-mail address is erased from the platform audit records about
   * it (the id stays). With the audit record, in one transaction.
   */
  purgeAccount(id: string, now: EpochMs, audit: PlatformAuditRecord): Promise<boolean>;
  /** Anonymous scopes near or past expiry, and soft-deleted ones, for the support portal. */
  listLifecycleQueue(now: EpochMs, limit: number): Promise<readonly LifecycleQueueRow[]>;
  findLifecycleScope(kind: LifecycleScopeKind, id: string): Promise<LifecycleQueueRow | null>;
}

export interface LifecycleDeps {
  readonly lifecycle: LifecycleRepository;
  readonly clock: Clock;
  readonly ids: { uuid(): string };
}

export interface CleanupReport {
  readonly softDeleted: number;
  /** Candidates that became active (or were claimed) before deletion. */
  readonly skipped: number;
  readonly purged: number;
}

/** The worker is the actor of automatic cleanup records. */
export const SYSTEM_ACTOR_EMAIL = 'system:worker';

function systemAudit(
  deps: LifecycleDeps,
  action: string,
  ref: LifecycleScopeRef,
  details: Record<string, unknown>,
): PlatformAuditRecord {
  return {
    id: deps.ids.uuid(),
    at: deps.clock.now(),
    adminAccountId: null,
    adminEmail: SYSTEM_ACTOR_EMAIL,
    action,
    target: { kind: ref.kind, id: ref.id },
    details: { title: ref.title, ...details },
  };
}

/** One bounded cleanup pass: soft-delete eligible scopes, purge expired soft deletes. */
export async function runAnonymousCleanup(
  deps: LifecycleDeps,
  options: { readonly batch?: number; readonly signal?: AbortSignal } = {},
): Promise<CleanupReport> {
  const batch = options.batch ?? 100;
  let softDeleted = 0;
  let skipped = 0;
  let purged = 0;
  const now = deps.clock.now();
  for (const ref of await deps.lifecycle.findCleanupCandidates(now, batch)) {
    if (options.signal?.aborted) break;
    const done = await deps.lifecycle.softDelete(
      ref,
      deps.clock.now(),
      systemAudit(deps, 'lifecycle.soft_delete', ref, { reason: 'anonymous_expired_inactive' }),
    );
    if (done) softDeleted += 1;
    else skipped += 1;
  }
  for (const ref of await deps.lifecycle.findPurgeable(deps.clock.now(), batch)) {
    if (options.signal?.aborted) break;
    const done = await deps.lifecycle.purge(
      ref,
      deps.clock.now(),
      systemAudit(deps, 'lifecycle.purge', ref, { reason: 'retention_passed' }),
    );
    if (done) purged += 1;
  }
  for (const ref of await deps.lifecycle.findPurgeableAccounts(deps.clock.now(), batch)) {
    if (options.signal?.aborted) break;
    const done = await deps.lifecycle.purgeAccount(ref.id, deps.clock.now(), {
      id: deps.ids.uuid(),
      at: deps.clock.now(),
      adminAccountId: null,
      adminEmail: SYSTEM_ACTOR_EMAIL,
      action: 'lifecycle.account.purge',
      target: { kind: 'account', id: ref.id },
      details: { reason: 'retention_passed' },
    });
    if (done) purged += 1;
  }
  return { softDeleted, skipped, purged };
}

/** Delete expired short-lived records (magic links, sessions, pairings, outbox, ...). */
export async function runHousekeeping(
  deps: Pick<LifecycleDeps, 'lifecycle' | 'clock'>,
  policy: RetentionPolicy = DEFAULT_RETENTION,
): Promise<HousekeepingCounts> {
  return deps.lifecycle.purgeExpiredRecords(deps.clock.now(), policy);
}

/** Fresh nominal lifetime for a restored Show. */
export const restoreMinExpiry = (now: EpochMs): EpochMs => now + ANONYMOUS_SHOW_TTL_MS;
