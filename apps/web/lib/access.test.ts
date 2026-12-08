import type { AccessSnapshot } from '@klockr/contracts';
import { describe, expect, it } from 'vitest';
import { accessChip, can, viewAllowed } from './access';

const operatorLink: AccessSnapshot = {
  via: 'role_link',
  role: 'operator',
  label: 'Stage left',
  expiresAt: 5 * 60 * 60 * 1000,
  permissions: ['show.read', 'timer.control', 'item.control', 'message.send'],
};

describe('access gating (UI only; the server re-checks)', () => {
  it('permits nothing while access is unknown', () => {
    expect(can(null, 'show.read')).toBe(false);
    expect(viewAllowed('master', null)).toBe(false);
    expect(viewAllowed('operator', null)).toBe(true);
  });

  it('gates views by capability, never by role name', () => {
    expect(viewAllowed('master', operatorLink)).toBe(false);
    expect(viewAllowed('boards', operatorLink)).toBe(false);
    expect(viewAllowed('people', operatorLink)).toBe(false);
    const master = { ...operatorLink, permissions: ['queue.manage', 'role_link.manage'] };
    expect(viewAllowed('master', master)).toBe(true);
    expect(viewAllowed('people', master)).toBe(true);
  });

  it('marks temporary access with the time left; members show their role; anonymous nothing', () => {
    expect(accessChip(operatorLink, 0)).toEqual({
      label: 'TEMPORARY OPERATOR · 5H 0M',
      variant: 'info',
    });
    expect(
      accessChip({ ...operatorLink, via: 'account', expiresAt: null, label: null }, 0),
    ).toEqual({ label: 'OPERATOR', variant: 'neutral' });
    expect(accessChip({ ...operatorLink, via: 'anonymous', role: null }, 0)).toBeNull();
  });
});
