import type {
  PlatformAccessQuery,
  PlatformAccessResponse,
  PlatformScopeDetail,
  PlatformScopesQuery,
  PlatformScopesResponse,
} from '@klockr/contracts';
import {
  AccountId,
  checkOwnershipTransfer,
  checkScopeDeletion,
  DeviceId,
  EventId,
  GrantId,
  isGrantActive,
  normalizeEmail,
  normalizeStaffReason,
  ok,
  purgeAt,
  ShowId,
  type PlatformCapability,
  type ScopeKind,
} from '@klockr/domain';
import type { Actor } from '../command';
import { appError, type CommandResult } from '../errors';
import { restoreMinExpiry, type LifecycleRepository } from '../lifecycle/lifecycle-service';
import type {
  AccessType,
  AuditRecord,
  OutgoingEmail,
  PlatformSupportRepository,
  ScopeAdminRepository,
  ScopeRefRow,
  ScopeRow,
} from '../ports';
import { actorRef } from '../queue/mutate';
import { platformAuditRecord } from './platform-audit';
import { requirePlatform, type StaffContext, type StaffDeps } from './staff-service';

/**
 * V1.1 slice 11c (docs/V1_1_PLATFORM_ADMIN.md §5.3–5.4, §6): Shows and Events in the platform
 * portal. Reading is `platform.read`; revoking access `platform.access.revoke`; soft delete and
 * restore `platform.lifecycle`; ownership transfer `platform.ownership.transfer`. Destructive
 * actions need a fresh second factor; every action a reason and an audit record. A soft delete
 * closes the scope's open connections; nothing else ever stops a running Show.
 */

export interface ScopeAdminDeps extends StaffDeps {
  readonly scopeAdmin: ScopeAdminRepository;
  readonly platform: PlatformSupportRepository;
  readonly lifecycle: LifecycleRepository;
}

export const SCOPE_PAGE_SIZE = 50;

type Refusal = ReturnType<typeof appError>;

function guard(
  ctx: StaffContext,
  capability: PlatformCapability,
  deps: ScopeAdminDeps,
  stepUp = false,
): Refusal | null {
  const refused = requirePlatform(ctx, capability, deps, { stepUp });
  return refused ? appError(refused.code, refused.message) : null;
}

const REASON_ERROR = appError('validation_failed', 'State a reason (5–200 characters)');

function staffAudit(
  ctx: StaffContext,
  deps: ScopeAdminDeps,
  action: string,
  target: { readonly kind: string; readonly id: string },
  details: Record<string, unknown>,
) {
  return platformAuditRecord(
    deps,
    { id: ctx.account.id, email: ctx.account.email },
    action,
    target,
    details,
  );
}

/** The scope's own audit record of a staff action (actor `platform_admin`). */
function scopedAudit(
  ctx: StaffContext,
  deps: ScopeAdminDeps,
  scope: ScopeRefRow,
  action: string,
  resource: { readonly kind: string; readonly id: string },
  details: Record<string, unknown>,
): AuditRecord {
  const actor: Actor = { kind: 'platform_admin', id: ctx.account.id };
  return {
    id: deps.ids.uuid(),
    ...ownerScope(scope),
    at: deps.clock.now(),
    actor: actorRef(actor),
    action,
    resource,
    details,
  };
}

async function publish(deps: ScopeAdminDeps, event: Parameters<StaffDeps['events']['publish']>[0]) {
  try {
    await deps.events.publish(event);
  } catch (error) {
    deps.onPublishError?.(error);
  }
}

const ownerScope = (ref: ScopeRefRow) => ({
  showId: ref.kind === 'show' ? ShowId(ref.id) : null,
  eventId: ref.kind === 'event' ? EventId(ref.id) : null,
});

const scopeDto = (r: ScopeRow) => ({ ...r, owners: [...r.owners] });

/** Search Shows and Events (title/name, id or owner e-mail), 50 per page, newest first. */
export async function listScopes(
  ctx: StaffContext,
  query: PlatformScopesQuery,
  deps: ScopeAdminDeps,
): Promise<CommandResult<PlatformScopesResponse>> {
  const refused = guard(ctx, 'platform.read', deps);
  if (refused) return refused;
  const { rows, total } = await deps.scopeAdmin.listScopes({
    query: query.query.trim().toLowerCase(),
    kind: query.kind,
    state: query.state,
    limit: SCOPE_PAGE_SIZE,
    offset: query.offset,
  });
  return ok({ scopes: rows.map(scopeDto), total });
}

/** One Show or Event with its live impact, Devices, grants and audit. The view is audited. */
export async function getScopeDetail(
  ctx: StaffContext,
  ref: { readonly kind: ScopeKind; readonly id: string },
  deps: ScopeAdminDeps,
): Promise<CommandResult<PlatformScopeDetail>> {
  const refused = guard(ctx, 'platform.read', deps);
  if (refused) return refused;
  const scope = await deps.scopeAdmin.findScope(ref.kind, ref.id);
  if (!scope) return appError('not_found', 'Not found');
  const now = deps.clock.now();
  const [devices, grants, trail] = await Promise.all([
    deps.scopeAdmin.listScopeDevices(ref.kind, ref.id),
    deps.scopeAdmin.listScopeGrants(ref.kind, ref.id),
    deps.scopeAdmin.listScopeAudit(ref.kind, ref.id, 30),
  ]);
  await deps.platform.appendPlatformAudit(
    staffAudit(ctx, deps, 'support.scope.view', { kind: ref.kind, id: ref.id }, {}),
  );
  const { queues, items, boards, rooms, runningTimers, shows, ...row } = scope;
  return ok({
    scope: scopeDto(row),
    counts: { queues, items, boards, rooms, runningTimers },
    shows: shows.map((s) => ({ ...s })),
    devices: devices.map((d) => ({
      ...d,
      online: d.revokedAt === null && deps.presence.isConnected(d.id),
    })),
    grants: grants.map(({ grant, accountEmail }) => ({
      id: grant.id,
      kind: grant.kind,
      scope: grant.showId !== null ? ('show' as const) : ('event' as const),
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
    audit: trail.map((e) => ({
      id: e.id,
      at: e.at,
      actor: e.actor,
      action: e.action,
      resource: e.resource,
      details: { ...e.details },
    })),
    purgeAt: scope.deletedAt === null ? null : purgeAt(scope.deletedAt),
  });
}

/**
 * Soft-delete a standalone Show or an Event with its Shows (§5.3): unreachable at once (open
 * connections close), restorable for 30 days, then purged by the worker.
 */
export async function softDeleteScope(
  ctx: StaffContext,
  input: { readonly kind: ScopeKind; readonly id: string; readonly reason: string },
  deps: ScopeAdminDeps,
): Promise<CommandResult<null>> {
  const refused = guard(ctx, 'platform.lifecycle', deps, true);
  if (refused) return refused;
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  const scope = await deps.scopeAdmin.findScope(input.kind, input.id);
  if (!scope) return appError('not_found', 'Not found');
  const error = checkScopeDeletion(scope);
  if (error === 'already_deleted') return ok(null);
  if (error === 'in_event') {
    return appError('validation_failed', 'This Show is part of an Event: delete the Event');
  }
  const effect = await deps.scopeAdmin.softDeleteScope(
    { kind: input.kind, id: input.id },
    deps.clock.now(),
    staffAudit(
      ctx,
      deps,
      'support.scope.delete',
      { kind: input.kind, id: input.id },
      { title: scope.title, ownership: scope.ownership, owners: scope.owners, reason },
    ),
  );
  if (!effect) return ok(null);
  await publish(deps, { type: 'scopes.deleted', effect, occurredAt: deps.clock.now() });
  return ok(null);
}

/** Undo a soft delete (cleanup or staff) within the retention period. */
export async function restoreScope(
  ctx: StaffContext,
  input: { readonly kind: ScopeKind; readonly id: string; readonly reason: string },
  deps: ScopeAdminDeps,
): Promise<CommandResult<null>> {
  const refused = guard(ctx, 'platform.lifecycle', deps);
  if (refused) return refused;
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  const scope = await deps.scopeAdmin.findScope(input.kind, input.id);
  if (!scope) return appError('not_found', 'Not found');
  if (scope.deletedAt === null) return ok(null);
  if (input.kind === 'show' && scope.eventId !== null) {
    return appError('validation_failed', 'This Show was deleted with its Event: restore the Event');
  }
  const now = deps.clock.now();
  const restored = await deps.scopeAdmin.restoreScope(
    { kind: input.kind, id: input.id },
    now,
    restoreMinExpiry(now),
    staffAudit(
      ctx,
      deps,
      'support.lifecycle.restore',
      { kind: input.kind, id: input.id },
      { title: scope.title, reason, deletedAt: scope.deletedAt },
    ),
  );
  if (!restored) return appError('not_found', 'Already purged');
  return ok(null);
}

const TRANSFER_ERRORS = {
  anonymous: 'An anonymous Show/Event has no owner account: it must be claimed first',
  not_owner: 'That account is not an owner of this Show/Event',
  same_account: 'Choose another account than the current owner',
  target_unavailable: 'The new owner account is blocked or deleted',
} as const;

/**
 * Move a saved Show/Event from one owner to another existing Account (§6, D6). The previous
 * owner stays as Master or loses access; both are told by e-mail; audited on the scope and the
 * platform.
 */
export async function transferOwnership(
  ctx: StaffContext,
  input: {
    readonly kind: ScopeKind;
    readonly id: string;
    readonly fromAccountId: string;
    readonly toEmail: string;
    readonly previousOwner: 'master' | 'remove';
    readonly reason: string;
  },
  deps: ScopeAdminDeps,
): Promise<CommandResult<null>> {
  const refused = guard(ctx, 'platform.ownership.transfer', deps, true);
  if (refused) return refused;
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  const scope = await deps.scopeAdmin.findScope(input.kind, input.id);
  if (!scope || scope.deletedAt !== null) return appError('not_found', 'Not found');
  const toEmail = normalizeEmail(input.toEmail);
  const to = toEmail ? await deps.accounts.findAccountByEmail(toEmail) : null;
  if (!to) return appError('validation_failed', 'No account uses this address');
  const from = await deps.accounts.findAccountById(AccountId(input.fromAccountId));
  const owners = await deps.scopeAdmin.listOwners(input.kind, input.id);
  const fromGrant = owners.find((o) => o.accountId === input.fromAccountId);
  const error = checkOwnershipTransfer({
    ownership: scope.ownership,
    fromIsOwner: fromGrant !== undefined && from !== null,
    from: AccountId(input.fromAccountId),
    to,
  });
  if (error) return appError('validation_failed', TRANSFER_ERRORS[error]);
  if (!fromGrant || !from) return appError('validation_failed', TRANSFER_ERRORS.not_owner);
  const ref = { kind: input.kind, id: input.id };
  const now = deps.clock.now();
  const label = input.kind === 'show' ? 'Show' : 'Event';
  const emails: OutgoingEmail[] = [
    {
      id: deps.ids.uuid(),
      to: to.email,
      subject: `You are now the owner of "${scope.title}" on KLOCKR`,
      text: [
        `KLOCKR support moved the ${label} "${scope.title}" to your account (previous owner:`,
        `${from.email}). You find it in your KLOCKR account after signing in.`,
      ].join('\n'),
      createdAt: now,
    },
    {
      id: deps.ids.uuid(),
      to: from.email,
      subject: `"${scope.title}" was moved to another KLOCKR account`,
      text: [
        `KLOCKR support moved the ${label} "${scope.title}" to ${to.email}.`,
        input.previousOwner === 'master'
          ? 'You keep access as Master.'
          : 'You no longer have access to it.',
        '',
        'If you did not expect this, contact KLOCKR support.',
      ].join('\n'),
      createdAt: now,
    },
  ];
  const details = {
    title: scope.title,
    from: from.email,
    to: to.email,
    previousOwner: input.previousOwner,
    reason,
  };
  const done = await deps.scopeAdmin.transferOwnership({
    scope: ref,
    fromGrantId: fromGrant.grantId,
    to: to.id,
    ownerGrantId: GrantId(deps.ids.uuid()),
    masterGrant:
      input.previousOwner === 'master'
        ? { id: GrantId(deps.ids.uuid()), accountId: from.id }
        : null,
    at: now,
    emails,
    scoped: scopedAudit(ctx, deps, ref, 'support.ownership.transfer', ref, details),
    audit: staffAudit(ctx, deps, 'support.ownership.transfer', ref, details),
  });
  if (!done) return appError('revision_conflict', 'The owners changed meanwhile; reload');
  await publish(deps, { type: 'access.changed', accountIds: [from.id, to.id], occurredAt: now });
  return ok(null);
}

/** Revoke every active credential of one type on a scope (a leaked set of links, say). */
export async function revokeAllAccess(
  ctx: StaffContext,
  input: {
    readonly kind: ScopeKind;
    readonly id: string;
    readonly type: AccessType;
    readonly reason: string;
  },
  deps: ScopeAdminDeps,
): Promise<CommandResult<{ readonly revoked: number }>> {
  const refused = guard(ctx, 'platform.access.revoke', deps);
  if (refused) return refused;
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  const scope = await deps.scopeAdmin.findScope(input.kind, input.id);
  if (!scope) return appError('not_found', 'Not found');
  const ref = { kind: input.kind, id: input.id };
  const details = { title: scope.title, type: input.type, reason };
  const now = deps.clock.now();
  const revoked = await deps.scopeAdmin.revokeAll({
    scope: ref,
    type: input.type,
    at: now,
    scoped: scopedAudit(ctx, deps, ref, 'support.access.revoke_all', ref, details),
    audit: staffAudit(ctx, deps, 'support.access.revoke_all', ref, details),
  });
  for (const grantId of revoked.grantIds) {
    await publish(deps, { type: 'access.revoked', grantId, occurredAt: now });
  }
  if (revoked.accountIds.length > 0) {
    await publish(deps, {
      type: 'access.changed',
      accountIds: revoked.accountIds,
      occurredAt: now,
    });
  }
  if (revoked.deviceIds.length > 0) {
    await publish(deps, {
      type: 'devices.changed',
      scope: ownerScope(ref),
      deviceIds: revoked.deviceIds,
      revoked: true,
      occurredAt: now,
    });
  }
  return ok({ revoked: revoked.grantIds.length + revoked.deviceIds.length });
}

/** Revoke one Device (its display disconnects at once). */
export async function revokeDeviceAsSupport(
  ctx: StaffContext,
  input: { readonly deviceId: string; readonly reason: string },
  deps: ScopeAdminDeps,
): Promise<CommandResult<null>> {
  const refused = guard(ctx, 'platform.access.revoke', deps);
  if (refused) return refused;
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  const id = DeviceId(input.deviceId);
  const done = await deps.scopeAdmin.revokeDevice(
    id,
    deps.clock.now(),
    staffAudit(ctx, deps, 'support.device.revoke', { kind: 'device', id }, { reason }),
  );
  if (!done) return ok(null);
  await publish(deps, {
    type: 'devices.changed',
    scope: ownerScope(done.scope),
    deviceIds: [id],
    revoked: true,
    occurredAt: deps.clock.now(),
  });
  return ok(null);
}

/** The platform-wide view of every credential family (§5.4), 50 per page. */
export async function listAccess(
  ctx: StaffContext,
  query: PlatformAccessQuery,
  deps: ScopeAdminDeps,
): Promise<CommandResult<PlatformAccessResponse>> {
  const refused = guard(ctx, 'platform.read', deps);
  if (refused) return refused;
  const now = deps.clock.now();
  const { rows, total } = await deps.scopeAdmin.listAccess(
    {
      type: query.type,
      status: query.status,
      query: query.query.trim().toLowerCase(),
      limit: SCOPE_PAGE_SIZE,
      offset: query.offset,
    },
    now,
  );
  return ok({
    rows: rows.map((r) => ({
      ...r,
      scope: { ...r.scope },
      active: r.revokedAt === null && (r.expiresAt === null || r.expiresAt > now),
    })),
    total,
  });
}
