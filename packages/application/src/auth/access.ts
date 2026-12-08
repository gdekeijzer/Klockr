import {
  AccountId,
  BoardId,
  DeviceId,
  EventId,
  GrantId,
  grantPermissions,
  grantPermits,
  QueueItemId,
  ROLE_KEYS,
  ShowId,
  type AccessGrant,
  type Clock,
  type EpochMs,
  type GrantResource,
  type Permission,
  type RoleKey,
} from '@klockr/domain';
import type { Actor } from '../command';
import type { GrantRepository, ResourceRef, ShowLocator } from '../ports';

/**
 * Grants an actor holds: the one credential grant (anonymous owner, Board share, role link), or
 * (M6) every grant of an Account — any one of them may permit.
 */
export async function grantsOfActor(
  actor: Actor,
  grants: GrantRepository,
): Promise<readonly AccessGrant[]> {
  switch (actor.kind) {
    case 'management_grant':
    case 'board_share':
    case 'role_link':
    case 'api_token': {
      const grant = await grants.findById(GrantId(actor.id));
      return grant ? [grant] : [];
    }
    case 'user':
      return grants.listGrantsForAccount(AccountId(actor.id));
    default:
      return [];
  }
}

/** Resolve a resource to its grant scope (Show and the Event it is placed in, or an Event). */
export async function resolveResource(
  resource: ResourceRef,
  locator: ShowLocator,
): Promise<GrantResource | null> {
  switch (resource.kind) {
    case 'show': {
      const showId = ShowId(resource.id);
      return { kind: 'show', showId, eventId: await locator.eventIdOfShow(showId) };
    }
    case 'queueItem': {
      const showId = await locator.showIdOfItem(QueueItemId(resource.id));
      return showId ? { kind: 'show', showId, eventId: await locator.eventIdOfShow(showId) } : null;
    }
    case 'board': {
      const boardId = BoardId(resource.id);
      const scope = await locator.scopeOfBoard(boardId);
      return scope
        ? { kind: 'board', boardId, showId: scope.showId, eventId: scope.eventId }
        : null;
    }
    case 'event':
      return { kind: 'event', eventId: EventId(resource.id) };
    case 'device': {
      const scope = await locator.scopeOfDevice(DeviceId(resource.id));
      if (!scope) return null;
      return scope.showId !== null
        ? { kind: 'show', showId: scope.showId, eventId: scope.eventId }
        : scope.eventId !== null
          ? { kind: 'event', eventId: scope.eventId }
          : null;
    }
  }
}

/** How the current principal reaches a Show or Event (for UI gating and the access badge). */
export interface AccessDescription {
  readonly via: 'account' | 'anonymous' | 'role_link' | 'api';
  /** Highest role among the grants that cover the scope (null for anonymous ownership). */
  readonly role: RoleKey | null;
  /** Role link label (shown as "temporary access"). */
  readonly label: string | null;
  /** When this access ends on its own (role link, anonymous owner), null when it does not. */
  readonly expiresAt: EpochMs | null;
  /** Capabilities on this scope. Advisory for the UI: the server re-checks every command. */
  readonly permissions: readonly Permission[];
}

/**
 * Describe the effective access of an actor on a scope: the union of the capabilities of every
 * active grant covering it. Null when nothing covers it.
 */
export async function describeAccess(
  actor: Actor,
  resource: ResourceRef,
  deps: { readonly grants: GrantRepository; readonly locator: ShowLocator; readonly clock: Clock },
): Promise<AccessDescription | null> {
  const scoped = await resolveResource(resource, deps.locator);
  if (!scoped) return null;
  const now = deps.clock.now();
  const read: Permission = scoped.kind === 'event' ? 'event.read' : 'show.read';
  const covering = (await grantsOfActor(actor, deps.grants)).filter((g) =>
    grantPermits(g, read, scoped, now),
  );
  const first = covering[0];
  if (!first) return null;
  const permissions = new Set<Permission>();
  for (const grant of covering) for (const p of grantPermissions(grant)) permissions.add(p);
  const roles = covering.flatMap((g) => (g.role ? [g.role] : []));
  const role = ROLE_KEYS.find((r) => roles.includes(r)) ?? null;
  const via =
    actor.kind === 'user'
      ? 'account'
      : first.kind === 'role_link'
        ? 'role_link'
        : first.kind === 'api_credential'
          ? 'api'
          : 'anonymous';
  return {
    via,
    role,
    label: via === 'role_link' || via === 'api' ? first.label : null,
    expiresAt: via === 'account' ? null : first.expiresAt,
    permissions: [...permissions].sort(),
  };
}
