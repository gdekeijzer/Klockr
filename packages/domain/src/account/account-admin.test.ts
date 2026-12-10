import { describe, expect, it } from 'vitest';
import { AccountId } from '../ids';
import {
  checkAccountAction,
  confirmEmailChangeRequest,
  EMAIL_CHANGE_TTL_MS,
  isEmailChangePending,
  normalizeStaffReason,
  type EmailChangeRequest,
} from './account-admin';
import { isAccountBlocked } from './account';

const actorId = AccountId('staff-1');
const target = { id: AccountId('acc-1') };

describe('account actions by platform staff', () => {
  it('needs a reason of 5..200 characters', () => {
    expect(normalizeStaffReason('  ticket 42 ')).toBe('ticket 42');
    expect(normalizeStaffReason('abc')).toBeNull();
    expect(normalizeStaffReason('x'.repeat(201))).toBeNull();
  });

  it('never targets oneself', () => {
    expect(
      checkAccountAction({
        actorId,
        target: { id: actorId },
        targetStaff: null,
        actorManagesStaff: true,
        activeOwners: 2,
      }),
    ).toBe('self');
  });

  it('allows customers; staff only for staff managers; never the last active Owner', () => {
    const base = { actorId, target, actorManagesStaff: false, activeOwners: 1 };
    expect(checkAccountAction({ ...base, targetStaff: null })).toBeNull();
    const support = { role: 'support', status: 'active' } as const;
    expect(checkAccountAction({ ...base, targetStaff: support })).toBe('staff_target');
    expect(
      checkAccountAction({ ...base, actorManagesStaff: true, targetStaff: support }),
    ).toBeNull();
    const owner = { role: 'owner', status: 'active' } as const;
    expect(checkAccountAction({ ...base, actorManagesStaff: true, targetStaff: owner })).toBe(
      'last_owner',
    );
    expect(
      checkAccountAction({ ...base, actorManagesStaff: true, activeOwners: 2, targetStaff: owner }),
    ).toBeNull();
  });

  it('knows a blocked account', () => {
    expect(isAccountBlocked({ blockedAt: 5 })).toBe(true);
    expect(isAccountBlocked({ blockedAt: null })).toBe(false);
    expect(isAccountBlocked({})).toBe(false);
  });
});

describe('e-mail change', () => {
  const request: EmailChangeRequest = {
    id: 'ec-1',
    accountId: target.id,
    newEmail: 'new@example.com',
    requestedBy: actorId,
    createdAt: 0,
    expiresAt: EMAIL_CHANGE_TTL_MS,
    confirmedAt: null,
    cancelledAt: null,
  };

  it('confirms once, before it expires', () => {
    const confirmed = confirmEmailChangeRequest(request, 10);
    expect(confirmed.ok && confirmed.value.confirmedAt).toBe(10);
    if (confirmed.ok) {
      expect(confirmEmailChangeRequest(confirmed.value, 11)).toEqual({ ok: false, error: 'used' });
    }
    expect(confirmEmailChangeRequest(request, EMAIL_CHANGE_TTL_MS)).toEqual({
      ok: false,
      error: 'expired',
    });
    expect(confirmEmailChangeRequest({ ...request, cancelledAt: 3 }, 4)).toEqual({
      ok: false,
      error: 'used',
    });
  });

  it('is pending until confirmed, cancelled or expired', () => {
    expect(isEmailChangePending(request, 1)).toBe(true);
    expect(isEmailChangePending({ ...request, cancelledAt: 1 }, 2)).toBe(false);
    expect(isEmailChangePending(request, EMAIL_CHANGE_TTL_MS)).toBe(false);
  });
});
