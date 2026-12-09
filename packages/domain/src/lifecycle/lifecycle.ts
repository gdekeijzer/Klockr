import type { EpochMs } from '../time';
import { ANONYMOUS_SHOW_TTL_MS } from '../show/show';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * M7 anonymous lifecycle (docs/IDENTITY_AUTH_LIFECYCLE.md, OPEN_QUESTIONS #10/#11).
 *
 * Nominal retention is 7 days (`ANONYMOUS_SHOW_TTL_MS`). Expiry only starts the grace period: an
 * anonymous Show or Event is soft-deleted once it has been expired for the grace period AND has
 * seen no activity (management, open realtime connections, Boards, Devices) for the grace period,
 * so at least 14 days after creation. A soft-deleted scope is
 * unreachable but restorable by platform support; it is purged for good after the retention.
 * There is no manual extension without claiming (#11).
 */
export const ANONYMOUS_CLEANUP_GRACE_MS = 7 * DAY_MS;
/** Soft-deleted scopes are purged (hard delete) after this. */
export const SOFT_DELETE_RETENTION_MS = 30 * DAY_MS;
/** Management warning window before nominal expiry. */
export const EXPIRY_WARNING_MS = 2 * DAY_MS;
/**
 * How often the realtime server records activity for scopes with open connections. Must stay
 * far below the grace period so a connected Board or Device always protects its scope.
 */
export const ACTIVITY_HEARTBEAT_MS = 5 * 60 * 1000;

export type LifecycleState =
  /** Claimed by an Account: never expires. */
  | 'owned'
  | 'anonymous_active'
  /** Within the warning window before nominal expiry. */
  | 'anonymous_expiring'
  /** Past nominal expiry, within the grace period or used recently (protected). */
  | 'expired_grace'
  /** Expired for the grace period and inactive for it: the worker will soft-delete it. */
  | 'pending_cleanup'
  | 'deleted';

export interface LifecycleFacts {
  readonly ownership: 'anonymous' | 'account';
  /** Nominal expiry (null once claimed). */
  readonly expiresAt: EpochMs | null;
  readonly lastActiveAt: EpochMs;
  readonly deletedAt: EpochMs | null;
}

export function lifecycleState(facts: LifecycleFacts, now: EpochMs): LifecycleState {
  if (facts.deletedAt !== null) return 'deleted';
  if (facts.ownership === 'account' || facts.expiresAt === null) return 'owned';
  if (now < facts.expiresAt - EXPIRY_WARNING_MS) return 'anonymous_active';
  if (now < facts.expiresAt) return 'anonymous_expiring';
  return isCleanupEligible(facts, now) ? 'pending_cleanup' : 'expired_grace';
}

/** Anonymous, not deleted, expired for the grace period and inactive for the grace period. */
export function isCleanupEligible(facts: LifecycleFacts, now: EpochMs): boolean {
  return (
    facts.deletedAt === null &&
    facts.ownership === 'anonymous' &&
    facts.expiresAt !== null &&
    facts.expiresAt <= cleanupExpiryCutoff(now) &&
    facts.lastActiveAt <= cleanupActivityCutoff(now)
  );
}

/** Expired at or before this instant: the grace period after expiry is over. */
export const cleanupExpiryCutoff = (now: EpochMs): EpochMs => now - ANONYMOUS_CLEANUP_GRACE_MS;

/** Activity at or before this instant no longer protects a scope. */
export const cleanupActivityCutoff = (now: EpochMs): EpochMs => now - ANONYMOUS_CLEANUP_GRACE_MS;

/** Soft-deleted before this instant: purge for good. */
export const purgeCutoff = (now: EpochMs): EpochMs => now - SOFT_DELETE_RETENTION_MS;

/** When a soft-deleted scope will be purged. */
export const purgeAt = (deletedAt: EpochMs): EpochMs => deletedAt + SOFT_DELETE_RETENTION_MS;

/**
 * Nominal expiry of an anonymous Event: it has no expiry column of its own; it follows the
 * anonymous lifetime from its creation (ADR-0012 §6: claiming is the path for multi-day events).
 */
export const anonymousEventExpiry = (createdAt: EpochMs): EpochMs =>
  createdAt + ANONYMOUS_SHOW_TTL_MS;

/** A restored scope gets a fresh nominal lifetime so it is not swept again at once. */
export const restoredExpiry = (now: EpochMs, previous: EpochMs | null): EpochMs =>
  Math.max(previous ?? 0, now + ANONYMOUS_SHOW_TTL_MS);
