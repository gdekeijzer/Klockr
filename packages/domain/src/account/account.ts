import type { AccountId } from '../ids';
import { err, ok, type Result } from '../result';
import type { DurationMs, EpochMs } from '../time';

/**
 * Account (M6, ADR-0012). An Account owns Shows/Events through `member` grants; there is no
 * workspace/team level in V1. The e-mail address is its login identity (magic link).
 */
export interface Account {
  readonly id: AccountId;
  /** Normalized (trimmed, lower-case) e-mail address; unique. */
  readonly email: string;
  readonly displayName: string | null;
  readonly createdAt: EpochMs;
  readonly lastLoginAt: EpochMs | null;
  /**
   * V1.1: blocked by platform staff (D4). A blocked Account cannot sign in and has no sessions;
   * its Shows/Events keep running (Boards, Devices, role links). Absent = not blocked.
   */
  readonly blockedAt?: EpochMs | null | undefined;
  readonly blockedReason?: string | null | undefined;
  /**
   * V1.1 slice 11c: deleted by platform staff (D5). Restorable for 30 days, then purged. Absent
   * = not deleted.
   */
  readonly deletedAt?: EpochMs | null | undefined;
}

/** V1.1: blocked by platform staff. */
export function isAccountBlocked(account: Pick<Account, 'blockedAt'>): boolean {
  return account.blockedAt !== null && account.blockedAt !== undefined;
}

/** V1.1 slice 11c: deleted by platform staff (within its 30-day restore window). */
export function isAccountDeleted(account: Pick<Account, 'deletedAt'>): boolean {
  return account.deletedAt !== null && account.deletedAt !== undefined;
}

/** Neither blocked nor deleted: may sign in, hold sessions and be impersonated. */
export function canAccountSignIn(account: Pick<Account, 'blockedAt' | 'deletedAt'>): boolean {
  return !isAccountBlocked(account) && !isAccountDeleted(account);
}

/** Magic link validity. Short by design (docs/SECURITY_MODEL.md). */
export const MAGIC_LINK_TTL_MS: DurationMs = 15 * 60 * 1_000;
/** Account session validity (HttpOnly cookie). */
export const ACCOUNT_SESSION_TTL_MS: DurationMs = 30 * 24 * 60 * 60 * 1_000;
/** At most this many magic links per e-mail address per window (abuse protection). */
export const MAGIC_LINK_MAX_PER_EMAIL = 5;
export const MAGIC_LINK_EMAIL_WINDOW_MS: DurationMs = 60 * 60 * 1_000;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trim and lower-case. Returns null when the address is not plausibly valid. */
export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || !EMAIL.test(email)) return null;
  return email;
}

/**
 * A short-lived, single-use login challenge. Only the hash of its token is stored.
 * `returnTo` is a same-origin relative path (validated with `safeReturnTo`).
 */
export interface MagicLinkChallenge {
  readonly id: string;
  readonly email: string;
  readonly returnTo: string | null;
  readonly createdAt: EpochMs;
  readonly expiresAt: EpochMs;
  readonly consumedAt: EpochMs | null;
}

export type ChallengeError = 'challenge_expired' | 'challenge_used';

/** Consume a challenge exactly once, before it expires. */
export function consumeChallenge(
  challenge: MagicLinkChallenge,
  now: EpochMs,
): Result<MagicLinkChallenge, ChallengeError> {
  if (challenge.consumedAt !== null) return err('challenge_used');
  if (now >= challenge.expiresAt) return err('challenge_expired');
  return ok({ ...challenge, consumedAt: now });
}

/** Account session (cookie). Only the hash of its token is stored. */
export interface AccountSession {
  readonly id: string;
  readonly accountId: AccountId;
  readonly createdAt: EpochMs;
  readonly expiresAt: EpochMs;
  readonly revokedAt: EpochMs | null;
  /** M6 support: the Platform Admin acting as this Account (impersonation session). */
  readonly impersonatedBy?: AccountId | null | undefined;
}

export function isSessionActive(session: AccountSession, now: EpochMs): boolean {
  return session.revokedAt === null && now < session.expiresAt;
}

/**
 * Only same-origin relative paths are accepted as a post-login destination (no open redirect):
 * must start with a single `/`, no `//`, no backslash, no scheme, bounded length.
 */
export function safeReturnTo(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 512) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  for (let i = 0; i < raw.length; i++) if (raw.charCodeAt(i) < 0x20) return null;
  return raw;
}
