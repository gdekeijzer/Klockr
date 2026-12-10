import type {
  SystemHealthDto,
  LifecycleQueueResponse,
  PlatformAuditResponse,
  PlatformOverviewDto,
  StartImpersonationResponse,
  SupportGrantDto,
  SupportShowDetail,
  SupportShowsResponse,
} from '@klockr/contracts';
import {
  AccountId,
  checkImpersonation,
  GrantId,
  IMPERSONATION_TTL_MS,
  canAccountSignIn,
  isGrantActive,
  lifecycleState,
  ok,
  purgeAt,
  ShowId,
  type Account,
  type AccountSession,
  type PlatformCapability,
} from '@klockr/domain';
import type { AuthenticatedAccount } from '../account/account-service';
import type { Actor } from '../command';
import { appError, type CommandResult } from '../errors';
import {
  restoreMinExpiry,
  type LifecycleRepository,
  type LifecycleScopeKind,
} from '../lifecycle/lifecycle-service';
import type {
  AccountAdminRepository,
  AuditRecord,
  ScopeAdminRepository,
  PlatformSupportRepository,
  SupportShowRow,
} from '../ports';
import { actorRef } from '../queue/mutate';
import { platformAuditRecord } from './platform-audit';
import { requirePlatform, type StaffContext, type StaffDeps } from './staff-service';

/**
 * M6 platform support (docs/ADMIN_PORTAL.md, ADR-0012 §10). Least privilege: read-only
 * inspection first; revoking compromised access and impersonating a user are explicit,
 * reasoned and audited. Platform Admin never becomes a Show/Event capability: the support
 * actor (`platform_admin`) holds no grants, and an impersonation acts with the target user's
 * own grants, attributed to the admin.
 */

export interface SupportDeps extends StaffDeps {
  readonly platform: PlatformSupportRepository;
  /** M7: anonymous lifecycle (cleanup queue, restore). */
  readonly lifecycle: LifecycleRepository;
  /** V1.1 slice 11b: account administration. */
  readonly accountAdmin: AccountAdminRepository;
  /** V1.1 slice 11c: Shows/Events administration and the access view. */
  readonly scopeAdmin: ScopeAdminRepository;
}

const LIST_LIMIT = 50;

/** Capability check as a CommandResult error, or null when allowed. */
function guard(
  ctx: StaffContext,
  capability: PlatformCapability,
  deps: SupportDeps,
): ReturnType<typeof appError> | null {
  const refused = requirePlatform(ctx, capability, deps);
  return refused ? appError(refused.code, refused.message) : null;
}

function platformAudit(
  deps: SupportDeps,
  admin: Account,
  action: string,
  target: { readonly kind: string; readonly id: string },
  details: Record<string, unknown>,
) {
  return platformAuditRecord(deps, { id: admin.id, email: admin.email }, action, target, details);
}

export async function getSupportOverview(
  ctx: StaffContext,
  deps: SupportDeps,
): Promise<CommandResult<PlatformOverviewDto>> {
  const refused = guard(ctx, 'platform.read', deps);
  if (refused) return refused;
  const o = await deps.platform.platformOverview(deps.clock.now());
  return ok({ ...o, activeGrants: { ...o.activeGrants } });
}

export async function searchSupportShows(
  ctx: StaffContext,
  query: string,
  deps: SupportDeps,
): Promise<CommandResult<SupportShowsResponse>> {
  const refused = guard(ctx, 'platform.read', deps);
  if (refused) return refused;
  return ok({ shows: [...(await deps.platform.searchShows(query.trim(), LIST_LIMIT))] });
}

/** Show metadata, its grants (never secrets) and its audit tail. The view itself is audited. */
export async function getSupportShow(
  ctx: StaffContext,
  showId: string,
  deps: SupportDeps,
): Promise<CommandResult<SupportShowDetail>> {
  const refused = guard(ctx, 'platform.read', deps);
  if (refused) return refused;
  const admin = ctx.account;
  const show = await deps.platform.findSupportShow(showId);
  if (!show) return appError('not_found', 'Show not found');
  const now = deps.clock.now();
  const grants = await deps.platform.listSupportGrants(show);
  const audit = await deps.audit.listAudit(ShowId(show.id), 30);
  await appendView(deps, admin, show);
  return ok({
    show,
    grants: grants.map(({ grant, accountEmail }): SupportGrantDto => ({
      id: grant.id,
      kind: grant.kind,
      scope: grant.showId !== null ? 'show' : 'event',
      label: grant.label,
      role: grant.role,
      apiScopes: grant.apiScopes ? [...grant.apiScopes] : null,
      accountId: grant.accountId,
      accountEmail,
      createdAt: grant.createdAt,
      expiresAt: grant.expiresAt,
      revokedAt: grant.revokedAt,
      active: isGrantActive(grant, now),
    })),
    audit: audit.map((e) => ({
      id: e.id,
      at: e.at,
      actor: e.actor,
      action: e.action,
      resource: e.resource,
      details: { ...e.details },
    })),
  });
}

async function appendView(deps: SupportDeps, admin: Account, show: SupportShowRow) {
  await deps.platform.appendPlatformAudit(
    platformAudit(deps, admin, 'support.show.view', { kind: 'show', id: show.id }, {}),
  );
}

/**
 * Revoke a compromised Board share, role link, member grant or API credential. Recorded in the
 * Show/Event audit trail (actor `platform_admin`) and in the platform audit trail; open
 * connections of the grant are closed.
 */
export async function revokeGrantAsSupport(
  ctx: StaffContext,
  grantId: string,
  reason: string,
  deps: SupportDeps,
): Promise<CommandResult<null>> {
  const refused = guard(ctx, 'platform.access.revoke', deps);
  if (refused) return refused;
  const admin = ctx.account;
  const grant = await deps.grants.findById(GrantId(grantId));
  if (!grant) return appError('not_found', 'Grant not found');
  if (grant.revokedAt !== null) return ok(null);
  const now = deps.clock.now();
  const actor: Actor = { kind: 'platform_admin', id: admin.id };
  const details = { grantKind: grant.kind, label: grant.label, reason: reason.trim() };
  const scoped: AuditRecord = {
    id: deps.ids.uuid(),
    showId: grant.showId,
    eventId: grant.eventId,
    at: now,
    actor: actorRef(actor),
    action: 'support.grant.revoke',
    resource: { kind: grant.kind, id: grant.id },
    details,
  };
  await deps.platform.revokeGrantAsSupport(
    grant.id,
    now,
    [scoped],
    platformAudit(deps, admin, 'support.grant.revoke', { kind: grant.kind, id: grant.id }, details),
  );
  try {
    await deps.events.publish({ type: 'access.revoked', grantId: grant.id, occurredAt: now });
  } catch (error) {
    deps.onPublishError?.(error);
  }
  return ok(null);
}

const IMPERSONATION_ERRORS = {
  self: ['validation_failed', 'You cannot impersonate yourself'],
  target_is_staff: ['forbidden', 'Platform staff cannot be impersonated'],
  reason_required: ['validation_failed', 'State a reason (5–200 characters)'],
} as const;

export interface StartedImpersonation extends StartImpersonationResponse {
  /** Session secret for the browser's separate support cookie. */
  readonly token: string;
}

/** Explicitly start acting as a user for one hour (the admin's own session stays intact). */
export async function startImpersonation(
  ctx: StaffContext,
  input: { readonly accountId: string; readonly reason: string },
  deps: SupportDeps,
): Promise<CommandResult<StartedImpersonation>> {
  const refused = guard(ctx, 'platform.impersonate', deps);
  if (refused) return refused;
  const admin = ctx.account;
  const target = await deps.accounts.findAccountById(AccountId(input.accountId));
  if (!target) return appError('not_found', 'Account not found');
  if (!canAccountSignIn(target)) {
    return appError('validation_failed', 'A blocked account cannot be impersonated');
  }
  const blocked = checkImpersonation({
    adminId: admin.id,
    target,
    targetIsStaff: (await deps.staff.findStaff(target.id)) !== null,
    reason: input.reason,
  });
  if (blocked) {
    const [code, message] = IMPERSONATION_ERRORS[blocked];
    return appError(code, message);
  }
  const now = deps.clock.now();
  const issued = deps.tokens.issue('session');
  const session: AccountSession = {
    id: deps.ids.uuid(),
    accountId: target.id,
    createdAt: now,
    expiresAt: now + IMPERSONATION_TTL_MS,
    revokedAt: null,
    impersonatedBy: admin.id,
  };
  await deps.accounts.createImpersonationSession(
    session,
    issued.hash,
    platformAudit(
      deps,
      admin,
      'support.impersonation.start',
      { kind: 'account', id: target.id },
      { targetEmail: target.email, reason: input.reason.trim(), expiresAt: session.expiresAt },
    ),
  );
  return ok({
    token: issued.token,
    account: { id: target.id, email: target.email, displayName: target.displayName },
    expiresAt: session.expiresAt,
  });
}

/**
 * End an impersonation explicitly (exit back to the admin's own context). Idempotent. Always
 * allowed for the staff member who started it (also after their access ended).
 */
export async function endImpersonation(
  admin: Account,
  impersonation: AuthenticatedAccount | null,
  deps: Pick<SupportDeps, 'accounts' | 'ids' | 'clock' | 'events' | 'onPublishError'>,
): Promise<CommandResult<null>> {
  if (impersonation?.impersonator?.id !== admin.id) return ok(null);
  const now = deps.clock.now();
  await deps.accounts.endImpersonationSession(
    impersonation.session.id,
    now,
    platformAuditRecord(
      deps,
      { id: admin.id, email: admin.email },
      'support.impersonation.end',
      { kind: 'account', id: impersonation.account.id },
      { targetEmail: impersonation.account.email, startedAt: impersonation.session.createdAt },
    ),
  );
  try {
    await deps.events.publish({
      type: 'impersonation.ended',
      adminAccountId: admin.id,
      occurredAt: now,
    });
  } catch (error) {
    deps.onPublishError?.(error);
  }
  return ok(null);
}

export async function listPlatformAudit(
  ctx: StaffContext,
  deps: SupportDeps,
): Promise<CommandResult<PlatformAuditResponse>> {
  const refused = guard(ctx, 'platform.read', deps);
  if (refused) return refused;
  const events = await deps.platform.listPlatformAudit(100);
  return ok({
    events: events.map((e) => ({ ...e, target: { ...e.target }, details: { ...e.details } })),
  });
}

/**
 * M7: the anonymous cleanup queue — anonymous Shows/Events near or past expiry and soft-deleted
 * ones (with their purge date). Read-only.
 */
export async function getLifecycleQueue(
  ctx: StaffContext,
  deps: SupportDeps,
): Promise<CommandResult<LifecycleQueueResponse>> {
  const refused = guard(ctx, 'platform.read', deps);
  if (refused) return refused;
  const now = deps.clock.now();
  const rows = await deps.lifecycle.listLifecycleQueue(now, 200);
  return ok({
    now,
    scopes: rows.map((r) => ({
      ...r,
      state: lifecycleState(
        {
          ownership: 'anonymous',
          expiresAt: r.expiresAt,
          lastActiveAt: r.lastActiveAt,
          deletedAt: r.deletedAt,
        },
        now,
      ),
      purgeAt: r.deletedAt === null ? null : purgeAt(r.deletedAt),
    })),
  });
}

/**
 * M7: undo a soft delete by the anonymous cleanup (within the retention period). Explicit,
 * reasoned and audited; the scope gets fresh activity (a restored Show also a fresh lifetime).
 */
export async function restoreScopeAsSupport(
  ctx: StaffContext,
  input: { readonly kind: LifecycleScopeKind; readonly id: string; readonly reason: string },
  deps: SupportDeps,
): Promise<CommandResult<null>> {
  const refused = guard(ctx, 'platform.lifecycle', deps);
  if (refused) return refused;
  const admin = ctx.account;
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 200) {
    return appError('validation_failed', 'State a reason (5–200 characters)');
  }
  const scope = await deps.lifecycle.findLifecycleScope(input.kind, input.id);
  if (!scope) return appError('not_found', 'Not found');
  if (scope.deletedAt === null) return ok(null);
  const now = deps.clock.now();
  const restored = await deps.lifecycle.restore(
    { kind: input.kind, id: input.id },
    now,
    restoreMinExpiry(now),
    platformAudit(
      deps,
      admin,
      'support.lifecycle.restore',
      { kind: input.kind, id: input.id },
      { title: scope.title, reason, deletedAt: scope.deletedAt },
    ),
  );
  if (!restored) return appError('not_found', 'Already purged');
  return ok(null);
}

/** A worker whose last job cycle is older than this is reported as stale. */
export const WORKER_STALE_MS = 3 * 60 * 1000;

/**
 * M7 observability: system health for Platform Admins — the server's own counters (passed in by
 * the server, which owns them) plus the worker heartbeat from the database.
 */
export async function getSystemHealth(
  ctx: StaffContext,
  server: Pick<SystemHealthDto, 'server' | 'realtime' | 'commands'>,
  deps: SupportDeps,
): Promise<CommandResult<SystemHealthDto>> {
  const refused = guard(ctx, 'platform.read', deps);
  if (refused) return refused;
  const now = deps.clock.now();
  const beat = await deps.platform.latestWorkerHeartbeat();
  const warnings: SystemHealthDto['warnings'] = [];
  if (deps.bootstrapAdmins.length > 0 && (await deps.staff.countActiveOwners()) > 0) {
    warnings.push('bootstrap_list_set');
  }
  if (!deps.secretBox) warnings.push('secret_key_missing');
  // V1.1 slice 11e: links in e-mails need the public origin; behind HTTPS (ACC/PRD) mail that
  // is only logged or not sent at all means nobody receives sign-in links.
  if (!deps.publicUrl) warnings.push('public_url_missing');
  if (
    beat?.mailTransport &&
    beat.mailTransport !== 'smtp' &&
    deps.publicUrl?.startsWith('https://') === true
  ) {
    warnings.push('mail_not_sent');
  }
  return ok({
    now,
    ...server,
    warnings,
    worker: beat
      ? {
          version: beat.version,
          startedAt: beat.startedAt,
          beatAt: beat.beatAt,
          status: now - beat.beatAt <= WORKER_STALE_MS ? 'ok' : 'stale',
          lastCycle: beat.lastCycle.map((c) => ({ ...c })),
        }
      : null,
  });
}
