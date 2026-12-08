import type { AccountId, BoardId, EventId, GrantId, ShowId } from '../ids';
import type { EpochMs } from '../time';

/**
 * Capabilities. Authorization always checks these, never grant or role names.
 * Grant kinds are bundles of capabilities with a scope (docs/IDENTITY_AUTH_LIFECYCLE.md).
 */
export type Permission =
  | 'show.read'
  | 'show.manage'
  | 'queue.read'
  | 'queue.manage'
  | 'item.control'
  | 'timer.control'
  | 'schedule.read'
  | 'schedule.manage'
  | 'lock.manage'
  | 'lock.request'
  | 'lock.override'
  | 'audit.read'
  | 'queue.create'
  | 'queue.delete'
  | 'relation.manage'
  | 'board.manage'
  | 'message.send'
  | 'board.share'
  | 'board.read'
  // M5: Events, Rooms, Show placement/duplication, Devices and Board share management.
  | 'event.read'
  | 'event.manage'
  | 'room.manage'
  | 'show.create'
  | 'show.move'
  | 'show.duplicate'
  | 'device.read'
  | 'device.manage'
  | 'device.pair'
  | 'board.share.manage'
  // M6: claiming anonymous Shows/Events, collaboration and integrations.
  | 'show.claim'
  | 'event.claim'
  | 'member.manage'
  | 'role_link.manage'
  | 'api.manage';

/**
 * Grant families (ADR-0007, ADR-0012). Devices have their own credential (not a grant).
 * - `anonymous_owner` / `anonymous_event_owner`: secret held by the creating browser.
 * - `board_share`: read-only access to one Board projection.
 * - `member` (M6): an Account's role in a Show or Event. Has no secret of its own; the Account
 *   authenticates with its session.
 */
export type GrantKind = 'anonymous_owner' | 'anonymous_event_owner' | 'board_share' | 'member';

/** Role presets (M6). A role is only a key for a permission bundle; never branch on it. */
export type RoleKey = 'owner' | 'master' | 'operator' | 'viewer';
export const ROLE_KEYS: readonly RoleKey[] = ['owner', 'master', 'operator', 'viewer'];

export interface AccessGrant {
  readonly id: GrantId;
  readonly kind: GrantKind;
  /** Scope: exactly one of `showId` / `eventId`. */
  readonly showId: ShowId | null;
  /** Event scope (M5): covers the Event, its Rooms, Event Boards and every Show placed in it. */
  readonly eventId: EventId | null;
  /** Set for Board-scoped grants. */
  readonly boardId: BoardId | null;
  /** Optional human label (Board share management). */
  readonly label: string | null;
  /** M6: the Account a `member` grant belongs to. */
  readonly accountId: AccountId | null;
  /** M6: permission bundle of a role-based grant (`member`). */
  readonly role: RoleKey | null;
  readonly createdAt: EpochMs;
  readonly expiresAt: EpochMs | null;
  readonly revokedAt: EpochMs | null;
}

/** Read access to everything in a scope. */
const READ: readonly Permission[] = ['show.read', 'queue.read', 'schedule.read', 'device.read'];

/** Live operation without structural edits (Operator). */
const OPERATE: readonly Permission[] = [
  ...READ,
  'item.control',
  'timer.control',
  'message.send',
  'lock.request',
];

/** Planning, structure, Boards, shares, Devices and locks of a Show (Master level). */
const SHOW_MANAGE: readonly Permission[] = [
  // show.manage: Show-level settings; queue.manage: structure/content/overrides;
  // item.control: live Queue operation (current, END / NEXT); timer.control: timer transport.
  ...OPERATE,
  'show.manage',
  'queue.manage',
  // M3: planning, locks (incl. Emergency Override) and the audit trail.
  'schedule.manage',
  'lock.manage',
  'lock.override',
  'audit.read',
  // M4: peer Queues, cross-Queue relations, Boards.
  'queue.create',
  'queue.delete',
  'relation.manage',
  'board.manage',
  'board.share',
  // M5: move into an Event (together with show.move on that Event), duplicate, Devices bound
  // to it and its Board share links.
  'show.move',
  'show.duplicate',
  'device.manage',
  'device.pair',
  'board.share.manage',
  // M6: temporary role links for live production staff.
  'role_link.manage',
];

/** Extra capabilities of an Event-scoped grant (Event structure). */
const EVENT_READ: readonly Permission[] = ['event.read'];
const EVENT_MANAGE: readonly Permission[] = [
  ...EVENT_READ,
  'event.manage',
  'room.manage',
  'show.create',
];

/** Collaboration and integrations: only the Owner of a claimed scope. */
const OWNER_ONLY: readonly Permission[] = ['member.manage', 'api.manage'];

interface Bundle {
  readonly show: readonly Permission[];
  /** Added when the grant is Event-scoped. */
  readonly event: readonly Permission[];
}

const ROLE_BUNDLES: Readonly<Record<RoleKey, Bundle>> = {
  owner: { show: [...SHOW_MANAGE, ...OWNER_ONLY], event: EVENT_MANAGE },
  master: { show: SHOW_MANAGE, event: EVENT_MANAGE },
  operator: { show: OPERATE, event: EVENT_READ },
  viewer: { show: READ, event: EVENT_READ },
};

const KIND_BUNDLES: Readonly<Record<Exclude<GrantKind, 'member'>, Bundle>> = {
  // Temporary Owner/Master-level management of exactly one anonymous Show; may claim it.
  // Member invitations and API credentials need a claimed Show (ADR-0012).
  anonymous_owner: { show: [...SHOW_MANAGE, 'show.claim'], event: [] },
  // M5: temporary owner of one anonymous Event. Covers the Event structure and, through
  // placement, every Show inside the Event (same Show capabilities as its owner).
  anonymous_event_owner: {
    show: [...SHOW_MANAGE, 'show.claim'],
    event: [...EVENT_MANAGE, 'event.claim'],
  },
  // Read-only access to one Board projection. Never mutating.
  board_share: { show: ['board.read'], event: ['board.read'] },
};

/** Permission bundle of a role preset (for display / documentation). */
export function permissionsOfRole(role: RoleKey, scope: 'show' | 'event'): readonly Permission[] {
  const bundle = ROLE_BUNDLES[role];
  return scope === 'event' ? [...bundle.show, ...bundle.event] : bundle.show;
}

/** Capabilities a grant holds: its role or kind bundle, by scope. */
export function grantPermissions(grant: AccessGrant): readonly Permission[] {
  const bundle =
    grant.kind === 'member'
      ? grant.role
        ? ROLE_BUNDLES[grant.role]
        : null
      : KIND_BUNDLES[grant.kind];
  if (!bundle) return [];
  return grant.eventId !== null ? [...bundle.show, ...bundle.event] : bundle.show;
}

/** A resource resolved to its scope (Show and/or the Event the Show/Board belongs to). */
export type GrantResource =
  | { readonly kind: 'show'; readonly showId: ShowId; readonly eventId?: EventId | null }
  | {
      readonly kind: 'board';
      readonly showId: ShowId | null;
      readonly boardId: BoardId;
      readonly eventId?: EventId | null;
    }
  | { readonly kind: 'event'; readonly eventId: EventId };

export function isGrantActive(grant: AccessGrant, now: EpochMs): boolean {
  if (grant.revokedAt !== null) return false;
  return grant.expiresAt === null || now < grant.expiresAt;
}

/** Pure authorization rule: capability present, grant active, resource within the grant scope. */
export function grantPermits(
  grant: AccessGrant,
  permission: Permission,
  resource: GrantResource,
  now: EpochMs,
): boolean {
  if (!isGrantActive(grant, now)) return false;
  if (!grantPermissions(grant).includes(permission)) return false;
  if (grant.boardId !== null) {
    return resource.kind === 'board' && resource.boardId === grant.boardId;
  }
  if (grant.showId !== null) {
    return resource.kind !== 'event' && resource.showId === grant.showId;
  }
  if (grant.eventId !== null) {
    return (resource.eventId ?? null) === grant.eventId;
  }
  return false;
}
