import { grantPermits, type AccessGrant, type Clock, type Permission } from '@klockr/domain';
import type { Actor } from '../command';
import type { Authorizer, GrantRepository, ResourceRef, ShowLocator } from '../ports';
import { grantsOfActor, resolveResource } from './access';

/**
 * Authorizer backed by persisted access grants. Resolves the resource to its scope (Show and the
 * Event it is placed in, or an Event) and applies the pure domain rule `grantPermits`. Unknown
 * actor kinds are denied; Devices never authorize through this path (read-only display only).
 */
export class GrantAuthorizer implements Authorizer {
  constructor(
    private readonly deps: {
      readonly grants: GrantRepository;
      readonly locator: ShowLocator;
      readonly clock: Clock;
    },
  ) {}

  async can(actor: Actor, permission: Permission, resource: ResourceRef): Promise<boolean> {
    const grants: readonly AccessGrant[] = await grantsOfActor(actor, this.deps.grants);
    if (grants.length === 0) return false;
    const scoped = await resolveResource(resource, this.deps.locator);
    if (!scoped) return false;
    const now = this.deps.clock.now();
    return grants.some((grant) => grantPermits(grant, permission, scoped, now));
  }
}
