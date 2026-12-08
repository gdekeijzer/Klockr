import type { AccessSnapshot } from '@klockr/contracts';
import type { ChipSpec } from '@klockr/ui';
import { formatRemaining } from './format-remaining';

/**
 * UI gating from the effective access the server pushed for this browser. Advisory only: the
 * server re-checks every command. Unknown access (before the first snapshot) permits nothing.
 */
export function can(access: AccessSnapshot | null | undefined, permission: string): boolean {
  return access?.permissions.includes(permission) ?? false;
}

export type ManagementView = 'operator' | 'master' | 'boards' | 'people';

/** Capabilities a management view needs to be useful (Operator only needs to read). */
export function viewAllowed(view: ManagementView, access: AccessSnapshot | null): boolean {
  switch (view) {
    case 'operator':
      return true;
    case 'master':
      return can(access, 'queue.manage');
    case 'boards':
      return can(access, 'board.manage');
    case 'people':
      return can(access, 'role_link.manage') || can(access, 'member.manage');
  }
}

const ROLE_LABEL: Readonly<Record<string, string>> = {
  owner: 'OWNER',
  master: 'MASTER',
  operator: 'OPERATOR',
  viewer: 'VIEWER',
};

/**
 * Header chip naming how this browser reaches the scope: temporary role link access (with its
 * remaining time) or the member role. Nothing for anonymous ownership (the claim notice covers it).
 */
export function accessChip(access: AccessSnapshot | null, now: number): ChipSpec | null {
  if (!access || access.via === 'anonymous') return null;
  const role = access.role ? (ROLE_LABEL[access.role] ?? access.role.toUpperCase()) : 'ACCESS';
  if (access.via === 'role_link') {
    const left = access.expiresAt === null ? '' : ` · ${formatRemaining(access.expiresAt - now)}`;
    return { label: `TEMPORARY ${role}${left.toUpperCase()}`, variant: 'info' };
  }
  return { label: role, variant: 'neutral' };
}
