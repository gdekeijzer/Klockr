import type { AccountId } from '../ids';
import type { Account } from './account';
import { canAccountSignIn } from './account';

/**
 * V1.1 slice 11c (docs/V1_1_PLATFORM_ADMIN.md §5.3, §6): Show/Event administration by platform
 * staff — manual soft delete, ownership transfer and account deletion. Pure rules; the
 * application layer adds capabilities, step-up, reasons and audit.
 */

export type ScopeKind = 'show' | 'event';

export interface ScopeRef {
  readonly kind: ScopeKind;
  readonly id: string;
}

export type ScopeDeletionError = 'in_event' | 'already_deleted';

/**
 * A standalone Show or an Event (with its Shows) can be soft-deleted. A Show placed in an Event
 * goes with its Event: deleting it alone would leave a hole in the Event's Rooms.
 */
export function checkScopeDeletion(scope: {
  readonly kind: ScopeKind;
  readonly eventId: string | null;
  readonly deletedAt: number | null;
}): ScopeDeletionError | null {
  if (scope.deletedAt !== null) return 'already_deleted';
  if (scope.kind === 'show' && scope.eventId !== null) return 'in_event';
  return null;
}

/** What happens to the previous owner after a transfer. */
export type PreviousOwner = 'master' | 'remove';

export type TransferError = 'anonymous' | 'not_owner' | 'same_account' | 'target_unavailable';

/**
 * Ownership transfer (§6, D6): only for a saved (claimed) scope, from an Account that owns it
 * to another existing Account that can sign in.
 */
export function checkOwnershipTransfer(input: {
  readonly ownership: 'anonymous' | 'account';
  readonly fromIsOwner: boolean;
  readonly from: AccountId;
  readonly to: Pick<Account, 'id' | 'blockedAt' | 'deletedAt'>;
}): TransferError | null {
  if (input.ownership !== 'account') return 'anonymous';
  if (!input.fromIsOwner) return 'not_owner';
  if (input.from === input.to.id) return 'same_account';
  if (!canAccountSignIn(input.to)) return 'target_unavailable';
  return null;
}

// --- Account deletion (§6, D5) ----------------------------------------------------------------

/** A Show/Event the Account owns, and whether it is the only owner. */
export interface OwnedScope extends ScopeRef {
  readonly title: string;
  readonly soleOwner: boolean;
}

/** Per sole-owned scope: hand it to another Account, or delete it with the Account. */
export type ScopeDisposition =
  | (ScopeRef & { readonly action: 'transfer'; readonly to: AccountId })
  | (ScopeRef & { readonly action: 'delete' });

export type AccountDeletionError =
  | 'self'
  | 'staff'
  | 'already_deleted'
  | 'plan_incomplete'
  | 'plan_unknown_scope'
  | 'transfer_to_self';

/**
 * Deleting an Account never orphans a Show/Event: every scope it owns alone needs a decision
 * (transfer or delete with the Account). Co-owned scopes simply lose this owner. Staff must be
 * removed from platform staff first; nobody deletes their own Account here.
 */
export function checkAccountDeletion(input: {
  readonly actorId: AccountId;
  readonly target: Pick<Account, 'id' | 'deletedAt'>;
  readonly targetIsStaff: boolean;
  readonly owned: readonly OwnedScope[];
  readonly plan: readonly ScopeDisposition[];
}): AccountDeletionError | null {
  if (input.actorId === input.target.id) return 'self';
  if (input.targetIsStaff) return 'staff';
  if (input.target.deletedAt !== null && input.target.deletedAt !== undefined) {
    return 'already_deleted';
  }
  const key = (s: ScopeRef) => `${s.kind}:${s.id}`;
  const owned = new Set(input.owned.map(key));
  for (const d of input.plan) {
    if (!owned.has(key(d))) return 'plan_unknown_scope';
    if (d.action === 'transfer' && d.to === input.target.id) return 'transfer_to_self';
  }
  const decided = new Set(input.plan.map(key));
  if (input.owned.some((s) => s.soleOwner && !decided.has(key(s)))) return 'plan_incomplete';
  return null;
}
