import type { AccountId, BoardId, EventId, GrantId, ShowId } from '../ids';
import type { DurationMs, EpochMs } from '../time';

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
 * - `api_credential` (M6): one integration's token with an explicit, closed list of API scopes
 *   (never a human session; revocable).
 * - `role_link` (M6): temporary scoped role access for live production staff without an account
 *   (secret link, expires, revocable).
 */
export type GrantKind =
  | 'anonymous_owner'
  | 'anonymous_event_owner'
  | 'board_share'
  | 'member'
  | 'role_link'
  | 'api_credential';

/**
 * Scopes an API credential can carry (ADR-0012, closed list). An integration reads the Show
 * and operates it live; it never edits structure, manages access or reaches Boards/Devices.
 */
export type ApiScope = 'show.read' | 'timer.control' | 'item.control' | 'message.send';
export const API_SCOPES: readonly ApiScope[] = [
  'show.read',
  'timer.control',
  'item.control',
  'message.send',
];

const API_SCOPE_PERMISSIONS: Readonly<Record<ApiScope, readonly Permission[]>> = {
  'show.read': ['show.read', 'queue.read', 'schedule.read'],
  'timer.control': ['timer.control'],
  'item.control': ['item.control'],
  'message.send': ['message.send'],
};

/** Normalize requested scopes: known, unique, at least one. Null when invalid. */
export function normalizeApiScopes(raw: readonly string[]): readonly ApiScope[] | null {
  const known = API_SCOPES as readonly string[];
  if (raw.length === 0 || raw.some((r) => !known.includes(r))) return null;
  return API_SCOPES.filter((s) => raw.includes(s));
}

/** Role presets (M6). A role is only a key for a permission bundle; never branch on it. */
export type RoleKey = 'owner' | 'master' | 'operator' | 'viewer';
export const ROLE_KEYS: readonly RoleKey[] = ['owner', 'master', 'operator', 'viewer'];
/** Roles a temporary role link can carry (never Owner). */
export const ROLE_LINK_ROLES: readonly RoleKey[] = ['master', 'operator', 'viewer'];

/** Default and maximum lifetime of a role link (ADR-0012 §7). */
export const ROLE_LINK_DEFAULT_TTL_MS: DurationMs = 24 * 60 * 60 * 1_000;
export const ROLE_LINK_MAX_TTL_MS: DurationMs = 7 * 24 * 60 * 60 * 1_000;
export const ROLE_LINK_MIN_TTL_MS: DurationMs = 15 * 60 * 1_000;

/**
 * Capabilities a role link never carries, whatever its role: a temporary link cannot hand out
 * further access, manage members/integrations or take ownership.
 */
const NOT_VIA_ROLE_LINK: readonly Permission[] = [
  'role_link.manage',
  'member.manage',
  'api.manage',
  'show.claim',
  'event.claim',
];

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
  /** M6: permission bundle of a role-based grant (`member`, `role_link`). */
  readonly role: RoleKey | null;
  /** M6: scopes of an `api_credential` grant. */
  readonly apiScopes?: readonly ApiScope[] | undefined;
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

const KIND_BUNDLES: Readonly<
  Record<Exclude<GrantKind, 'member' | 'role_link' | 'api_credential'>, Bundle>
> = {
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
  if (grant.kind === 'api_credential') {
    // Intersection of the scopes and what an Owner of the scope holds.
    const owner = permissionsOfRole('owner', grant.eventId !== null ? 'event' : 'show');
    const mapped = (grant.apiScopes ?? []).flatMap((s) => [
      ...API_SCOPE_PERMISSIONS[s],
      ...(s === 'show.read' && grant.eventId !== null ? (['event.read'] as const) : []),
    ]);
    return [...new Set(mapped)].filter((p) => owner.includes(p));
  }
  if (grant.kind === 'member' || grant.kind === 'role_link') {
    if (!grant.role) return [];
    const all = permissionsOfRole(grant.role, grant.eventId !== null ? 'event' : 'show');
    return grant.kind === 'role_link' ? all.filter((p) => !NOT_VIA_ROLE_LINK.includes(p)) : all;
  }
  const bundle = KIND_BUNDLES[grant.kind];
  return grant.eventId !== null ? [...bundle.show, ...bundle.event] : bundle.show;
}

/** Validate the requested lifetime of a new role link (default 24 h, at most 7 days). */
export function roleLinkTtl(requested: DurationMs | null | undefined): DurationMs | null {
  if (requested === null || requested === undefined) return ROLE_LINK_DEFAULT_TTL_MS;
  if (!Number.isInteger(requested)) return null;
  if (requested < ROLE_LINK_MIN_TTL_MS || requested > ROLE_LINK_MAX_TTL_MS) return null;
  return requested;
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
