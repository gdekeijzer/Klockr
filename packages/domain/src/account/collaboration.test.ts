import { describe, expect, it } from 'vitest';
import type { AccessGrant, RoleKey } from '../access/grants';
import { AccountId, GrantId, ShowId } from '../ids';
import {
  acceptInvitation,
  checkMemberChange,
  isInvitationPending,
  type MemberInvitation,
} from './collaboration';

const invitation: MemberInvitation = {
  id: 'i1',
  showId: ShowId('s1'),
  eventId: null,
  email: 'op@example.com',
  role: 'operator',
  invitedBy: AccountId('a1'),
  createdAt: 0,
  expiresAt: 100,
  acceptedAt: null,
  revokedAt: null,
};

describe('acceptInvitation', () => {
  it('accepts once before expiry', () => {
    const first = acceptInvitation(invitation, 10);
    expect(first).toEqual({ ok: true, value: { ...invitation, acceptedAt: 10 } });
    if (!first.ok) throw new Error('unreachable');
    expect(acceptInvitation(first.value, 20)).toEqual({ ok: false, error: 'invitation_used' });
    expect(isInvitationPending(first.value, 20)).toBe(false);
  });
  it('rejects expired and revoked invitations', () => {
    expect(acceptInvitation(invitation, 100)).toEqual({ ok: false, error: 'invitation_expired' });
    expect(acceptInvitation({ ...invitation, revokedAt: 5 }, 10)).toEqual({
      ok: false,
      error: 'invitation_revoked',
    });
    expect(isInvitationPending(invitation, 99)).toBe(true);
  });
});

describe('checkMemberChange', () => {
  const member = (id: string, role: RoleKey, revokedAt: number | null = null): AccessGrant => ({
    id: GrantId(id),
    kind: 'member',
    showId: ShowId('s1'),
    eventId: null,
    boardId: null,
    label: null,
    accountId: AccountId(`acc-${id}`),
    role,
    createdAt: 0,
    expiresAt: null,
    revokedAt,
  });

  it('refuses to demote or remove the last active Owner', () => {
    const members = [member('o1', 'owner'), member('o2', 'owner', 1), member('m', 'master')];
    expect(checkMemberChange(members, GrantId('o1'), 'master', 5)).toEqual({
      ok: false,
      error: 'last_owner',
    });
    expect(checkMemberChange(members, GrantId('o1'), null, 5)).toEqual({
      ok: false,
      error: 'last_owner',
    });
    expect(checkMemberChange(members, GrantId('o1'), 'owner', 5).ok).toBe(true);
  });

  it('allows it while another Owner remains, and any change to other members', () => {
    const members = [member('o1', 'owner'), member('o2', 'owner'), member('v', 'viewer')];
    expect(checkMemberChange(members, GrantId('o1'), null, 5).ok).toBe(true);
    expect(checkMemberChange(members, GrantId('v'), 'master', 5).ok).toBe(true);
  });

  it('reports unknown or revoked members', () => {
    const members = [member('o1', 'owner'), member('x', 'viewer', 1)];
    expect(checkMemberChange(members, GrantId('x'), null, 5)).toEqual({
      ok: false,
      error: 'not_a_member',
    });
  });
});
