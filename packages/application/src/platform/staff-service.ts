import type {
  PlatformCapabilityDto,
  PlatformMeResponse,
  StaffListResponse,
  StartEnrolmentResponse,
} from '@klockr/contracts';
import {
  AccountId,
  canBootstrap,
  checkStaffChange,
  formatRecoveryCode,
  hasPlatformCapability,
  isPlatformSessionActive,
  afterCodeFailure,
  isCodeLocked,
  isStepUpFresh,
  MAX_CODE_FAILURES,
  normalizeEmail,
  normalizeRecoveryCode,
  normalizeTotpCode,
  ok,
  PLATFORM_SESSION_TOUCH_MS,
  PLATFORM_SESSION_TTL_MS,
  RECOVERY_CODE_COUNT,
  staffCapabilities,
  type Account,
  type EpochMs,
  type PlatformCapability,
  type PlatformSession,
  type PlatformStaff,
  type StaffRole,
} from '@klockr/domain';
import type { AccountDeps, AuthenticatedAccount } from '../account/account-service';
import { appError, type AppError, type CommandResult } from '../errors';
import type { PlatformStaffRepository, SecretBox, StaffRecord, TotpService } from '../ports';
import { platformAuditRecord, type PlatformAuditActor } from './platform-audit';

/**
 * V1.1 platform staff (ADR-0014, docs/V1_1_PLATFORM_ADMIN.md §3–4): staff are Accounts with a
 * staff record and a role; the portal needs a platform session, opened with a second factor
 * (TOTP or a one-time recovery code) on top of the Account's own session; dangerous actions need
 * a fresh confirmation (step-up). `KLOCKR_PLATFORM_ADMINS` only bootstraps the first Owner.
 */

export interface StaffDeps extends AccountDeps {
  readonly staff: PlatformStaffRepository;
  readonly totp: TotpService;
  /** Null when the environment has no KLOCKR_SECRET_KEY: nobody can enrol or sign in. */
  readonly secretBox: SecretBox | null;
  /** Bootstrap list (`KLOCKR_PLATFORM_ADMINS`, normalized). */
  readonly bootstrapAdmins: readonly string[];
}

/** A staff member inside an open platform session. */
export interface StaffContext {
  readonly account: Account;
  readonly staff: PlatformStaff;
  readonly session: PlatformSession;
}

export interface OpenedPlatformSession {
  /** Secret for the HttpOnly platform cookie. */
  readonly token: string;
  readonly session: PlatformSession;
}

const NOT_STAFF = 'Platform staff only';
const BAD_CODE = 'That code does not match. Check the time on your device and try again.';

/** Strip the second-factor material. */
export function publicStaff(record: StaffRecord): PlatformStaff {
  return {
    accountId: record.accountId,
    email: record.email,
    role: record.role,
    status: record.status,
    totpEnrolledAt: record.totpEnrolledAt,
    addedBy: record.addedBy,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastSignInAt: record.lastSignInAt,
  };
}

function actorOf(account: Account): PlatformAuditActor {
  return { id: account.id, email: account.email };
}

function capabilitiesOf(staff: PlatformStaff | null): PlatformCapabilityDto[] {
  if (!staff) return [];
  return staffCapabilities(staff.role).filter((c) => hasPlatformCapability(staff, c));
}

function newRecoveryCodes(deps: StaffDeps): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () =>
    formatRecoveryCode((n) => deps.tokens.randomIndex(n)),
  );
  return { codes, hashes: codes.map((c) => deps.tokens.hash(c)) };
}

/**
 * Check a 6-digit authenticator code (each time step at most once) or, when allowed, a recovery
 * code (consumed). Returns the updated record to save, or an error.
 */
function verifySecondFactor(
  record: StaffRecord,
  input: string,
  now: EpochMs,
  deps: StaffDeps,
): { readonly record: StaffRecord; readonly method: 'totp' | 'recovery_code' } | AppError {
  const box = deps.secretBox;
  if (!box) return { code: 'not_configured', message: 'Platform login is not configured' };
  const digits = normalizeTotpCode(input);
  if (digits !== null) {
    if (record.totpSecret === null) return { code: 'forbidden', message: NOT_STAFF };
    const secret = box.open(record.totpSecret);
    if (secret === null) {
      return {
        code: 'not_configured',
        message: 'Your second factor cannot be read in this environment; ask an Owner to reset it',
      };
    }
    const step = deps.totp.verify(secret, digits, now);
    if (step === null || (record.totpLastStep !== null && step <= record.totpLastStep)) {
      return { code: 'validation_failed', message: BAD_CODE };
    }
    return { record: { ...record, totpLastStep: step }, method: 'totp' };
  }
  const hash = deps.tokens.hash(normalizeRecoveryCode(input));
  if (!record.recoveryCodeHashes.includes(hash)) {
    return { code: 'validation_failed', message: BAD_CODE };
  }
  return {
    record: { ...record, recoveryCodeHashes: record.recoveryCodeHashes.filter((h) => h !== hash) },
    method: 'recovery_code',
  };
}

const isError = (v: object): v is AppError => 'code' in v && 'message' in v;

/**
 * 11f security review: `verifySecondFactor` behind a per-member lockout. A wrong code is counted
 * (and saved); the fifth in a row locks code entry for 15 minutes, audited as
 * `staff.code.locked`. A correct code resets the count (saved by the caller with the record).
 */
async function checkCode(
  record: StaffRecord,
  code: string,
  now: EpochMs,
  account: Account,
  deps: StaffDeps,
): Promise<{ readonly record: StaffRecord; readonly method: 'totp' | 'recovery_code' } | AppError> {
  if (isCodeLocked(record, now)) {
    const minutes = Math.ceil(((record.codeLockedUntil ?? now) - now) / 60_000);
    return {
      code: 'rate_limited',
      message: `Too many wrong codes. Try again in ${String(minutes)} minute(s).`,
    };
  }
  const verified = verifySecondFactor(record, code, now, deps);
  if (!isError(verified)) {
    return { ...verified, record: { ...verified.record, codeFailures: 0, codeLockedUntil: null } };
  }
  if (verified.code !== 'validation_failed') return verified;
  const next = afterCodeFailure(record, now);
  await deps.staff.saveStaff(
    {
      ...record,
      codeFailures: next.codeFailures,
      codeLockedUntil: next.codeLockedUntil,
      updatedAt: now,
    },
    next.locked
      ? platformAuditRecord(
          deps,
          actorOf(account),
          'staff.code.locked',
          { kind: 'account', id: account.id },
          { lockedUntil: next.codeLockedUntil, failures: MAX_CODE_FAILURES },
        )
      : null,
  );
  return verified;
}

async function openSession(
  own: AuthenticatedAccount,
  deps: StaffDeps,
): Promise<OpenedPlatformSession> {
  const now = deps.clock.now();
  const issued = deps.tokens.issue('platform');
  const session: PlatformSession = {
    id: deps.ids.uuid(),
    accountId: own.account.id,
    accountSessionId: own.session.id,
    createdAt: now,
    lastUsedAt: now,
    expiresAt: Math.min(now + PLATFORM_SESSION_TTL_MS, own.session.expiresAt),
    stepUpAt: now,
    revokedAt: null,
  };
  await deps.staff.createPlatformSession(session, issued.hash);
  return { token: issued.token, session };
}

/**
 * The staff member behind a platform cookie: valid only together with the browser's own Account
 * session it was opened in, while the member is active and enrolled. Touches `lastUsedAt`
 * sparsely (idle timeout).
 */
export async function authenticatePlatform(
  own: AuthenticatedAccount | null,
  token: string | undefined,
  deps: StaffDeps,
): Promise<StaffContext | null> {
  if (!own || own.impersonator !== null || !token) return null;
  if (deps.tokens.kindOf(token) !== 'platform') return null;
  const session = await deps.staff.findPlatformSessionByTokenHash(deps.tokens.hash(token));
  const now = deps.clock.now();
  if (!session || !isPlatformSessionActive(session, now)) return null;
  if (session.accountSessionId !== own.session.id || session.accountId !== own.account.id) {
    return null;
  }
  const record = await deps.staff.findStaff(own.account.id);
  if (!record || record.status !== 'active' || record.totpEnrolledAt === null) return null;
  let current = session;
  if (now - session.lastUsedAt >= PLATFORM_SESSION_TOUCH_MS) {
    await deps.staff.touchPlatformSession(session.id, { lastUsedAt: now });
    current = { ...session, lastUsedAt: now };
  }
  return { account: own.account, staff: publicStaff(record), session: current };
}

/** Capability check (and, for dangerous actions, a fresh second-factor confirmation). */
export function requirePlatform(
  ctx: StaffContext,
  capability: PlatformCapability,
  deps: Pick<StaffDeps, 'clock'>,
  options: { readonly stepUp?: boolean } = {},
): AppError | null {
  if (!hasPlatformCapability(ctx.staff, capability)) {
    return { code: 'forbidden', message: 'Not permitted for your platform role' };
  }
  if (options.stepUp && !isStepUpFresh(ctx.session, deps.clock.now())) {
    return {
      code: 'step_up_required',
      message: 'Confirm this action with a code from your authenticator app',
    };
  }
  return null;
}

/** Where the browser's own Account stands with the platform portal. */
export async function getPlatformMe(
  own: AuthenticatedAccount | null,
  platformToken: string | undefined,
  deps: StaffDeps,
  demos = false,
): Promise<PlatformMeResponse> {
  const configured = deps.secretBox !== null;
  if (!own || own.impersonator !== null) {
    return {
      next: 'sign_in',
      account: null,
      staff: null,
      bootstrap: false,
      session: null,
      configured,
      demos,
    };
  }
  const record = await deps.staff.findStaff(own.account.id);
  const bootstrap =
    record === null &&
    canBootstrap(own.account.email, deps.bootstrapAdmins, await deps.staff.countActiveOwners());
  const ctx = await authenticatePlatform(own, platformToken, deps);
  const enrolled = record?.status === 'active' && record.totpEnrolledAt !== null;
  const next: PlatformMeResponse['next'] = enrolled
    ? ctx
      ? 'ready'
      : 'verify'
    : record?.status === 'invited' || bootstrap
      ? 'enrol'
      : 'none';
  const staff = record ? publicStaff(record) : null;
  return {
    next,
    account: {
      id: own.account.id,
      email: own.account.email,
      displayName: own.account.displayName,
    },
    staff:
      record && staff
        ? {
            role: record.role,
            status: record.status,
            totpEnrolled: record.totpEnrolledAt !== null,
            capabilities: capabilitiesOf(staff),
            recoveryCodesLeft: record.recoveryCodeHashes.length,
          }
        : null,
    bootstrap,
    session: ctx
      ? {
          expiresAt: ctx.session.expiresAt,
          stepUpFresh: isStepUpFresh(ctx.session, deps.clock.now()),
        }
      : null,
    configured,
    demos,
  };
}

/**
 * Start (or restart) setting up the authenticator for an invited staff member, or for a
 * bootstrap-listed Account while no active Owner exists (it becomes an invited Owner).
 */
export async function startEnrolment(
  own: AuthenticatedAccount | null,
  deps: StaffDeps,
): Promise<CommandResult<StartEnrolmentResponse>> {
  if (!own || own.impersonator !== null) {
    return appError('unauthenticated', 'Sign in first');
  }
  const box = deps.secretBox;
  if (!box) return appError('not_configured', 'Platform login is not configured');
  const now = deps.clock.now();
  let record = await deps.staff.findStaff(own.account.id);
  if (record && record.status !== 'invited') {
    return record.status === 'active'
      ? appError('invalid_transition', 'Two-factor sign-in is already set up')
      : appError('forbidden', NOT_STAFF);
  }
  if (!record) {
    const owners = await deps.staff.countActiveOwners();
    if (!canBootstrap(own.account.email, deps.bootstrapAdmins, owners)) {
      return appError('forbidden', NOT_STAFF);
    }
    record = {
      accountId: own.account.id,
      email: own.account.email,
      role: 'owner',
      status: 'invited',
      totpEnrolledAt: null,
      addedBy: null,
      createdAt: now,
      updatedAt: now,
      lastSignInAt: null,
      totpSecret: null,
      totpPendingSecret: null,
      totpLastStep: null,
      recoveryCodeHashes: [],
      codeFailures: 0,
      codeLockedUntil: null,
    };
  }
  const secret = deps.totp.generateSecret();
  await deps.staff.saveStaff(
    { ...record, totpPendingSecret: box.seal(secret), updatedAt: now },
    null,
  );
  return ok({ secret, otpauthUri: deps.totp.otpauthUri(secret, own.account.email) });
}

/**
 * Confirm the authenticator with its first code: the member becomes active, gets recovery codes
 * (shown once) and a platform session.
 */
export async function confirmEnrolment(
  own: AuthenticatedAccount | null,
  code: string,
  deps: StaffDeps,
): Promise<CommandResult<OpenedPlatformSession & { readonly recoveryCodes: readonly string[] }>> {
  if (!own || own.impersonator !== null) return appError('unauthenticated', 'Sign in first');
  const box = deps.secretBox;
  if (!box) return appError('not_configured', 'Platform login is not configured');
  const record = await deps.staff.findStaff(own.account.id);
  if (!record || record.status !== 'invited') return appError('forbidden', NOT_STAFF);
  const secret = record.totpPendingSecret === null ? null : box.open(record.totpPendingSecret);
  if (secret === null) return appError('invalid_transition', 'Start the set-up again');
  const digits = normalizeTotpCode(code);
  const now = deps.clock.now();
  const step = digits === null ? null : deps.totp.verify(secret, digits, now);
  if (step === null) return appError('validation_failed', BAD_CODE);
  const recovery = newRecoveryCodes(deps);
  const enrolled: StaffRecord = {
    ...record,
    status: 'active',
    totpSecret: record.totpPendingSecret,
    totpPendingSecret: null,
    totpEnrolledAt: now,
    totpLastStep: step,
    recoveryCodeHashes: recovery.hashes,
    updatedAt: now,
    lastSignInAt: now,
  };
  await deps.staff.saveStaff(
    enrolled,
    platformAuditRecord(
      deps,
      actorOf(own.account),
      'staff.enrol',
      { kind: 'account', id: own.account.id },
      { role: record.role, bootstrap: record.addedBy === null },
    ),
  );
  const opened = await openSession(own, deps);
  return ok({ ...opened, recoveryCodes: recovery.codes });
}

/** Open a platform session with a code (authenticator or recovery code). */
export async function signInPlatform(
  own: AuthenticatedAccount | null,
  code: string,
  deps: StaffDeps,
): Promise<CommandResult<OpenedPlatformSession>> {
  if (!own || own.impersonator !== null) return appError('unauthenticated', 'Sign in first');
  const record = await deps.staff.findStaff(own.account.id);
  if (!record || record.status !== 'active' || record.totpEnrolledAt === null) {
    return appError('forbidden', NOT_STAFF);
  }
  const now = deps.clock.now();
  const verified = await checkCode(record, code, now, own.account, deps);
  if (isError(verified)) return appError(verified.code, verified.message);
  await deps.staff.saveStaff(
    { ...verified.record, lastSignInAt: now, updatedAt: now },
    platformAuditRecord(
      deps,
      actorOf(own.account),
      'staff.signin',
      { kind: 'account', id: own.account.id },
      { method: verified.method, recoveryCodesLeft: verified.record.recoveryCodeHashes.length },
    ),
  );
  return ok(await openSession(own, deps));
}

/** Re-confirm the second factor inside a platform session (dangerous actions). */
export async function stepUpPlatform(
  ctx: StaffContext,
  code: string,
  deps: StaffDeps,
): Promise<CommandResult<null>> {
  const record = await deps.staff.findStaff(ctx.account.id);
  if (!record) return appError('forbidden', NOT_STAFF);
  const now = deps.clock.now();
  const verified = await checkCode(record, code, now, ctx.account, deps);
  if (isError(verified)) return appError(verified.code, verified.message);
  // ADR-0014 §8: a step-up authorises the dangerous actions of the next ten minutes; audited.
  const audit =
    verified.method === 'recovery_code'
      ? platformAuditRecord(
          deps,
          actorOf(ctx.account),
          'staff.recovery_code.used',
          { kind: 'account', id: ctx.account.id },
          { recoveryCodesLeft: verified.record.recoveryCodeHashes.length },
        )
      : platformAuditRecord(
          deps,
          actorOf(ctx.account),
          'staff.step_up',
          { kind: 'account', id: ctx.account.id },
          { method: 'totp' },
        );
  await deps.staff.saveStaff(verified.record, audit);
  await deps.staff.touchPlatformSession(ctx.session.id, { stepUpAt: now, lastUsedAt: now });
  return ok(null);
}

export async function endPlatformSession(ctx: StaffContext, deps: StaffDeps): Promise<void> {
  await deps.staff.revokePlatformSession(ctx.session.id, deps.clock.now());
}

/** Replace all recovery codes (step-up). The new codes are shown once. */
export async function regenerateRecoveryCodes(
  ctx: StaffContext,
  deps: StaffDeps,
): Promise<CommandResult<readonly string[]>> {
  const refused = requirePlatform(ctx, 'platform.read', deps, { stepUp: true });
  if (refused) return appError(refused.code, refused.message);
  const record = await deps.staff.findStaff(ctx.account.id);
  if (!record) return appError('forbidden', NOT_STAFF);
  const recovery = newRecoveryCodes(deps);
  await deps.staff.saveStaff(
    { ...record, recoveryCodeHashes: recovery.hashes, updatedAt: deps.clock.now() },
    platformAuditRecord(
      deps,
      actorOf(ctx.account),
      'staff.recovery_codes.regenerate',
      { kind: 'account', id: ctx.account.id },
      {},
    ),
  );
  return ok(recovery.codes);
}

// --- Staff management (Owner: platform.staff.manage) -------------------------------------------

export async function listStaff(
  ctx: StaffContext,
  deps: StaffDeps,
): Promise<CommandResult<StaffListResponse>> {
  const refused = requirePlatform(ctx, 'platform.staff.manage', deps);
  if (refused) return appError(refused.code, refused.message);
  const records = await deps.staff.listStaff();
  const emails = new Map(records.map((r) => [r.accountId as string, r.email]));
  const missing = records
    .map((r) => r.addedBy)
    .filter((id): id is AccountId => id !== null && !emails.has(id));
  for (const id of new Set(missing)) {
    const account = await deps.accounts.findAccountById(id);
    if (account) emails.set(id, account.email);
  }
  return ok({
    staff: records.map((r) => ({
      accountId: r.accountId,
      email: r.email,
      role: r.role,
      status: r.status,
      totpEnrolled: r.totpEnrolledAt !== null,
      addedByEmail: r.addedBy === null ? null : (emails.get(r.addedBy) ?? null),
      createdAt: r.createdAt,
      lastSignInAt: r.lastSignInAt,
    })),
  });
}

/**
 * Add a staff member by e-mail (the Account is created when it does not exist yet). They sign in
 * with a magic link and set up their authenticator on their first visit to the portal.
 */
export async function inviteStaff(
  ctx: StaffContext,
  input: { readonly email: string; readonly role: StaffRole },
  deps: StaffDeps,
): Promise<CommandResult<null>> {
  const refused = requirePlatform(ctx, 'platform.staff.manage', deps, { stepUp: true });
  if (refused) return appError(refused.code, refused.message);
  const email = normalizeEmail(input.email);
  if (email === null) return appError('validation_failed', 'Enter a valid e-mail address');
  const now = deps.clock.now();
  const account = await deps.staff.ensureAccount({
    id: AccountId(deps.ids.uuid()),
    email,
    displayName: null,
    createdAt: now,
    lastLoginAt: null,
  });
  if (await deps.staff.findStaff(account.id)) {
    return appError('validation_failed', 'This account is already platform staff');
  }
  await deps.staff.saveStaff(
    {
      accountId: account.id,
      email: account.email,
      role: input.role,
      status: 'invited',
      totpEnrolledAt: null,
      addedBy: ctx.account.id,
      createdAt: now,
      updatedAt: now,
      lastSignInAt: null,
      totpSecret: null,
      totpPendingSecret: null,
      totpLastStep: null,
      recoveryCodeHashes: [],
      codeFailures: 0,
      codeLockedUntil: null,
    },
    platformAuditRecord(
      deps,
      actorOf(ctx.account),
      'staff.invite',
      { kind: 'account', id: account.id },
      { email: account.email, role: input.role },
    ),
  );
  if (deps.publicUrl) {
    await deps.staff.enqueueEmail({
      id: deps.ids.uuid(),
      to: account.email,
      subject: 'You were added to KLOCKR platform staff',
      text: [
        `${ctx.account.email} added you to KLOCKR platform staff (role: ${input.role}).`,
        '',
        `Open ${deps.publicUrl}/platform, sign in with this address and set up two-factor`,
        'sign-in with an authenticator app.',
        '',
        'If you did not expect this, you can ignore this e-mail.',
      ].join('\n'),
      createdAt: now,
    });
  }
  return ok(null);
}

const CHANGE_ERRORS = {
  self: 'You cannot change your own staff access',
  last_owner: 'The platform needs at least one active Owner',
} as const;

async function targetOf(
  ctx: StaffContext,
  accountId: string,
  deps: StaffDeps,
): Promise<StaffRecord | AppError> {
  const refused = requirePlatform(ctx, 'platform.staff.manage', deps, { stepUp: true });
  if (refused) return refused;
  const record = await deps.staff.findStaff(AccountId(accountId));
  return record ?? { code: 'not_found', message: 'Staff member not found' };
}

async function checkChange(
  ctx: StaffContext,
  target: StaffRecord,
  nextRole: StaffRole,
  staysActive: boolean,
  deps: StaffDeps,
): Promise<AppError | null> {
  const error = checkStaffChange({
    actorId: ctx.account.id,
    target,
    nextRole,
    staysActive,
    activeOwners: await deps.staff.countActiveOwners(),
  });
  return error ? { code: 'validation_failed', message: CHANGE_ERRORS[error] } : null;
}

export async function changeStaffRole(
  ctx: StaffContext,
  accountId: string,
  role: StaffRole,
  deps: StaffDeps,
): Promise<CommandResult<null>> {
  const target = await targetOf(ctx, accountId, deps);
  if (isError(target)) return appError(target.code, target.message);
  if (target.role === role) return ok(null);
  const refused = await checkChange(ctx, target, role, target.status === 'active', deps);
  if (refused) return appError(refused.code, refused.message);
  await deps.staff.saveStaff(
    { ...target, role, updatedAt: deps.clock.now() },
    platformAuditRecord(
      deps,
      actorOf(ctx.account),
      'staff.role',
      { kind: 'account', id: target.accountId },
      { email: target.email, from: target.role, to: role },
    ),
  );
  return ok(null);
}

/** Suspend (ends platform sessions and impersonations at once) or reactivate a member. */
export async function setStaffSuspended(
  ctx: StaffContext,
  accountId: string,
  suspended: boolean,
  deps: StaffDeps,
): Promise<CommandResult<null>> {
  const target = await targetOf(ctx, accountId, deps);
  if (isError(target)) return appError(target.code, target.message);
  if ((target.status === 'suspended') === suspended) return ok(null);
  const refused = await checkChange(ctx, target, target.role, !suspended, deps);
  if (refused) return appError(refused.code, refused.message);
  const now = deps.clock.now();
  const status = suspended ? 'suspended' : target.totpEnrolledAt === null ? 'invited' : 'active';
  await deps.staff.saveStaff(
    { ...target, status, updatedAt: now },
    platformAuditRecord(
      deps,
      actorOf(ctx.account),
      suspended ? 'staff.suspend' : 'staff.reactivate',
      { kind: 'account', id: target.accountId },
      { email: target.email },
    ),
  );
  if (suspended) await deps.staff.revokeStaffAccess(target.accountId, now);
  return ok(null);
}

export async function removeStaff(
  ctx: StaffContext,
  accountId: string,
  deps: StaffDeps,
): Promise<CommandResult<null>> {
  const target = await targetOf(ctx, accountId, deps);
  if (isError(target)) return appError(target.code, target.message);
  const refused = await checkChange(ctx, target, target.role, false, deps);
  if (refused) return appError(refused.code, refused.message);
  const now = deps.clock.now();
  await deps.staff.removeStaff(
    target.accountId,
    now,
    platformAuditRecord(
      deps,
      actorOf(ctx.account),
      'staff.remove',
      { kind: 'account', id: target.accountId },
      { email: target.email, role: target.role },
    ),
  );
  return ok(null);
}

function resetRecord(target: StaffRecord, now: EpochMs): StaffRecord {
  return {
    ...target,
    status: target.status === 'suspended' ? 'suspended' : 'invited',
    totpSecret: null,
    totpPendingSecret: null,
    totpEnrolledAt: null,
    totpLastStep: null,
    recoveryCodeHashes: [],
    codeFailures: 0,
    codeLockedUntil: null,
    updatedAt: now,
  };
}

/** A member lost their authenticator: they set it up again on their next visit. */
export async function resetStaffSecondFactor(
  ctx: StaffContext,
  accountId: string,
  deps: StaffDeps,
): Promise<CommandResult<null>> {
  const target = await targetOf(ctx, accountId, deps);
  if (isError(target)) return appError(target.code, target.message);
  const refused = await checkChange(ctx, target, target.role, false, deps);
  if (refused) return appError(refused.code, refused.message);
  const now = deps.clock.now();
  await deps.staff.saveStaff(
    resetRecord(target, now),
    platformAuditRecord(
      deps,
      actorOf(ctx.account),
      'staff.reset_2fa',
      { kind: 'account', id: target.accountId },
      { email: target.email },
    ),
  );
  await deps.staff.revokeStaffAccess(target.accountId, now);
  return ok(null);
}

/**
 * Break-glass (ADR-0014 consequences): an operator with server access resets a staff member's
 * second factor from the command line, e.g. when every Owner lost their authenticator. Audited
 * as the system. No effect on a suspended member.
 */
export async function resetSecondFactorFromCli(
  email: string,
  deps: Pick<StaffDeps, 'staff' | 'accounts' | 'clock' | 'ids'>,
): Promise<'reset' | 'not_staff' | 'suspended'> {
  const normalized = normalizeEmail(email);
  const account = normalized === null ? null : await deps.accounts.findAccountByEmail(normalized);
  const target = account ? await deps.staff.findStaff(account.id) : null;
  if (!target) return 'not_staff';
  if (target.status === 'suspended') return 'suspended';
  const now = deps.clock.now();
  await deps.staff.saveStaff(
    resetRecord(target, now),
    platformAuditRecord(
      deps,
      { id: null, email: 'system:cli' },
      'staff.reset_2fa',
      { kind: 'account', id: target.accountId },
      { email: target.email, breakGlass: true },
    ),
  );
  await deps.staff.revokeStaffAccess(target.accountId, now);
  return 'reset';
}
