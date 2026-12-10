import type {
  CreateRoleLinkResponse,
  MembersResponse,
  RoleLinkDto,
  RoleLinksResponse,
  ScopeRef,
} from '@klockr/contracts';
import {
  acceptInvitation,
  canAccountSignIn,
  AccountId,
  ACCOUNT_SESSION_TTL_MS,
  checkMemberChange,
  EventId,
  GrantId,
  INVITATION_TTL_MS,
  isInvitationPending,
  normalizeEmail,
  ok,
  ROLE_KEYS,
  ROLE_LINK_ROLES,
  roleLinkTtl,
  ShowId,
  type AccessGrant,
  type Account,
  type AccountSession,
  type EpochMs,
  type MemberInvitation,
  type Permission,
  type RoleKey,
} from '@klockr/domain';
import type { Actor, CommandContext } from '../command';
import { appError, type CommandResult } from '../errors';
import type { ApplicationEvent, AuditRecord, OwnerScope, ResourceRef } from '../ports';
import { actorRef } from '../queue/mutate';
import { authenticateToken } from '../auth/authenticate';
import { blockedAccountError, type AccountDeps } from './account-service';

/**
 * M6 collaboration (ADR-0012): members and invitations of a claimed Show/Event, and temporary
 * role links for live production staff. Every use case checks a capability on the scope; roles
 * are only permission bundles.
 */

const scopeResource = (scope: OwnerScope): ResourceRef =>
  scope.showId !== null
    ? { kind: 'show', id: scope.showId }
    : { kind: 'event', id: scope.eventId ?? '' };

const scopeRef = (scope: {
  readonly showId: ShowId | null;
  readonly eventId: EventId | null;
}): ScopeRef =>
  scope.showId !== null
    ? { kind: 'show', id: scope.showId }
    : { kind: 'event', id: scope.eventId ?? '' };

const normalizedScope = (scope: OwnerScope) => ({
  showId: scope.showId !== null ? ShowId(scope.showId) : null,
  eventId: scope.showId === null && scope.eventId !== null ? EventId(scope.eventId) : null,
});

const inScope = (
  grant: { readonly showId: ShowId | null; readonly eventId: EventId | null },
  scope: OwnerScope,
): boolean =>
  scope.showId !== null ? grant.showId === scope.showId : grant.eventId === scope.eventId;

async function permitted(
  deps: AccountDeps,
  actor: Actor,
  permission: Permission,
  scope: OwnerScope,
): Promise<boolean> {
  return deps.authorizer.can(actor, permission, scopeResource(scope));
}

async function publish(deps: AccountDeps, event: ApplicationEvent): Promise<void> {
  try {
    await deps.events.publish(event);
  } catch (error) {
    deps.onPublishError?.(error);
  }
}

function audit(
  deps: AccountDeps,
  scope: OwnerScope,
  at: EpochMs,
  actor: Actor,
  action: string,
  resource: { readonly kind: string; readonly id: string },
  details: Record<string, unknown>,
): AuditRecord {
  const s = normalizedScope(scope);
  return {
    id: deps.ids.uuid(),
    showId: s.showId,
    eventId: s.eventId,
    at,
    actor: actorRef(actor),
    action,
    resource,
    details,
  };
}

/** Display name of the scope for e-mails (Show title / Event name). */
async function scopeName(scope: OwnerScope, deps: AccountDeps): Promise<string | null> {
  if (scope.showId !== null) {
    return (await deps.shows.getShow(ShowId(scope.showId)))?.title ?? null;
  }
  if (scope.eventId !== null) {
    return (await deps.eventStore.loadEvent(EventId(scope.eventId)))?.event.name ?? null;
  }
  return null;
}

// --- Members ---------------------------------------------------------------------------------

export async function listMembers(
  scope: OwnerScope,
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<MembersResponse>> {
  if (!(await permitted(deps, context.actor, 'member.manage', scope))) {
    return appError('forbidden', 'Not permitted to manage members here');
  }
  const now = deps.clock.now();
  const [grants, invitations] = await Promise.all([
    deps.grants.listMemberGrants(scope),
    deps.invitations.listInvitations(scope),
  ]);
  const active = grants.filter((g) => g.revokedAt === null && g.accountId && g.role);
  const accounts = await Promise.all(
    active.map((g) => deps.accounts.findAccountById(AccountId(g.accountId ?? ''))),
  );
  const youId = context.actor.kind === 'user' ? context.actor.id : null;
  return ok({
    members: active
      .flatMap((g, i) => {
        const account = accounts[i];
        return account && g.role
          ? [
              {
                grantId: g.id,
                accountId: account.id,
                email: account.email,
                role: g.role,
                createdAt: g.createdAt,
                isYou: account.id === youId,
              },
            ]
          : [];
      })
      .sort(
        (a, b) =>
          ROLE_KEYS.indexOf(a.role) - ROLE_KEYS.indexOf(b.role) || a.email.localeCompare(b.email),
      ),
    invitations: invitations
      .filter((i) => isInvitationPending(i, now))
      .map((i) => ({
        id: i.id,
        email: i.email,
        role: i.role,
        createdAt: i.createdAt,
        expiresAt: i.expiresAt,
      })),
  });
}

/**
 * Invite an e-mail address with a role. A pending invitation for the same address is replaced
 * (re-sent). Inviting a current member is refused: change their role instead.
 */
export async function inviteMember(
  scope: OwnerScope,
  input: { readonly email: string; readonly role: RoleKey },
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<{ readonly invitationId: string }>> {
  if (
    context.actor.kind !== 'user' ||
    !(await permitted(deps, context.actor, 'member.manage', scope))
  ) {
    return appError('forbidden', 'Only an Owner of a saved Show or Event can invite members');
  }
  const email = normalizeEmail(input.email);
  if (!email) return appError('validation_failed', 'Enter a valid e-mail address');
  if (!deps.publicUrl) {
    return appError('not_configured', 'E-mail is not configured on this server');
  }
  const now = deps.clock.now();
  const existing = await deps.accounts.findAccountByEmail(email);
  if (existing) {
    const members = await deps.grants.listMemberGrants(scope);
    if (members.some((g) => g.accountId === existing.id && g.revokedAt === null)) {
      return appError('invalid_transition', 'This person is already a member');
    }
  }
  const replaced = (await deps.invitations.listInvitations(scope)).filter(
    (i) => i.email === email && isInvitationPending(i, now),
  );
  for (const old of replaced) {
    await deps.invitations.revokeInvitation(old.id, now, [
      audit(
        deps,
        scope,
        now,
        context.actor,
        'member.invitation.revoke',
        { kind: 'invitation', id: old.id },
        { email, reason: 'replaced' },
      ),
    ]);
  }

  const s = normalizedScope(scope);
  const invitation: MemberInvitation = {
    id: deps.ids.uuid(),
    showId: s.showId,
    eventId: s.eventId,
    email,
    role: input.role,
    invitedBy: AccountId(context.actor.id),
    createdAt: now,
    expiresAt: now + INVITATION_TTL_MS,
    acceptedAt: null,
    revokedAt: null,
  };
  const issued = deps.tokens.issue('invite');
  const inviter = await deps.accounts.findAccountById(AccountId(context.actor.id));
  const name = (await scopeName(scope, deps)) ?? (s.showId ? 'a Show' : 'an Event');
  const link = `${deps.publicUrl.replace(/\/+$/, '')}/invite#token=${issued.token}`;
  await deps.invitations.createInvitation(
    invitation,
    issued.hash,
    {
      id: deps.ids.uuid(),
      to: email,
      subject: `You are invited to ${name} on KLOCKR`,
      text: [
        `${inviter?.email ?? 'Someone'} invited you to "${name}" on KLOCKR as ${input.role}.`,
        '',
        'Accept the invitation (this also signs you in):',
        '',
        link,
        '',
        `The link works once and expires in ${String(INVITATION_TTL_MS / 86_400_000)} days.`,
        'If you do not expect this invitation, you can ignore this e-mail.',
      ].join('\n'),
      createdAt: now,
    },
    [
      audit(
        deps,
        scope,
        now,
        context.actor,
        'member.invite',
        { kind: 'invitation', id: invitation.id },
        { email, role: input.role },
      ),
    ],
  );
  return ok({ invitationId: invitation.id });
}

export async function revokeInvitation(
  scope: OwnerScope,
  invitationId: string,
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<null>> {
  if (!(await permitted(deps, context.actor, 'member.manage', scope))) {
    return appError('forbidden', 'Not permitted to manage members here');
  }
  const invitation = await deps.invitations.findInvitation(invitationId);
  if (!invitation || !inScope(invitation, scope)) {
    return appError('not_found', 'Invitation not found');
  }
  const now = deps.clock.now();
  if (!isInvitationPending(invitation, now)) return ok(null);
  await deps.invitations.revokeInvitation(invitation.id, now, [
    audit(
      deps,
      scope,
      now,
      context.actor,
      'member.invitation.revoke',
      { kind: 'invitation', id: invitation.id },
      { email: invitation.email },
    ),
  ]);
  return ok(null);
}

export interface InvitationAccepted {
  readonly account: Account;
  readonly session: AccountSession;
  /** Secret session credential (cookie). */
  readonly sessionToken: string;
  readonly scope: ScopeRef;
  readonly joined: boolean;
}

/**
 * Accept an invitation. Possessing the token proves control of the invited address, so this
 * signs that Account in (created on first use) and adds the member grant.
 */
export async function acceptMemberInvitation(
  token: string,
  deps: AccountDeps,
): Promise<CommandResult<InvitationAccepted>> {
  const invalid = appError('expired', 'This invitation is invalid or has expired');
  if (deps.tokens.kindOf(token) !== 'invite') return invalid;
  const invitation = await deps.invitations.findInvitationByTokenHash(deps.tokens.hash(token));
  if (!invitation) return invalid;
  const now = deps.clock.now();
  const accepted = acceptInvitation(invitation, now);
  if (!accepted.ok) {
    return appError(
      'expired',
      accepted.error === 'invitation_used'
        ? 'This invitation was already accepted. Sign in instead.'
        : accepted.error === 'invitation_revoked'
          ? 'This invitation was withdrawn.'
          : 'This invitation has expired. Ask for a new one.',
    );
  }
  const existing = await deps.accounts.findAccountByEmail(invitation.email);
  if (existing && !canAccountSignIn(existing)) return blockedAccountError(existing);
  const issued = deps.tokens.issue('session');
  const scope = { showId: invitation.showId, eventId: invitation.eventId };
  const completed = await deps.invitations.completeInvitation(
    accepted.value,
    {
      id: AccountId(deps.ids.uuid()),
      email: invitation.email,
      displayName: null,
      createdAt: now,
      lastLoginAt: now,
    },
    {
      id: deps.ids.uuid(),
      createdAt: now,
      expiresAt: now + ACCOUNT_SESSION_TTL_MS,
      revokedAt: null,
    },
    issued.hash,
    (account) => {
      const grant: AccessGrant = {
        id: GrantId(deps.ids.uuid()),
        kind: 'member',
        showId: scope.showId,
        eventId: scope.eventId,
        boardId: null,
        label: null,
        accountId: account.id,
        role: invitation.role,
        createdAt: now,
        expiresAt: null,
        revokedAt: null,
      };
      return {
        grant,
        audit: [
          audit(
            deps,
            scope,
            now,
            { kind: 'user', id: account.id },
            'member.join',
            { kind: 'invitation', id: invitation.id },
            { role: invitation.role, grantId: grant.id },
          ),
        ],
      };
    },
  );
  if (!completed.ok) return appError('expired', 'This invitation was already accepted.');
  return ok({
    account: completed.value.account,
    session: completed.value.session,
    sessionToken: issued.token,
    scope: scopeRef(scope),
    joined: completed.value.joined,
  });
}

async function memberChange(
  scope: OwnerScope,
  grantId: string,
  nextRole: RoleKey | null,
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<null>> {
  if (!(await permitted(deps, context.actor, 'member.manage', scope))) {
    return appError('forbidden', 'Not permitted to manage members here');
  }
  const now = deps.clock.now();
  const members = await deps.grants.listMemberGrants(scope);
  const checked = checkMemberChange(members, GrantId(grantId), nextRole, now);
  if (!checked.ok) {
    return checked.error === 'last_owner'
      ? appError('invalid_transition', 'A Show or Event needs at least one Owner')
      : appError('not_found', 'Member not found');
  }
  const target = checked.value;
  if (nextRole === target.role) return ok(null);
  const record = audit(
    deps,
    scope,
    now,
    context.actor,
    nextRole === null ? 'member.remove' : 'member.role',
    { kind: 'member', id: target.id },
    { accountId: target.accountId, from: target.role, to: nextRole },
  );
  if (nextRole === null) await deps.grants.revokeGrant(target.id, now, [record]);
  else await deps.grants.updateMemberRole(target.id, nextRole, [record]);
  if (target.accountId) {
    await publish(deps, {
      type: 'access.changed',
      accountIds: [AccountId(target.accountId)],
      occurredAt: now,
    });
  }
  return ok(null);
}

export function changeMemberRole(
  scope: OwnerScope,
  grantId: string,
  role: RoleKey,
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<null>> {
  return memberChange(scope, grantId, role, context, deps);
}

export function removeMember(
  scope: OwnerScope,
  grantId: string,
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<null>> {
  return memberChange(scope, grantId, null, context, deps);
}

// --- Temporary role links ----------------------------------------------------------------------

const roleLinkDto = (g: AccessGrant): RoleLinkDto => ({
  id: g.id,
  role: g.role ?? 'viewer',
  label: g.label,
  createdAt: g.createdAt,
  expiresAt: g.expiresAt ?? g.createdAt,
  revokedAt: g.revokedAt,
});

/** Active role links of the scope (expired and revoked ones are no longer listed). */
export async function listRoleLinks(
  scope: OwnerScope,
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<RoleLinksResponse>> {
  if (!(await permitted(deps, context.actor, 'role_link.manage', scope))) {
    return appError('forbidden', 'Not permitted to manage role links here');
  }
  const now = deps.clock.now();
  const links = await deps.grants.listRoleLinks(scope);
  return ok({
    roleLinks: links
      .filter((g) => g.revokedAt === null && g.expiresAt !== null && now < g.expiresAt)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(roleLinkDto),
  });
}

export async function createRoleLink(
  scope: OwnerScope,
  input: {
    readonly role: RoleKey;
    readonly label?: string | undefined;
    readonly ttlMs?: number | undefined;
  },
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<CreateRoleLinkResponse>> {
  if (!(await permitted(deps, context.actor, 'role_link.manage', scope))) {
    return appError('forbidden', 'Not permitted to create role links here');
  }
  if (!ROLE_LINK_ROLES.includes(input.role)) {
    return appError('validation_failed', 'A role link can be Master, Operator or Viewer');
  }
  const ttl = roleLinkTtl(input.ttlMs);
  if (ttl === null) {
    return appError('validation_failed', 'A role link lasts between 15 minutes and 7 days');
  }
  const now = deps.clock.now();
  const label = input.label?.trim() ? input.label.trim().slice(0, 80) : null;
  const issued = deps.tokens.issue('role');
  const grant: AccessGrant = {
    id: GrantId(deps.ids.uuid()),
    kind: 'role_link',
    ...normalizedScope(scope),
    boardId: null,
    label,
    accountId: null,
    role: input.role,
    createdAt: now,
    expiresAt: now + ttl,
    revokedAt: null,
  };
  await deps.grants.createWithAudit({ grant, tokenHash: issued.hash }, [
    audit(
      deps,
      scope,
      now,
      context.actor,
      'role_link.create',
      { kind: 'role_link', id: grant.id },
      { role: input.role, label, expiresAt: grant.expiresAt },
    ),
  ]);
  return ok({ roleLink: roleLinkDto(grant), roleLinkToken: issued.token });
}

async function findRoleLink(
  scope: OwnerScope,
  id: string,
  deps: AccountDeps,
): Promise<AccessGrant | null> {
  const grant = await deps.grants.findById(GrantId(id));
  return grant?.kind === 'role_link' && inScope(grant, scope) ? grant : null;
}

async function revokeLink(
  scope: OwnerScope,
  grant: AccessGrant,
  context: CommandContext,
  deps: AccountDeps,
  reason: 'revoked' | 'regenerated',
): Promise<void> {
  const now = deps.clock.now();
  await deps.grants.revokeGrant(grant.id, now, [
    audit(
      deps,
      scope,
      now,
      context.actor,
      'role_link.revoke',
      { kind: 'role_link', id: grant.id },
      { role: grant.role, label: grant.label, reason },
    ),
  ]);
  await publish(deps, { type: 'access.revoked', grantId: grant.id, occurredAt: now });
}

/** Revoke immediately: new requests fail and open connections are closed. */
export async function revokeRoleLink(
  scope: OwnerScope,
  id: string,
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<null>> {
  if (!(await permitted(deps, context.actor, 'role_link.manage', scope))) {
    return appError('forbidden', 'Not permitted to manage role links here');
  }
  const grant = await findRoleLink(scope, id, deps);
  if (!grant) return appError('not_found', 'Role link not found');
  if (grant.revokedAt === null) await revokeLink(scope, grant, context, deps, 'revoked');
  return ok(null);
}

/**
 * New secret for the same role and label with the original lifetime; the old link stops
 * working at once (e.g. when it was forwarded to the wrong person).
 */
export async function regenerateRoleLink(
  scope: OwnerScope,
  id: string,
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<CreateRoleLinkResponse>> {
  if (!(await permitted(deps, context.actor, 'role_link.manage', scope))) {
    return appError('forbidden', 'Not permitted to manage role links here');
  }
  const grant = await findRoleLink(scope, id, deps);
  if (!grant?.role) return appError('not_found', 'Role link not found');
  const lifetime = (grant.expiresAt ?? grant.createdAt) - grant.createdAt;
  if (grant.revokedAt === null) await revokeLink(scope, grant, context, deps, 'regenerated');
  return createRoleLink(
    scope,
    {
      role: grant.role,
      label: grant.label ?? undefined,
      ttlMs: roleLinkTtl(lifetime) ?? undefined,
    },
    context,
    deps,
  );
}

export interface RedeemedRoleLink {
  readonly grant: AccessGrant;
  readonly scope: ScopeRef;
}

/** Check a role link secret (the server then stores it as a scoped HttpOnly cookie). */
export async function redeemRoleLink(
  token: string,
  deps: AccountDeps,
): Promise<CommandResult<RedeemedRoleLink>> {
  const principal = await authenticateToken(token, 'role', deps);
  if (!principal?.grant.role || principal.grant.expiresAt === null) {
    return appError('expired', 'This link is invalid, was revoked or has expired');
  }
  return ok({ grant: principal.grant, scope: scopeRef(principal.grant) });
}
