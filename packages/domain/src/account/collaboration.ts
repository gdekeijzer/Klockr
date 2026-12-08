import type { AccessGrant, RoleKey } from '../access/grants';
import type { AccountId, EventId, GrantId, ShowId } from '../ids';
import { err, ok, type Result } from '../result';
import type { DurationMs, EpochMs } from '../time';

/**
 * Member invitation (M6, ADR-0012). Sent by e-mail to one address for one Show or Event scope.
 * Accepting it proves control of that address (like a magic link), so it signs the recipient in
 * and turns into a `member` grant with the invited role. Single use; only its token hash is
 * stored.
 */
export interface MemberInvitation {
  readonly id: string;
  /** Scope: exactly one of `showId` / `eventId`. */
  readonly showId: ShowId | null;
  readonly eventId: EventId | null;
  /** Normalized e-mail address of the invitee. */
  readonly email: string;
  readonly role: RoleKey;
  readonly invitedBy: AccountId;
  readonly createdAt: EpochMs;
  readonly expiresAt: EpochMs;
  readonly acceptedAt: EpochMs | null;
  readonly revokedAt: EpochMs | null;
}

/** An invitation stays valid for a week. */
export const INVITATION_TTL_MS: DurationMs = 7 * 24 * 60 * 60 * 1_000;

export type InvitationError = 'invitation_expired' | 'invitation_used' | 'invitation_revoked';

export function isInvitationPending(invitation: MemberInvitation, now: EpochMs): boolean {
  return (
    invitation.acceptedAt === null && invitation.revokedAt === null && now < invitation.expiresAt
  );
}

/** Accept an invitation exactly once, before it expires and unless it was revoked. */
export function acceptInvitation(
  invitation: MemberInvitation,
  now: EpochMs,
): Result<MemberInvitation, InvitationError> {
  if (invitation.revokedAt !== null) return err('invitation_revoked');
  if (invitation.acceptedAt !== null) return err('invitation_used');
  if (now >= invitation.expiresAt) return err('invitation_expired');
  return ok({ ...invitation, acceptedAt: now });
}

export type MembershipError = 'last_owner' | 'not_a_member';

/**
 * A scope must always keep at least one active Owner: a member change that would leave none is
 * refused (otherwise nobody could manage members or integrations any more).
 */
export function checkMemberChange(
  members: readonly AccessGrant[],
  grantId: GrantId,
  nextRole: RoleKey | null,
  now: EpochMs,
): Result<AccessGrant, MembershipError> {
  const active = members.filter(
    (g) =>
      g.kind === 'member' && g.revokedAt === null && (g.expiresAt === null || now < g.expiresAt),
  );
  const target = active.find((g) => g.id === grantId);
  if (!target) return err('not_a_member');
  if (target.role === 'owner' && nextRole !== 'owner') {
    const owners = active.filter((g) => g.role === 'owner').length;
    if (owners <= 1) return err('last_owner');
  }
  return ok(target);
}
