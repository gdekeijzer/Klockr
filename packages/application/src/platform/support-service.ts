import type {
  SystemHealthDto,
  LifecycleQueueResponse,
  PlatformAuditResponse,
  PlatformOverviewDto,
  StartImpersonationResponse,
  SupportAccountsResponse,
  SupportGrantDto,
  SupportShowDetail,
  SupportShowsResponse,
} from '@klockr/contracts';
import {
  AccountId,
  checkImpersonation,
  GrantId,
  IMPERSONATION_TTL_MS,
  isGrantActive,
  isPlatformAdmin,
  lifecycleState,
  ok,
  purgeAt,
  ShowId,
  type Account,
  type AccountSession,
  type PlatformAuditRecord,
} from '@klockr/domain';
import type { AccountDeps, AuthenticatedAccount } from '../account/account-service';
import type { Actor } from '../command';
import { appError, type CommandResult } from '../errors';
import {
  restoreMinExpiry,
  type LifecycleRepository,
  type LifecycleScopeKind,
} from '../lifecycle/lifecycle-service';
import type { AuditRecord, PlatformSupportRepository, SupportShowRow } from '../ports';
import { actorRef } from '../queue/mutate';

/**
 * M6 platform support (docs/ADMIN_PORTAL.md, ADR-0012 §10). Least privilege: read-only
 * inspection first; revoking compromised access and impersonating a user are explicit,
 * reasoned and audited. Platform Admin never becomes a Show/Event capability: the support
 * actor (`platform_admin`) holds no grants, and an impersonation acts with the target user's
 * own grants, attributed to the admin.
 */

export interface SupportDeps extends AccountDeps {
  readonly platform: PlatformSupportRepository;
  /** M7: anonymous lifecycle (cleanup queue, restore). */
  readonly lifecycle: LifecycleRepository;
}

const LIST_LIMIT = 50;

/**
 * The Platform Admin behind a request: the browser's OWN session (never an impersonation
 * session) whose e-mail is configured as Platform Admin. Null otherwise.
 */
export function platformAdminOf(
  own: AuthenticatedAccount | null,
  deps: Pick<AccountDeps, 'platformAdmins'>,
): Account | null {
  if (!own || own.impersonator !== null) return null;
  return isPlatformAdmin(own.account, deps.platformAdmins ?? []) ? own.account : null;
}

function guard(admin: Account, deps: SupportDeps): boolean {
  return isPlatformAdmin(admin, deps.platformAdmins ?? []);
}

const FORBIDDEN = 'Platform support only';

function platformAudit(
  deps: SupportDeps,
  admin: Account,
  action: string,
  target: { readonly kind: string; readonly id: string },
  details: Record<string, unknown>,
): PlatformAuditRecord {
  return {
    id: deps.ids.uuid(),
    at: deps.clock.now(),
    adminAccountId: admin.id,
    adminEmail: admin.email,
    action,
    target,
    details,
  };
}

export async function getSupportOverview(
  admin: Account,
  deps: SupportDeps,
): Promise<CommandResult<PlatformOverviewDto>> {
  if (!guard(admin, deps)) return appError('forbidden', FORBIDDEN);
  const o = await deps.platform.platformOverview(deps.clock.now());
  return ok({ ...o, activeGrants: { ...o.activeGrants } });
}

export async function searchSupportAccounts(
  admin: Account,
  query: string,
  deps: SupportDeps,
): Promise<CommandResult<SupportAccountsResponse>> {
  if (!guard(admin, deps)) return appError('forbidden', FORBIDDEN);
  const rows = await deps.platform.searchAccounts(query.trim().toLowerCase(), LIST_LIMIT);
  const admins = deps.platformAdmins ?? [];
  return ok({
    accounts: rows.map((r) => ({ ...r, platformAdmin: isPlatformAdmin(r, admins) })),
  });
}

export async function searchSupportShows(
  admin: Account,
  query: string,
  deps: SupportDeps,
): Promise<CommandResult<SupportShowsResponse>> {
  if (!guard(admin, deps)) return appError('forbidden', FORBIDDEN);
  return ok({ shows: [...(await deps.platform.searchShows(query.trim(), LIST_LIMIT))] });
}

/** Show metadata, its grants (never secrets) and its audit tail. The view itself is audited. */
export async function getSupportShow(
  admin: Account,
  showId: string,
  deps: SupportDeps,
): Promise<CommandResult<SupportShowDetail>> {
  if (!guard(admin, deps)) return appError('forbidden', FORBIDDEN);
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
  admin: Account,
  grantId: string,
  reason: string,
  deps: SupportDeps,
): Promise<CommandResult<null>> {
  if (!guard(admin, deps)) return appError('forbidden', FORBIDDEN);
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
  not_platform_admin: ['forbidden', FORBIDDEN],
  self: ['validation_failed', 'You cannot impersonate yourself'],
  target_is_platform_admin: ['forbidden', 'Platform Admins cannot be impersonated'],
  reason_required: ['validation_failed', 'State a reason (5–200 characters)'],
} as const;

export interface StartedImpersonation extends StartImpersonationResponse {
  /** Session secret for the browser's separate support cookie. */
  readonly token: string;
}

/** Explicitly start acting as a user for one hour (the admin's own session stays intact). */
export async function startImpersonation(
  admin: Account,
  input: { readonly accountId: string; readonly reason: string },
  deps: SupportDeps,
): Promise<CommandResult<StartedImpersonation>> {
  if (!guard(admin, deps)) return appError('forbidden', FORBIDDEN);
  const target = await deps.accounts.findAccountById(AccountId(input.accountId));
  if (!target) return appError('not_found', 'Account not found');
  const refused = checkImpersonation({
    admin,
    target,
    reason: input.reason,
    admins: deps.platformAdmins ?? [],
  });
  if (refused) {
    const [code, message] = IMPERSONATION_ERRORS[refused];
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

/** End an impersonation explicitly (exit back to the admin's own context). Idempotent. */
export async function endImpersonation(
  admin: Account,
  impersonation: AuthenticatedAccount | null,
  deps: SupportDeps,
): Promise<CommandResult<null>> {
  if (!guard(admin, deps)) return appError('forbidden', FORBIDDEN);
  if (impersonation?.impersonator?.id !== admin.id) return ok(null);
  const now = deps.clock.now();
  await deps.accounts.endImpersonationSession(
    impersonation.session.id,
    now,
    platformAudit(
      deps,
      admin,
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
  admin: Account,
  deps: SupportDeps,
): Promise<CommandResult<PlatformAuditResponse>> {
  if (!guard(admin, deps)) return appError('forbidden', FORBIDDEN);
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
  admin: Account,
  deps: SupportDeps,
): Promise<CommandResult<LifecycleQueueResponse>> {
  if (!guard(admin, deps)) return appError('forbidden', FORBIDDEN);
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
  admin: Account,
  input: { readonly kind: LifecycleScopeKind; readonly id: string; readonly reason: string },
  deps: SupportDeps,
): Promise<CommandResult<null>> {
  if (!guard(admin, deps)) return appError('forbidden', FORBIDDEN);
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
  admin: Account,
  server: Pick<SystemHealthDto, 'server' | 'realtime' | 'commands'>,
  deps: SupportDeps,
): Promise<CommandResult<SystemHealthDto>> {
  if (!guard(admin, deps)) return appError('forbidden', FORBIDDEN);
  const now = deps.clock.now();
  const beat = await deps.platform.latestWorkerHeartbeat();
  return ok({
    now,
    ...server,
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
