import { MINUTE_MS, type EpochMs } from '../time';
import type { AccountId } from '../ids';
import type { Account } from './account';

/**
 * M6 platform support (ADR-0012 §10, docs/ADMIN_PORTAL.md). Platform Admin is a platform role,
 * separate from Show/Event RBAC: it never adds Show capabilities. Support inspects read-only
 * first; impersonating a user is an explicit, time-boxed, audited step.
 *
 * V1.1 (ADR-0014): who is platform staff and what they may do lives in `platform-staff.ts`.
 */

/** An impersonation session ends on its own after one hour. */
export const IMPERSONATION_TTL_MS = 60 * MINUTE_MS;
/** A reason is required to impersonate (recorded in the platform audit trail). */
export const IMPERSONATION_REASON_MIN = 5;
export const IMPERSONATION_REASON_MAX = 200;

export type ImpersonationError = 'self' | 'target_is_staff' | 'reason_required';

/**
 * May the staff member `adminId` impersonate `target`? Never oneself, never platform staff
 * (support cannot borrow platform power), and only with a stated reason. Whether the caller may
 * impersonate at all is the `platform.impersonate` capability (checked by the caller).
 */
export function checkImpersonation(input: {
  readonly adminId: AccountId;
  readonly target: Pick<Account, 'id'>;
  readonly targetIsStaff: boolean;
  readonly reason: string;
}): ImpersonationError | null {
  if (input.adminId === input.target.id) return 'self';
  if (input.targetIsStaff) return 'target_is_staff';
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
