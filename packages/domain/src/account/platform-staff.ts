import { MINUTE_MS, type EpochMs } from '../time';
import type { AccountId } from '../ids';
import { normalizeEmail } from './account';

/**
 * V1.1 platform staff (ADR-0014, docs/V1_1_PLATFORM_ADMIN.md §3–4). Staff are Accounts with a
 * separate staff record; roles are bundles of platform capabilities. Platform capabilities never
 * become Show/Event capabilities (and Show/Event roles never grant platform capabilities).
 */

export const STAFF_ROLES = ['support', 'admin', 'owner'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const PLATFORM_CAPABILITIES = [
  /** Dashboard, search, inspect, audit, system. */
  'platform.read',
  /** Impersonate an Account (reason, one hour, banner). */
  'platform.impersonate',
  /** Revoke shares, role links, API credentials, Devices, sessions. */
  'platform.access.revoke',
  /** Restore / soft-delete Shows and Events. */
  'platform.lifecycle',
  /** Block / unblock, change e-mail, delete Accounts (V1.1 slice 11b). */
  'platform.account.manage',
  /** Move a Show/Event to another Account (V1.1 slice 11c). */
  'platform.ownership.transfer',
  /** Maintenance banner, emergency switches (V1.1 slice 11e). */
  'platform.settings',
  /** Make demo Events for customers (ADR-0015; only where demos are switched on). */
  'platform.demo.manage',
  /** Invite / remove staff, change staff roles, reset a staff member's second factor. */
  'platform.staff.manage',
] as const;
export type PlatformCapability = (typeof PLATFORM_CAPABILITIES)[number];

const SUPPORT: readonly PlatformCapability[] = [
  'platform.read',
  'platform.impersonate',
  'platform.access.revoke',
];
const ADMIN: readonly PlatformCapability[] = [
  ...SUPPORT,
  'platform.lifecycle',
  'platform.account.manage',
  'platform.ownership.transfer',
  'platform.settings',
  'platform.demo.manage',
];
const BUNDLES: Readonly<Record<StaffRole, readonly PlatformCapability[]>> = {
  support: SUPPORT,
  admin: ADMIN,
  owner: [...ADMIN, 'platform.staff.manage'],
};

export function staffCapabilities(role: StaffRole): readonly PlatformCapability[] {
  return BUNDLES[role];
}

/**
 * `invited`: added (or bootstrapping) but no second factor yet — no platform access.
 * `active`: enrolled; may open a platform session. `suspended`: no platform access, kept.
 */
export type StaffStatus = 'invited' | 'active' | 'suspended';

/** A staff member as the rest of the system sees it (never any secret). */
export interface PlatformStaff {
  readonly accountId: AccountId;
  readonly email: string;
  readonly role: StaffRole;
  readonly status: StaffStatus;
  readonly totpEnrolledAt: EpochMs | null;
  /** Null for a staff member created through the bootstrap list. */
  readonly addedBy: AccountId | null;
  readonly createdAt: EpochMs;
  readonly updatedAt: EpochMs;
  readonly lastSignInAt: EpochMs | null;
}

/** Active, enrolled staff only; capability from the role bundle. */
export function hasPlatformCapability(
  staff: Pick<PlatformStaff, 'role' | 'status' | 'totpEnrolledAt'> | null,
  capability: PlatformCapability,
): boolean {
  if (!staff || staff.status !== 'active' || staff.totpEnrolledAt === null) return false;
  return BUNDLES[staff.role].includes(capability);
}

// --- Platform session -------------------------------------------------------------------------

/** A platform session ends after 30 minutes without use… */
export const PLATFORM_SESSION_IDLE_MS = 30 * MINUTE_MS;
/** …and at the latest 12 hours after sign-in. */
export const PLATFORM_SESSION_TTL_MS = 12 * 60 * MINUTE_MS;
/** Dangerous actions need a second-factor confirmation younger than this. */
export const STEP_UP_WINDOW_MS = 10 * MINUTE_MS;
/** `lastUsedAt` is only written when it is older than this (sparse writes). */
export const PLATFORM_SESSION_TOUCH_MS = MINUTE_MS;

export interface PlatformSession {
  readonly id: string;
  readonly accountId: AccountId;
  /** Bound to the Account session of the same browser: valid only together with it. */
  readonly accountSessionId: string;
  readonly createdAt: EpochMs;
  readonly lastUsedAt: EpochMs;
  readonly expiresAt: EpochMs;
  /** Last second-factor confirmation (sign-in counts as one). */
  readonly stepUpAt: EpochMs;
  readonly revokedAt: EpochMs | null;
}

export function isPlatformSessionActive(session: PlatformSession, now: EpochMs): boolean {
  return (
    session.revokedAt === null &&
    now < session.expiresAt &&
    now - session.lastUsedAt < PLATFORM_SESSION_IDLE_MS
  );
}

export function isStepUpFresh(session: Pick<PlatformSession, 'stepUpAt'>, now: EpochMs): boolean {
  return now - session.stepUpAt <= STEP_UP_WINDOW_MS;
}

// --- Bootstrap and staff management -----------------------------------------------------------

/**
 * Normalize the bootstrap list (`KLOCKR_PLATFORM_ADMINS`): comma/whitespace separated e-mail
 * addresses, invalid ones dropped.
 */
export function parseBootstrapAdmins(raw: string | undefined): readonly string[] {
  if (!raw) return [];
  return [
    ...new Set(
      raw
        .split(/[\s,;]+/)
        .map((e) => normalizeEmail(e))
        .filter((e): e is string => e !== null),
    ),
  ];
}

/**
 * ADR-0014 §6: a listed address may enrol itself as Owner only while the platform has no active
 * Owner. Once one exists the list has no effect.
 */
export function canBootstrap(
  email: string,
  bootstrapAdmins: readonly string[],
  activeOwners: number,
): boolean {
  const normalized = normalizeEmail(email);
  return activeOwners === 0 && normalized !== null && bootstrapAdmins.includes(normalized);
}

export type StaffChangeError = 'self' | 'last_owner';

/**
 * Nobody changes their own staff record (role, status, removal, second-factor reset), and the
 * last active Owner can never be demoted, suspended, removed or reset.
 */
export function checkStaffChange(input: {
  readonly actorId: AccountId;
  readonly target: Pick<PlatformStaff, 'accountId' | 'role' | 'status'>;
  /** The target's role afterwards (unchanged for suspend/remove/reset). */
  readonly nextRole: StaffRole;
  /** Whether the target is still an active Owner afterwards. */
  readonly staysActive: boolean;
  readonly activeOwners: number;
}): StaffChangeError | null {
  if (input.actorId === input.target.accountId) return 'self';
  const isActiveOwner = input.target.role === 'owner' && input.target.status === 'active';
  const remainsActiveOwner = input.nextRole === 'owner' && input.staysActive;
  if (isActiveOwner && !remainsActiveOwner && input.activeOwners <= 1) return 'last_owner';
  return null;
}

// --- Recovery codes ---------------------------------------------------------------------------

export const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** `xxxxx-xxxxx` from a CSPRNG index source (ambiguous characters excluded). */
export function formatRecoveryCode(randomIndex: (n: number) => number): string {
  let code = '';
  for (let i = 0; i < 10; i++) {
    if (i === 5) code += '-';
    code += RECOVERY_ALPHABET[randomIndex(RECOVERY_ALPHABET.length)] ?? 'a';
  }
  return code;
}

/** Recovery codes are compared case- and separator-insensitively. */
export function normalizeRecoveryCode(input: string): string {
  const raw = input.toLowerCase().replace(/[^a-z0-9]/g, '');
  return raw.length === 10 ? `${raw.slice(0, 5)}-${raw.slice(5)}` : raw;
}

/** A 6-digit authenticator code (spaces allowed). */
export function normalizeTotpCode(input: string): string | null {
  const digits = input.replace(/\s/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}

/**
 * V1.1 slice 11f (security review): wrong second-factor codes per staff member. After
 * `MAX_CODE_FAILURES` wrong codes in a row, sign-in and step-up are refused for `CODE_LOCK_MS`
 * (on top of the per-client rate limit); a correct code resets the count.
 */
export const MAX_CODE_FAILURES = 5;
export const CODE_LOCK_MS = 15 * MINUTE_MS;

export interface CodeFailureState {
  readonly codeFailures: number;
  readonly codeLockedUntil: EpochMs | null;
}

export function isCodeLocked(state: CodeFailureState, now: EpochMs): boolean {
  return state.codeLockedUntil !== null && state.codeLockedUntil > now;
}

/** The state after one wrong code; `locked` is true when this failure starts a lock. */
export function afterCodeFailure(
  state: CodeFailureState,
  now: EpochMs,
): CodeFailureState & { readonly locked: boolean } {
  const failures = state.codeFailures + 1;
  return failures >= MAX_CODE_FAILURES
    ? { codeFailures: 0, codeLockedUntil: now + CODE_LOCK_MS, locked: true }
    : { codeFailures: failures, codeLockedUntil: state.codeLockedUntil, locked: false };
}
