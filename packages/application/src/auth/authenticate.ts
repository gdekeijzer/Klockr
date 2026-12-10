import { isGrantActive, type AccessGrant, type Clock } from '@klockr/domain';
import type { Actor } from '../command';
import type { GrantRepository, TokenService } from '../ports';

export interface AuthenticatedPrincipal {
  readonly actor: Actor;
  readonly grant: AccessGrant;
}

/**
 * Resolve an opaque credential to an actor. Returns null for unknown, malformed, revoked or
 * expired credentials, and for a credential presented on the wrong channel (a Board token can
 * never authenticate as a management grant and vice versa).
 */
export async function authenticateToken(
  token: string,
  expected: 'owner' | 'event' | 'board' | 'role' | 'api',
  deps: { readonly tokens: TokenService; readonly grants: GrantRepository; readonly clock: Clock },
): Promise<AuthenticatedPrincipal | null> {
  if (deps.tokens.kindOf(token) !== expected) return null;
  const grant = await deps.grants.findByTokenHash(deps.tokens.hash(token));
  if (!grant || !isGrantActive(grant, deps.clock.now())) return null;

  if (expected === 'owner' && grant.kind === 'anonymous_owner') {
    return { grant, actor: { kind: 'management_grant', id: grant.id } };
  }
  if (expected === 'event' && grant.kind === 'anonymous_event_owner') {
    return { grant, actor: { kind: 'management_grant', id: grant.id } };
  }
  if (expected === 'role' && grant.kind === 'role_link') {
    return { grant, actor: { kind: 'role_link', id: grant.id } };
  }
  if (expected === 'api' && grant.kind === 'api_credential') {
    // V1.1 (D4): paused while every owner of its Show/Event is blocked.
    if (await deps.grants.allOwnersBlocked({ showId: grant.showId, eventId: grant.eventId })) {
      return null;
    }
    return { grant, actor: { kind: 'api_token', id: grant.id } };
  }
  if (expected === 'board' && grant.kind === 'board_share') {
    return { grant, actor: { kind: 'board_share', id: grant.id } };
  }
  return null;
}
