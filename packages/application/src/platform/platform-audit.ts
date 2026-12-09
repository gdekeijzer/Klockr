import type { PlatformAuditRecord } from '@klockr/domain';
import type { IdGenerator } from '../ports';

/** Actor of a platform audit record: a staff member, or null for the system/CLI. */
export interface PlatformAuditActor {
  readonly id: PlatformAuditRecord['adminAccountId'];
  readonly email: string;
}

export function platformAuditRecord(
  deps: { readonly ids: IdGenerator; readonly clock: { now(): number } },
  actor: PlatformAuditActor,
  action: string,
  target: { readonly kind: string; readonly id: string },
  details: Record<string, unknown>,
): PlatformAuditRecord {
  return {
    id: deps.ids.uuid(),
    at: deps.clock.now(),
    adminAccountId: actor.id,
    adminEmail: actor.email,
    action,
    target,
    details,
  };
}
