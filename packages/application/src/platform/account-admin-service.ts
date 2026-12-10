import type {
  AccountStatusFilter,
  ConfirmEmailChangeResponse,
  SupportAccountDetail,
  SupportAccountsResponse,
} from '@klockr/contracts';
import {
  AccountId,
  checkAccountAction,
  confirmEmailChangeRequest,
  EMAIL_CHANGE_TTL_MS,
  hasPlatformCapability,
  isAccountBlocked,
  isGrantActive,
  normalizeEmail,
  normalizeStaffReason,
  ok,
  type Account,
  type EmailChangeRequest,
  type PlatformCapability,
} from '@klockr/domain';
import { appError, type CommandResult } from '../errors';
import type { AccountAdminRepository, PlatformSupportRepository } from '../ports';
import { platformAuditRecord } from './platform-audit';
import { requirePlatform, type StaffContext, type StaffDeps } from './staff-service';

/**
 * V1.1 slice 11b (docs/V1_1_PLATFORM_ADMIN.md §5.2, §6): Accounts in the platform portal.
 * Reading is `platform.read`; signing an Account out everywhere is `platform.access.revoke`;
 * blocking and changing the e-mail address are `platform.account.manage` with a fresh second
 * factor. Every action needs a reason and lands in the platform audit trail. A block never stops
 * a running Show: Boards, Devices and role links keep working (D4).
 */

export interface AccountAdminDeps extends StaffDeps {
  readonly accountAdmin: AccountAdminRepository;
  readonly platform: PlatformSupportRepository;
}

export const ACCOUNT_PAGE_SIZE = 50;

type Refusal = ReturnType<typeof appError>;

function guard(
  ctx: StaffContext,
  capability: PlatformCapability,
  deps: AccountAdminDeps,
  stepUp = false,
): Refusal | null {
  const refused = requirePlatform(ctx, capability, deps, { stepUp });
  return refused ? appError(refused.code, refused.message) : null;
}

function audit(
  ctx: StaffContext,
  deps: AccountAdminDeps,
  action: string,
  target: Account,
  details: Record<string, unknown>,
) {
  return platformAuditRecord(
    deps,
    { id: ctx.account.id, email: ctx.account.email },
    action,
    { kind: 'account', id: target.id },
    { email: target.email, ...details },
  );
}

const REASON_ERROR = appError('validation_failed', 'State a reason (5–200 characters)');

async function findTarget(accountId: string, deps: AccountAdminDeps): Promise<Account | null> {
  return deps.accounts.findAccountById(AccountId(accountId));
}

/** Search/list Accounts (e-mail contains, or an exact id), 50 per page, newest first. */
export async function listAccounts(
  ctx: StaffContext,
  input: { readonly query: string; readonly status: AccountStatusFilter; readonly offset: number },
  deps: AccountAdminDeps,
): Promise<CommandResult<SupportAccountsResponse>> {
  const refused = guard(ctx, 'platform.read', deps);
  if (refused) return refused;
  const { rows, total } = await deps.accountAdmin.listAccounts({
    query: input.query.trim().toLowerCase(),
    status: input.status,
    limit: ACCOUNT_PAGE_SIZE,
    offset: input.offset,
  });
  const staff = new Set((await deps.staff.listStaff()).map((s) => s.accountId as string));
  return ok({
    accounts: rows.map((r) => ({ ...r, platformAdmin: staff.has(r.id) })),
    total,
  });
}

/** Everything support needs about one Account (never secrets). The view itself is audited. */
export async function getAccountDetail(
  ctx: StaffContext,
  accountId: string,
  deps: AccountAdminDeps,
): Promise<CommandResult<SupportAccountDetail>> {
  const refused = guard(ctx, 'platform.read', deps);
  if (refused) return refused;
  const account = await findTarget(accountId, deps);
  if (!account) return appError('not_found', 'Account not found');
  const now = deps.clock.now();
  const [staff, scopes, sessions, pending] = await Promise.all([
    deps.staff.findStaff(account.id),
    deps.accounts.listAccountScopes(account.id, now),
    deps.accountAdmin.listActiveSessions(account.id, now),
    deps.accountAdmin.findPendingEmailChange(account.id, now),
  ]);
  const owned = scopes.filter((s) => s.grant.role === 'owner');
  const credentials = (
    await Promise.all(
      owned.map(async (s) => {
        const grants = await deps.grants.listApiCredentials({
          showId: s.grant.showId,
          eventId: s.grant.eventId,
        });
        return grants.map((g) => ({
          id: g.id,
          label: g.label,
          scopeTitle: s.title,
          apiScopes: [...(g.apiScopes ?? [])],
          createdAt: g.createdAt,
          active: isGrantActive(g, now),
        }));
      }),
    )
  ).flat();
  await deps.platform.appendPlatformAudit(audit(ctx, deps, 'support.account.view', account, {}));
  const trail = await deps.accountAdmin.listPlatformAuditFor(
    { kind: 'account', id: account.id },
    50,
  );
  return ok({
    account: {
      id: account.id,
      email: account.email,
      displayName: account.displayName,
      createdAt: account.createdAt,
      lastLoginAt: account.lastLoginAt,
      blockedAt: account.blockedAt ?? null,
      blockedReason: account.blockedReason ?? null,
    },
    staff: staff ? { role: staff.role, status: staff.status } : null,
    scopes: scopes.map((s) => ({
      kind: s.kind,
      id: s.id,
      title: s.title,
      role: s.grant.role ?? 'viewer',
      eventName: s.event?.name ?? null,
    })),
    sessions: [...sessions],
    apiCredentials: credentials,
    pendingEmailChange: pending
      ? { newEmail: pending.newEmail, expiresAt: pending.expiresAt }
      : null,
    audit: trail.map((e) => ({ ...e, target: { ...e.target }, details: { ...e.details } })),
  });
}

async function publishSignedOut(account: Account, deps: AccountAdminDeps): Promise<void> {
  const occurredAt = deps.clock.now();
  try {
    await deps.events.publish({ type: 'account.signed_out', accountId: account.id, occurredAt });
    // Impersonations this Account started (staff) end with it.
    await deps.events.publish({
      type: 'impersonation.ended',
      adminAccountId: account.id,
      occurredAt,
    });
  } catch (error) {
    deps.onPublishError?.(error);
  }
}

/**
 * Restriction rules shared by sign-out-everywhere and block: never oneself; staff only by a staff
 * manager; never the last active Owner.
 */
async function checkTarget(
  ctx: StaffContext,
  target: Account,
  deps: AccountAdminDeps,
): Promise<Refusal | null> {
  const targetStaff = await deps.staff.findStaff(target.id);
  const error = checkAccountAction({
    actorId: ctx.account.id,
    target,
    targetStaff,
    actorManagesStaff: hasPlatformCapability(ctx.staff, 'platform.staff.manage'),
    activeOwners: targetStaff ? await deps.staff.countActiveOwners() : 0,
  });
  if (error === 'self')
    return appError('validation_failed', 'You cannot do this to your own account');
  if (error === 'staff_target') {
    return appError('forbidden', 'Only a platform Owner can restrict platform staff');
  }
  if (error === 'last_owner') {
    return appError('validation_failed', 'The platform needs at least one active Owner');
  }
  return null;
}

/** End every session of the Account in every browser (and the impersonations of it). */
export async function signOutEverywhere(
  ctx: StaffContext,
  input: { readonly accountId: string; readonly reason: string },
  deps: AccountAdminDeps,
): Promise<CommandResult<{ readonly sessions: number }>> {
  const refused = guard(ctx, 'platform.access.revoke', deps);
  if (refused) return refused;
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  const target = await findTarget(input.accountId, deps);
  if (!target) return appError('not_found', 'Account not found');
  const blocked = await checkTarget(ctx, target, deps);
  if (blocked) return blocked;
  const sessions = await deps.accountAdmin.endAllSessions(
    target.id,
    deps.clock.now(),
    audit(ctx, deps, 'account.sessions.revoke', target, { reason }),
  );
  await publishSignedOut(target, deps);
  return ok({ sessions });
}

/**
 * Block (D4): the Account cannot sign in, all its sessions end, and API credentials of Shows/Events
 * whose every owner is blocked stop authenticating. Its Shows/Events keep running.
 */
export async function blockAccount(
  ctx: StaffContext,
  input: { readonly accountId: string; readonly reason: string },
  deps: AccountAdminDeps,
): Promise<CommandResult<null>> {
  const refused = guard(ctx, 'platform.account.manage', deps, true);
  if (refused) return refused;
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  const target = await findTarget(input.accountId, deps);
  if (!target) return appError('not_found', 'Account not found');
  if (isAccountBlocked(target)) return ok(null);
  const blocked = await checkTarget(ctx, target, deps);
  if (blocked) return blocked;
  const now = deps.clock.now();
  const owned = (await deps.accounts.listAccountScopes(target.id, now)).filter(
    (s) => s.grant.role === 'owner',
  ).length;
  await deps.accountAdmin.setBlocked(
    target.id,
    { at: now, reason },
    audit(ctx, deps, 'account.block', target, { reason, ownedScopes: owned }),
  );
  await publishSignedOut(target, deps);
  return ok(null);
}

export async function unblockAccount(
  ctx: StaffContext,
  input: { readonly accountId: string; readonly reason: string },
  deps: AccountAdminDeps,
): Promise<CommandResult<null>> {
  const refused = guard(ctx, 'platform.account.manage', deps, true);
  if (refused) return refused;
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  const target = await findTarget(input.accountId, deps);
  if (!target) return appError('not_found', 'Account not found');
  if (!isAccountBlocked(target)) return ok(null);
  await deps.accountAdmin.setBlocked(
    target.id,
    null,
    audit(ctx, deps, 'account.unblock', target, { reason }),
  );
  return ok(null);
}

/**
 * Change the sign-in address (§6): a link goes to the new address and only its confirmation
 * changes the Account; the old address is told afterwards. A newer request replaces an older one.
 */
export async function requestEmailChange(
  ctx: StaffContext,
  input: { readonly accountId: string; readonly email: string; readonly reason: string },
  deps: AccountAdminDeps,
): Promise<CommandResult<null>> {
  const refused = guard(ctx, 'platform.account.manage', deps, true);
  if (refused) return refused;
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  const newEmail = normalizeEmail(input.email);
  if (!newEmail) return appError('validation_failed', 'Enter a valid e-mail address');
  if (!deps.publicUrl) {
    return appError('not_configured', 'E-mail links are not configured on this server');
  }
  const target = await findTarget(input.accountId, deps);
  if (!target) return appError('not_found', 'Account not found');
  if (target.id === ctx.account.id) {
    return appError('validation_failed', 'You cannot do this to your own account');
  }
  if (isAccountBlocked(target)) {
    return appError('validation_failed', 'Unblock the account before changing its address');
  }
  if (newEmail === target.email) {
    return appError('validation_failed', 'This is already the address of the account');
  }
  if (await deps.accounts.findAccountByEmail(newEmail)) {
    return appError('validation_failed', 'Another account already uses this address');
  }
  const now = deps.clock.now();
  const issued = deps.tokens.issue('email');
  const request: EmailChangeRequest = {
    id: deps.ids.uuid(),
    accountId: target.id,
    newEmail,
    requestedBy: ctx.account.id,
    createdAt: now,
    expiresAt: now + EMAIL_CHANGE_TTL_MS,
    confirmedAt: null,
    cancelledAt: null,
  };
  const link = `${deps.publicUrl.replace(/\/+$/, '')}/account/email#token=${issued.token}`;
  await deps.accountAdmin.createEmailChange(
    request,
    issued.hash,
    {
      id: deps.ids.uuid(),
      to: newEmail,
      subject: 'Confirm your new KLOCKR sign-in address',
      text: [
        `KLOCKR support is changing the sign-in address of the account ${target.email} to this`,
        'address. Confirm it with this link:',
        '',
        link,
        '',
        'The link works once and expires in 24 hours. If you did not ask for this, ignore this',
        'e-mail: nothing changes without your confirmation.',
      ].join('\n'),
      createdAt: now,
    },
    audit(ctx, deps, 'account.email.change_requested', target, { newEmail, reason }),
  );
  return ok(null);
}

/** Confirm an address change with the link from the e-mail (no session needed). */
export async function confirmEmailChange(
  token: string,
  deps: AccountAdminDeps,
): Promise<CommandResult<ConfirmEmailChangeResponse>> {
  const invalid = appError('expired', 'This confirmation link is invalid or has expired');
  if (deps.tokens.kindOf(token) !== 'email') return invalid;
  const request = await deps.accountAdmin.findEmailChangeByTokenHash(deps.tokens.hash(token));
  if (!request) return invalid;
  const now = deps.clock.now();
  const confirmed = confirmEmailChangeRequest(request, now);
  if (!confirmed.ok) {
    return appError(
      'expired',
      confirmed.error === 'used'
        ? 'This confirmation link was already used or replaced'
        : 'This confirmation link has expired',
    );
  }
  const account = await deps.accounts.findAccountById(request.accountId);
  if (!account || isAccountBlocked(account)) return invalid;
  const requester = request.requestedBy
    ? await deps.accounts.findAccountById(request.requestedBy)
    : null;
  const completed = await deps.accountAdmin.completeEmailChange(
    confirmed.value,
    {
      id: deps.ids.uuid(),
      to: account.email,
      subject: 'Your KLOCKR sign-in address was changed',
      text: [
        `The sign-in address of your KLOCKR account changed from ${account.email} to`,
        `${request.newEmail}. From now on, sign in with the new address.`,
        '',
        'If you did not expect this, contact KLOCKR support.',
      ].join('\n'),
      createdAt: now,
    },
    platformAuditRecord(
      deps,
      { id: request.requestedBy, email: requester?.email ?? 'unknown' },
      'account.email.changed',
      { kind: 'account', id: account.id },
      { from: account.email, to: request.newEmail },
    ),
  );
  if (!completed.ok) return appError(completed.error.code, completed.error.message);
  return ok({ email: completed.value.email });
}
