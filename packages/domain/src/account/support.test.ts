import { describe, expect, it } from 'vitest';
import { AccountId } from '../ids';
import { checkImpersonation } from './support';

const adminId = AccountId('a-1');
const user = { id: AccountId('u-1') };

describe('platform support impersonation', () => {
  it('needs another, non-staff target and a reason', () => {
    const ok = { adminId, target: user, targetIsStaff: false, reason: 'Ticket 4711: timer stuck' };
    expect(checkImpersonation(ok)).toBeNull();
    expect(checkImpersonation({ ...ok, target: { id: adminId } })).toBe('self');
    expect(checkImpersonation({ ...ok, targetIsStaff: true })).toBe('target_is_staff');
    expect(checkImpersonation({ ...ok, reason: '  hi ' })).toBe('reason_required');
  });
});
