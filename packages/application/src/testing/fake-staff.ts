import { AccountId, type EpochMs, type PlatformStaff, type StaffRole } from '@klockr/domain';
import type { StaffContext } from '../platform/staff-service';
import type { SecretBox, TotpService } from '../ports';

/**
 * Deterministic TOTP for tests: the valid code for a secret at `now` is the last 6 digits of
 * `30-second step + secret length * 1000`. Production uses RFC 6238 (apps/server).
 */
export class FakeTotp implements TotpService {
  #n = 0;

  generateSecret(): string {
    return `SECRET${String(++this.#n)}`;
  }

  static stepOf(now: EpochMs): number {
    return Math.floor(now / 30_000);
  }

  static code(secret: string, now: EpochMs): string {
    return String((FakeTotp.stepOf(now) + secret.length * 1000) % 1_000_000).padStart(6, '0');
  }

  verify(secret: string, code: string, now: EpochMs): number | null {
    return FakeTotp.code(secret, now) === code ? FakeTotp.stepOf(now) : null;
  }

  otpauthUri(secret: string, accountLabel: string): string {
    return `otpauth://totp/KLOCKR:${accountLabel}?secret=${secret}&issuer=KLOCKR`;
  }
}

/** Reversible stand-in for authenticated encryption (tests only). */
export class FakeSecretBox implements SecretBox {
  seal(plain: string): string {
    return `sealed:${plain}`;
  }

  open(sealed: string): string | null {
    return sealed.startsWith('sealed:') ? sealed.slice('sealed:'.length) : null;
  }
}

/** A staff member in an open, freshly confirmed platform session (unit tests of use cases). */
export function testStaffContext(
  role: StaffRole,
  account: { readonly id: string; readonly email: string },
  now: EpochMs = 0,
  status: PlatformStaff['status'] = 'active',
): StaffContext {
  const accountId = AccountId(account.id);
  return {
    account: {
      id: accountId,
      email: account.email,
      displayName: null,
      createdAt: now,
      lastLoginAt: now,
    },
    staff: {
      accountId,
      email: account.email,
      role,
      status,
      totpEnrolledAt: status === 'invited' ? null : now,
      addedBy: null,
      createdAt: now,
      updatedAt: now,
      lastSignInAt: now,
    },
    session: {
      id: `platform-session-${account.id}`,
      accountId,
      accountSessionId: `session-${account.id}`,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: now + 12 * 3_600_000,
      stepUpAt: now,
      revokedAt: null,
    },
  };
}
