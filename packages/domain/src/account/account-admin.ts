import type { AccountId } from '../ids';
import { err, ok, type Result } from '../result';
import { MINUTE_MS, type DurationMs, type EpochMs } from '../time';
import type { Account } from './account';
import type { PlatformStaff } from './platform-staff';

/**
 * V1.1 slice 11b (docs/V1_1_PLATFORM_ADMIN.md §5.2, §6): account actions by platform staff.
 * Every action needs a reason; the platform audit trail records it.
 */

export const STAFF_REASON_MIN = 5;
export const STAFF_REASON_MAX = 200;

/** Trimmed reason, or null when it is too short or too long. */
export function normalizeStaffReason(raw: string): string | null {
  const reason = raw.trim();
  return reason.length < STAFF_REASON_MIN || reason.length > STAFF_REASON_MAX ? null : reason;
}

export type AccountActionError = 'self' | 'staff_target' | 'last_owner';

/**
 * May `actorId` block (or otherwise restrict) `target`? Never oneself. A staff member can only be
 * restricted by someone who manages staff (`platform.staff.manage`), so an Admin cannot lock an
 * Owner out; the last active Owner is never blocked (the platform keeps one Owner).
 */
export function checkAccountAction(input: {
  readonly actorId: AccountId;
  readonly target: Pick<Account, 'id'>;
  readonly targetStaff: Pick<PlatformStaff, 'role' | 'status'> | null;
  readonly actorManagesStaff: boolean;
  readonly activeOwners: number;
}): AccountActionError | null {
  if (input.actorId === input.target.id) return 'self';
  const staff = input.targetStaff;
  if (!staff) return null;
  if (!input.actorManagesStaff) return 'staff_target';
  if (staff.role === 'owner' && staff.status === 'active' && input.activeOwners <= 1) {
    return 'last_owner';
  }
  return null;
}

// --- E-mail change (§6: the new address confirms, both addresses are notified) ----------------

/** The confirmation link to the new address is valid this long. */
export const EMAIL_CHANGE_TTL_MS: DurationMs = 24 * 60 * MINUTE_MS;

export interface EmailChangeRequest {
  readonly id: string;
  readonly accountId: AccountId;
  /** Normalized new address. */
  readonly newEmail: string;
  /** The staff member who asked for it (null once that Account is gone). */
  readonly requestedBy: AccountId | null;
  readonly createdAt: EpochMs;
  readonly expiresAt: EpochMs;
  readonly confirmedAt: EpochMs | null;
  readonly cancelledAt: EpochMs | null;
}

export type EmailChangeError = 'expired' | 'used';

/** Confirm a pending change exactly once, before it expires. */
export function confirmEmailChangeRequest(
  request: EmailChangeRequest,
  now: EpochMs,
): Result<EmailChangeRequest, EmailChangeError> {
  if (request.confirmedAt !== null || request.cancelledAt !== null) return err('used');
  if (now >= request.expiresAt) return err('expired');
  return ok({ ...request, confirmedAt: now });
}

export function isEmailChangePending(request: EmailChangeRequest, now: EpochMs): boolean {
  return request.confirmedAt === null && request.cancelledAt === null && now < request.expiresAt;
}
