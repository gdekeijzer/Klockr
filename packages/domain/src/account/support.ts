import { MINUTE_MS, type EpochMs } from '../time';
import type { AccountId } from '../ids';
import { normalizeEmail, type Account } from './account';

/**
 * M6 platform support (ADR-0012 §10, docs/ADMIN_PORTAL.md). Platform Admin is a platform role,
 * separate from Show/Event RBAC: it never adds Show capabilities. Support inspects read-only
 * first; impersonating a user is an explicit, time-boxed, audited step.
 *
 * V1 designates Platform Admins by e-mail (`KLOCKR_PLATFORM_ADMINS`); V1.1 replaces this with a
 * real Platform Admin login (OPEN_QUESTIONS #51).
 */

/** An impersonation session ends on its own after one hour. */
export const IMPERSONATION_TTL_MS = 60 * MINUTE_MS;
/** A reason is required to impersonate (recorded in the platform audit trail). */
export const IMPERSONATION_REASON_MIN = 5;
export const IMPERSONATION_REASON_MAX = 200;

/** Normalize a comma/whitespace separated list of Platform Admin e-mail addresses. */
export function parsePlatformAdmins(raw: string | undefined): readonly string[] {
  if (!raw) return [];
  return [
    ...new Set(
      raw
        .split(/[\s,;]+/)
        .map((e) => normalizeEmail(e))
        .filter((e): e is string => e !== null),
    ),
  ];
}

export function isPlatformAdmin(
  account: Pick<Account, 'email'>,
  admins: readonly string[],
): boolean {
  const email = normalizeEmail(account.email);
  return email !== null && admins.includes(email);
}

export type ImpersonationError =
  'not_platform_admin' | 'self' | 'target_is_platform_admin' | 'reason_required';

/**
 * May `admin` impersonate `target`? Never oneself, never another Platform Admin (support cannot
 * borrow platform power), and only with a stated reason.
 */
export function checkImpersonation(input: {
  readonly admin: Pick<Account, 'id' | 'email'>;
  readonly target: Pick<Account, 'id' | 'email'>;
  readonly reason: string;
  readonly admins: readonly string[];
}): ImpersonationError | null {
  if (!isPlatformAdmin(input.admin, input.admins)) return 'not_platform_admin';
  if (input.admin.id === input.target.id) return 'self';
  if (isPlatformAdmin(input.target, input.admins)) return 'target_is_platform_admin';
  const reason = input.reason.trim();
  if (reason.length < IMPERSONATION_REASON_MIN || reason.length > IMPERSONATION_REASON_MAX) {
    return 'reason_required';
  }
  return null;
}

/** Append-only platform audit record (support actions that have no Show/Event scope). */
export interface PlatformAuditRecord {
  readonly id: string;
  readonly at: EpochMs;
  /** Null for system records (M7: the worker's anonymous lifecycle cleanup). */
  readonly adminAccountId: AccountId | null;
  readonly adminEmail: string;
  readonly action: string;
  readonly target: { readonly kind: string; readonly id: string };
  readonly details: Readonly<Record<string, unknown>>;
}
