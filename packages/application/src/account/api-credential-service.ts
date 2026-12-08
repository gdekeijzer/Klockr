import type {
  ApiCredentialDto,
  ApiCredentialsResponse,
  CreateApiCredentialResponse,
} from '@klockr/contracts';
import {
  EventId,
  GrantId,
  normalizeApiScopes,
  ok,
  ShowId,
  type AccessGrant,
  type EpochMs,
} from '@klockr/domain';
import type { Actor, CommandContext } from '../command';
import { appError, type CommandResult } from '../errors';
import type { AuditRecord, OwnerScope } from '../ports';
import { actorRef } from '../queue/mutate';
import type { AccountDeps } from './account-service';

/**
 * M6 API credentials (ADR-0012): one token per integration with an explicit, closed list of
 * scopes on one Show or Event. Only an Owner signed in with an Account (`api.manage`, never an
 * anonymous owner or a role link) creates or revokes them. The secret is shown once; only its
 * hash is stored. Credentials do not expire; they are revoked explicitly.
 */

const scopeIds = (scope: OwnerScope) => ({
  showId: scope.showId !== null ? ShowId(scope.showId) : null,
  eventId: scope.showId === null && scope.eventId !== null ? EventId(scope.eventId) : null,
});

const inScope = (grant: AccessGrant, scope: OwnerScope): boolean =>
  scope.showId !== null ? grant.showId === scope.showId : grant.eventId === scope.eventId;

async function mayManage(deps: AccountDeps, actor: Actor, scope: OwnerScope): Promise<boolean> {
  if (actor.kind !== 'user') return false;
  const resource =
    scope.showId !== null
      ? { kind: 'show' as const, id: scope.showId }
      : { kind: 'event' as const, id: scope.eventId ?? '' };
  return deps.authorizer.can(actor, 'api.manage', resource);
}

function audit(
  deps: AccountDeps,
  scope: OwnerScope,
  at: EpochMs,
  actor: Actor,
  action: string,
  grant: AccessGrant,
): AuditRecord {
  return {
    id: deps.ids.uuid(),
    ...scopeIds(scope),
    at,
    actor: actorRef(actor),
    action,
    resource: { kind: 'api_credential', id: grant.id },
    details: { label: grant.label, scopes: grant.apiScopes ?? [] },
  };
}

const credentialDto = (g: AccessGrant): ApiCredentialDto => ({
  id: g.id,
  label: g.label ?? '',
  scopes: [...(g.apiScopes ?? [])],
  createdAt: g.createdAt,
  revokedAt: g.revokedAt,
});

const FORBIDDEN = 'Only an Owner of a saved Show or Event can manage API credentials';

/** Active credentials of the scope, newest first (revoked ones are no longer listed). */
export async function listApiCredentials(
  scope: OwnerScope,
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<ApiCredentialsResponse>> {
  if (!(await mayManage(deps, context.actor, scope))) return appError('forbidden', FORBIDDEN);
  const credentials = await deps.grants.listApiCredentials(scope);
  return ok({
    apiCredentials: credentials
      .filter((g) => g.revokedAt === null)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(credentialDto),
  });
}

export async function createApiCredential(
  scope: OwnerScope,
  input: { readonly label: string; readonly scopes: readonly string[] },
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<CreateApiCredentialResponse>> {
  if (!(await mayManage(deps, context.actor, scope))) return appError('forbidden', FORBIDDEN);
  const label = input.label.trim().slice(0, 80);
  if (!label) return appError('validation_failed', 'Name the integration');
  const scopes = normalizeApiScopes(input.scopes);
  if (!scopes) return appError('validation_failed', 'Choose at least one known API scope');
  const now = deps.clock.now();
  const issued = deps.tokens.issue('api');
  const grant: AccessGrant = {
    id: GrantId(deps.ids.uuid()),
    kind: 'api_credential',
    ...scopeIds(scope),
    boardId: null,
    label,
    accountId: null,
    role: null,
    apiScopes: scopes,
    createdAt: now,
    expiresAt: null,
    revokedAt: null,
  };
  await deps.grants.createWithAudit({ grant, tokenHash: issued.hash }, [
    audit(deps, scope, now, context.actor, 'api_credential.create', grant),
  ]);
  return ok({ apiCredential: credentialDto(grant), apiToken: issued.token });
}

/** Revoke immediately: the next request with this token is refused. */
export async function revokeApiCredential(
  scope: OwnerScope,
  id: string,
  context: CommandContext,
  deps: AccountDeps,
): Promise<CommandResult<null>> {
  if (!(await mayManage(deps, context.actor, scope))) return appError('forbidden', FORBIDDEN);
  const grant = await deps.grants.findById(GrantId(id));
  if (grant?.kind !== 'api_credential' || !inScope(grant, scope)) {
    return appError('not_found', 'API credential not found');
  }
  if (grant.revokedAt === null) {
    const now = deps.clock.now();
    await deps.grants.revokeGrant(grant.id, now, [
      audit(deps, scope, now, context.actor, 'api_credential.revoke', grant),
    ]);
    try {
      await deps.events.publish({ type: 'access.revoked', grantId: grant.id, occurredAt: now });
    } catch (error) {
      deps.onPublishError?.(error);
    }
  }
  return ok(null);
}
