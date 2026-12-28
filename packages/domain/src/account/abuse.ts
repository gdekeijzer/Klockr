import type { EpochMs } from '../time';

/**
 * V1.1 slice 11d (docs/V1_1_PLATFORM_ADMIN.md §5.6, decision D7): abuse *signals*, never
 * automation. Clients are counted per UTC day under a hash of their address with a salt that
 * changes every day, so the same address cannot be followed from one day to the next and no raw
 * address is ever stored. Counters are kept 14 days.
 */
export const ABUSE_KINDS = [
  /** A new anonymous Quick Timer/Show. */
  'anonymous_show',
  /** A new anonymous Event. */
  'anonymous_event',
  /** A demo Event started from the homepage (ADR-0015). */
  'self_service_demo',
  /** An HTTP request refused by a rate limit (429). */
  'rate_limited',
  /** A realtime handshake refused (rate limit or bad credentials). */
  'handshake_rejected',
  /** A sign-in link requested. */
  'magic_link',
  /** A sign-in link that did not work (unknown, used or expired). */
  'sign_in_failed',
] as const;
export type AbuseKind = (typeof ABUSE_KINDS)[number];

/** How long day counters (and the per-day salts' hashes) are kept. */
export const ABUSE_RETENTION_DAYS = 14;

/**
 * Counts per client per UTC day from which a client is shown as "needs attention". Only a
 * signal: nothing is blocked automatically (D7). A venue with many displays behind one address
 * legitimately reconnects a lot, hence the high handshake threshold.
 */
export const ABUSE_THRESHOLDS: Readonly<Record<AbuseKind, number>> = {
  anonymous_show: 30,
  anonymous_event: 10,
  self_service_demo: 5,
  rate_limited: 100,
  handshake_rejected: 500,
  magic_link: 20,
  sign_in_failed: 20,
};

/** Sign-in links requested for one e-mail address in 24 hours from which it is flagged. */
export const MAGIC_LINK_FLOOD_THRESHOLD = 10;
/** Shows/Events created or claimed by one Account in 7 days from which it is flagged. */
export const ACCOUNT_CREATION_THRESHOLD = 50;

const DAY = 24 * 60 * 60 * 1000;

/** The UTC day of a moment, `YYYY-MM-DD` (the counter and salt key). */
export function abuseDay(at: EpochMs): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** The first day still kept at `now` (older counters are purged). */
export function abuseRetentionStart(now: EpochMs): string {
  return abuseDay(now - (ABUSE_RETENTION_DAYS - 1) * DAY);
}

/** The kinds of one client-day whose count reached the threshold. */
export function abuseFlags(counts: Partial<Readonly<Record<AbuseKind, number>>>): AbuseKind[] {
  return ABUSE_KINDS.filter((k) => (counts[k] ?? 0) >= ABUSE_THRESHOLDS[k]);
}

/** Decision D8: the platform audit trail is kept two years. */
export const PLATFORM_AUDIT_RETENTION_MS = 730 * DAY;

/** Audit actor families for search (§5.7). */
export const AUDIT_ACTOR_FAMILIES = ['staff', 'account', 'system', 'other'] as const;
export type AuditActorFamily = (typeof AUDIT_ACTOR_FAMILIES)[number];

/**
 * The family of an audit actor. Platform audit: `system:*` is the system, anything else staff.
 * Scoped audit: `platform_admin` is staff, `system` the system, `user` an Account (also while
 * impersonated: the record carries `impersonatedBy`), the rest (links, shares, Devices, API
 * credentials) other.
 */
export function auditActorFamily(
  source: 'platform' | 'scope',
  actorKind: string,
  actorLabel: string,
): AuditActorFamily {
  if (source === 'platform') return actorLabel.startsWith('system:') ? 'system' : 'staff';
  if (actorKind === 'platform_admin') return 'staff';
  if (actorKind === 'system') return 'system';
  if (actorKind === 'user') return 'account';
  return 'other';
}
