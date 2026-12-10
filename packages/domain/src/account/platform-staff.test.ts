import { describe, expect, it } from 'vitest';
import { AccountId } from '../ids';
import {
  canBootstrap,
  checkStaffChange,
  formatRecoveryCode,
  hasPlatformCapability,
  isPlatformSessionActive,
  afterCodeFailure,
  CODE_LOCK_MS,
  isCodeLocked,
  isStepUpFresh,
  MAX_CODE_FAILURES,
  type CodeFailureState,
  normalizeRecoveryCode,
  normalizeTotpCode,
  parseBootstrapAdmins,
  PLATFORM_SESSION_IDLE_MS,
  PLATFORM_SESSION_TTL_MS,
  staffCapabilities,
  STEP_UP_WINDOW_MS,
  type PlatformSession,
} from './platform-staff';

const enrolled = { status: 'active' as const, totpEnrolledAt: 1 };

describe('platform staff roles (ADR-0014)', () => {
  it('bundles capabilities: Support ⊂ Admin ⊂ Owner', () => {
    expect(staffCapabilities('support')).toEqual([
      'platform.read',
      'platform.impersonate',
      'platform.access.revoke',
    ]);
    expect(staffCapabilities('admin')).toContain('platform.lifecycle');
    expect(staffCapabilities('admin')).not.toContain('platform.staff.manage');
    expect(staffCapabilities('owner')).toContain('platform.staff.manage');
    for (const c of staffCapabilities('support')) expect(staffCapabilities('admin')).toContain(c);
    for (const c of staffCapabilities('admin')) expect(staffCapabilities('owner')).toContain(c);
  });

  it('grants capabilities only to active, enrolled staff', () => {
    expect(hasPlatformCapability({ role: 'support', ...enrolled }, 'platform.read')).toBe(true);
    expect(hasPlatformCapability({ role: 'support', ...enrolled }, 'platform.lifecycle')).toBe(
      false,
    );
    expect(
      hasPlatformCapability(
        { role: 'owner', status: 'invited', totpEnrolledAt: null },
        'platform.read',
      ),
    ).toBe(false);
    expect(
      hasPlatformCapability(
        { role: 'owner', status: 'suspended', totpEnrolledAt: 1 },
        'platform.read',
      ),
    ).toBe(false);
    expect(
      hasPlatformCapability(
        { role: 'owner', status: 'active', totpEnrolledAt: null },
        'platform.read',
      ),
    ).toBe(false);
    expect(hasPlatformCapability(null, 'platform.read')).toBe(false);
  });
});

describe('bootstrap list', () => {
  it('parses the list (normalized, invalid dropped, unique)', () => {
    expect(parseBootstrapAdmins(' Support@klockr.example, ops@klockr.example ;nope')).toEqual([
      'support@klockr.example',
      'ops@klockr.example',
    ]);
    expect(parseBootstrapAdmins(undefined)).toEqual([]);
  });

  it('works only while no active Owner exists', () => {
    const list = ['support@klockr.example'];
    expect(canBootstrap('SUPPORT@klockr.example', list, 0)).toBe(true);
    expect(canBootstrap('support@klockr.example', list, 1)).toBe(false);
    expect(canBootstrap('jan@example.com', list, 0)).toBe(false);
  });
});

describe('staff changes', () => {
  const owner = AccountId('o-1');
  const other = { accountId: AccountId('o-2'), role: 'owner' as const, status: 'active' as const };

  it('refuses changes to oneself', () => {
    expect(
      checkStaffChange({
        actorId: owner,
        target: { ...other, accountId: owner },
        nextRole: 'owner',
        staysActive: true,
        activeOwners: 3,
      }),
    ).toBe('self');
  });

  it('keeps at least one active Owner', () => {
    const base = { actorId: owner, target: other, nextRole: 'admin' as const, staysActive: true };
    expect(checkStaffChange({ ...base, activeOwners: 1 })).toBe('last_owner');
    expect(checkStaffChange({ ...base, activeOwners: 2 })).toBeNull();
    expect(
      checkStaffChange({ ...base, nextRole: 'owner', staysActive: false, activeOwners: 1 }),
    ).toBe('last_owner');
    // An invited Owner is not counted.
    expect(
      checkStaffChange({ ...base, target: { ...other, status: 'invited' }, activeOwners: 1 }),
    ).toBeNull();
  });
});

describe('platform session', () => {
  const session: PlatformSession = {
    id: 's',
    accountId: AccountId('o-1'),
    accountSessionId: 'as',
    createdAt: 0,
    lastUsedAt: 0,
    expiresAt: PLATFORM_SESSION_TTL_MS,
    stepUpAt: 0,
    revokedAt: null,
  };

  it('ends after idle time, absolute lifetime or revocation', () => {
    expect(isPlatformSessionActive(session, PLATFORM_SESSION_IDLE_MS - 1)).toBe(true);
    expect(isPlatformSessionActive(session, PLATFORM_SESSION_IDLE_MS)).toBe(false);
    const used = { ...session, lastUsedAt: PLATFORM_SESSION_TTL_MS - 1 };
    expect(isPlatformSessionActive(used, PLATFORM_SESSION_TTL_MS)).toBe(false);
    expect(isPlatformSessionActive({ ...session, revokedAt: 1 }, 2)).toBe(false);
  });

  it('step-up is fresh for ten minutes', () => {
    expect(isStepUpFresh(session, STEP_UP_WINDOW_MS)).toBe(true);
    expect(isStepUpFresh(session, STEP_UP_WINDOW_MS + 1)).toBe(false);
  });
});

describe('codes', () => {
  it('formats and normalizes recovery codes', () => {
    let i = 0;
    const code = formatRecoveryCode(() => i++ % 31);
    expect(code).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(normalizeRecoveryCode(code.toUpperCase().replace('-', ' '))).toBe(code);
  });

  it('accepts six-digit authenticator codes only', () => {
    expect(normalizeTotpCode('123 456')).toBe('123456');
    expect(normalizeTotpCode('12345')).toBeNull();
    expect(normalizeTotpCode('abcdef')).toBeNull();
  });
});

describe('second-factor lockout (11f security review)', () => {
  it('locks after five wrong codes in a row, for fifteen minutes', () => {
    let state: CodeFailureState = { codeFailures: 0, codeLockedUntil: null };
    for (let i = 1; i < MAX_CODE_FAILURES; i++) {
      const next = afterCodeFailure(state, 1000);
      expect(next.locked).toBe(false);
      state = next;
    }
    const locked = afterCodeFailure(state, 1000);
    expect(locked).toEqual({ codeFailures: 0, codeLockedUntil: 1000 + CODE_LOCK_MS, locked: true });
    expect(isCodeLocked(locked, 1000 + CODE_LOCK_MS - 1)).toBe(true);
    expect(isCodeLocked(locked, 1000 + CODE_LOCK_MS)).toBe(false);
  });
});
