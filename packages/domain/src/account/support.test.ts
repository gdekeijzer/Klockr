import { describe, expect, it } from 'vitest';
import { AccountId } from '../ids';
import { checkImpersonation, isPlatformAdmin, parsePlatformAdmins } from './support';

const admin = { id: AccountId('a-1'), email: 'Support@Klockr.example' };
const user = { id: AccountId('u-1'), email: 'jan@example.com' };
const admins = parsePlatformAdmins(' support@klockr.example, ops@klockr.example ;not-an-email');

describe('platform support (M6)', () => {
  it('parses the configured Platform Admins (normalized, invalid dropped, unique)', () => {
    expect(admins).toEqual(['support@klockr.example', 'ops@klockr.example']);
    expect(parsePlatformAdmins(undefined)).toEqual([]);
    expect(parsePlatformAdmins('a@b.nl,A@B.nl')).toEqual(['a@b.nl']);
  });

  it('recognizes a Platform Admin by e-mail only', () => {
    expect(isPlatformAdmin(admin, admins)).toBe(true);
    expect(isPlatformAdmin(user, admins)).toBe(false);
    expect(isPlatformAdmin(admin, [])).toBe(false);
  });

  it('impersonation needs a Platform Admin, another non-admin target and a reason', () => {
    const ok = { admin, target: user, reason: 'Ticket 4711: timer stuck', admins };
    expect(checkImpersonation(ok)).toBeNull();
    expect(checkImpersonation({ ...ok, admin: user, target: admin })).toBe('not_platform_admin');
    expect(checkImpersonation({ ...ok, target: admin })).toBe('self');
    expect(
      checkImpersonation({ ...ok, target: { id: AccountId('o'), email: 'ops@klockr.example' } }),
    ).toBe('target_is_platform_admin');
    expect(checkImpersonation({ ...ok, reason: '  hi ' })).toBe('reason_required');
  });
});
