import { describe, expect, it } from 'vitest';
import { AccountId, BoardId, EventId, GrantId, ShowId } from '../ids';
import {
  grantPermissions,
  grantPermits,
  normalizeApiScopes,
  permissionsOfRole,
  ROLE_KEYS,
  ROLE_LINK_DEFAULT_TTL_MS,
  ROLE_LINK_MAX_TTL_MS,
  roleLinkTtl,
  type AccessGrant,
  type Permission,
  type RoleKey,
} from './grants';

const show = ShowId('show-a');
const other = ShowId('show-b');
const board = BoardId('board-a');

const owner: AccessGrant = {
  id: GrantId('g1'),
  kind: 'anonymous_owner',
  showId: show,
  eventId: null,
  boardId: null,
  label: null,
  accountId: null,
  role: null,
  createdAt: 0,
  expiresAt: null,
  revokedAt: null,
};
const boardShare: AccessGrant = {
  ...owner,
  id: GrantId('g2'),
  kind: 'board_share',
  boardId: board,
};

describe('grantPermits', () => {
  it('owner controls timers and shares boards of its own Show only', () => {
    expect(grantPermits(owner, 'timer.control', { kind: 'show', showId: show }, 1)).toBe(true);
    expect(grantPermits(owner, 'board.share', { kind: 'show', showId: show }, 1)).toBe(true);
    expect(grantPermits(owner, 'timer.control', { kind: 'show', showId: other }, 1)).toBe(false);
  });

  it('board share reads its own Board and can never mutate', () => {
    expect(
      grantPermits(boardShare, 'board.read', { kind: 'board', showId: show, boardId: board }, 1),
    ).toBe(true);
    expect(grantPermits(boardShare, 'timer.control', { kind: 'show', showId: show }, 1)).toBe(
      false,
    );
    expect(grantPermits(boardShare, 'board.share', { kind: 'show', showId: show }, 1)).toBe(false);
    expect(grantPermits(boardShare, 'show.read', { kind: 'show', showId: show }, 1)).toBe(false);
  });

  it.each([
    'queue.read',
    'queue.manage',
    'item.control',
    'show.manage',
    'schedule.read',
    'schedule.manage',
    'lock.manage',
    'lock.request',
    'lock.override',
    'audit.read',
    'queue.create',
    'queue.delete',
    'relation.manage',
    'board.manage',
    'message.send',
  ] as const)('owner has %s on its own Show; a board share never has it', (permission) => {
    expect(grantPermits(owner, permission, { kind: 'show', showId: show }, 1)).toBe(true);
    expect(grantPermits(owner, permission, { kind: 'show', showId: other }, 1)).toBe(false);
    expect(grantPermits(boardShare, permission, { kind: 'show', showId: show }, 1)).toBe(false);
  });

  it('board share is scoped to one Board', () => {
    expect(
      grantPermits(
        boardShare,
        'board.read',
        { kind: 'board', showId: show, boardId: BoardId('x') },
        1,
      ),
    ).toBe(false);
    expect(grantPermits(boardShare, 'board.read', { kind: 'show', showId: show }, 1)).toBe(false);
  });

  it('revoked or expired grants permit nothing', () => {
    expect(
      grantPermits({ ...owner, revokedAt: 5 }, 'timer.control', { kind: 'show', showId: show }, 10),
    ).toBe(false);
    expect(
      grantPermits({ ...owner, expiresAt: 10 }, 'timer.control', { kind: 'show', showId: show }, 9),
    ).toBe(true);
    expect(
      grantPermits(
        { ...owner, expiresAt: 10 },
        'timer.control',
        { kind: 'show', showId: show },
        10,
      ),
    ).toBe(false);
  });
});

describe('role bundles (M6, ADR-0012)', () => {
  const event = EventId('event-a');
  const member = (role: RoleKey, scope: 'show' | 'event'): AccessGrant => ({
    ...owner,
    id: GrantId(`m-${role}-${scope}`),
    kind: 'member',
    accountId: AccountId('acc-1'),
    role,
    showId: scope === 'show' ? show : null,
    eventId: scope === 'event' ? event : null,
  });
  const onShow = { kind: 'show', showId: show } as const;
  const onPlacedShow = { kind: 'show', showId: other, eventId: event } as const;
  const onEvent = { kind: 'event', eventId: event } as const;

  // Permission -> roles that hold it on a Show.
  const matrix: readonly [Permission, readonly RoleKey[]][] = [
    ['show.read', ['owner', 'master', 'operator', 'viewer']],
    ['queue.read', ['owner', 'master', 'operator', 'viewer']],
    ['schedule.read', ['owner', 'master', 'operator', 'viewer']],
    ['timer.control', ['owner', 'master', 'operator']],
    ['item.control', ['owner', 'master', 'operator']],
    ['message.send', ['owner', 'master', 'operator']],
    ['lock.request', ['owner', 'master', 'operator']],
    ['queue.manage', ['owner', 'master']],
    ['schedule.manage', ['owner', 'master']],
    ['lock.manage', ['owner', 'master']],
    ['lock.override', ['owner', 'master']],
    ['board.manage', ['owner', 'master']],
    ['board.share.manage', ['owner', 'master']],
    ['role_link.manage', ['owner', 'master']],
    ['member.manage', ['owner']],
    ['api.manage', ['owner']],
    ['show.claim', []],
  ];

  it.each(matrix)('%s on a Show is held by exactly %j', (permission, roles) => {
    for (const role of ROLE_KEYS) {
      expect(grantPermits(member(role, 'show'), permission, onShow, 1)).toBe(roles.includes(role));
    }
  });

  it('a Show-scoped member never reaches another Show or an Event', () => {
    for (const role of ROLE_KEYS) {
      expect(grantPermits(member(role, 'show'), 'show.read', onPlacedShow, 1)).toBe(false);
      expect(grantPermits(member(role, 'show'), 'event.read', onEvent, 1)).toBe(false);
    }
  });

  it('an Event-scoped member covers the Event and every Show placed in it', () => {
    expect(grantPermits(member('viewer', 'event'), 'event.read', onEvent, 1)).toBe(true);
    expect(grantPermits(member('viewer', 'event'), 'event.manage', onEvent, 1)).toBe(false);
    expect(grantPermits(member('master', 'event'), 'room.manage', onEvent, 1)).toBe(true);
    expect(grantPermits(member('operator', 'event'), 'timer.control', onPlacedShow, 1)).toBe(true);
    expect(grantPermits(member('operator', 'event'), 'queue.manage', onPlacedShow, 1)).toBe(false);
    expect(
      grantPermits(
        member('operator', 'event'),
        'timer.control',
        { kind: 'show', showId: other },
        1,
      ),
    ).toBe(false);
  });

  it('Event capabilities are only added to Event-scoped grants', () => {
    expect(permissionsOfRole('owner', 'show')).not.toContain('event.manage');
    expect(permissionsOfRole('owner', 'event')).toContain('event.manage');
    expect(grantPermissions(member('owner', 'show'))).not.toContain('room.manage');
  });

  it('a member grant without role holds nothing; revoked members hold nothing', () => {
    expect(grantPermissions({ ...member('owner', 'show'), role: null })).toEqual([]);
    expect(grantPermits({ ...member('owner', 'show'), revokedAt: 1 }, 'show.read', onShow, 2)).toBe(
      false,
    );
  });

  it('anonymous owners may claim and issue role links, but not invite members or create API keys', () => {
    expect(grantPermits(owner, 'show.claim', onShow, 1)).toBe(true);
    expect(grantPermits(owner, 'role_link.manage', onShow, 1)).toBe(true);
    expect(grantPermits(owner, 'member.manage', onShow, 1)).toBe(false);
    expect(grantPermits(owner, 'api.manage', onShow, 1)).toBe(false);
    expect(grantPermits(boardShare, 'show.claim', onShow, 1)).toBe(false);
  });
});

describe('role links (M6, ADR-0012 §7)', () => {
  const link = (role: RoleKey): AccessGrant => ({
    ...owner,
    id: GrantId(`r-${role}`),
    kind: 'role_link',
    role,
    label: 'Stage manager',
    expiresAt: 1_000,
  });
  const onShow = { kind: 'show', showId: show } as const;

  it('carries the bundle of its role', () => {
    expect(grantPermits(link('operator'), 'timer.control', onShow, 1)).toBe(true);
    expect(grantPermits(link('operator'), 'queue.manage', onShow, 1)).toBe(false);
    expect(grantPermits(link('master'), 'lock.override', onShow, 1)).toBe(true);
    expect(grantPermits(link('viewer'), 'show.read', onShow, 1)).toBe(true);
    expect(grantPermits(link('viewer'), 'timer.control', onShow, 1)).toBe(false);
  });

  it('never hands out further access, membership, integrations or ownership', () => {
    for (const p of [
      'role_link.manage',
      'member.manage',
      'api.manage',
      'show.claim',
    ] as Permission[]) {
      expect(grantPermits(link('master'), p, onShow, 1)).toBe(false);
      expect(grantPermits(link('owner'), p, onShow, 1)).toBe(false);
    }
  });

  it('stops at its expiry and on revocation', () => {
    expect(grantPermits(link('operator'), 'show.read', onShow, 1_000)).toBe(false);
    expect(grantPermits({ ...link('operator'), revokedAt: 5 }, 'show.read', onShow, 6)).toBe(false);
  });

  it('lifetime defaults to 24 h and is bounded to 15 min .. 7 days', () => {
    expect(roleLinkTtl(undefined)).toBe(ROLE_LINK_DEFAULT_TTL_MS);
    expect(roleLinkTtl(null)).toBe(ROLE_LINK_DEFAULT_TTL_MS);
    expect(roleLinkTtl(ROLE_LINK_MAX_TTL_MS)).toBe(ROLE_LINK_MAX_TTL_MS);
    expect(roleLinkTtl(ROLE_LINK_MAX_TTL_MS + 1)).toBeNull();
    expect(roleLinkTtl(60_000)).toBeNull();
    expect(roleLinkTtl(1.5)).toBeNull();
  });
});

describe('API credentials (M6, ADR-0012 §8)', () => {
  const event = EventId('event-a');
  const credential = (scopes: AccessGrant['apiScopes'], onEvent = false): AccessGrant => ({
    ...owner,
    id: GrantId('api-1'),
    kind: 'api_credential',
    label: 'Companion',
    showId: onEvent ? null : show,
    eventId: onEvent ? event : null,
    apiScopes: scopes,
  });
  const onShow = { kind: 'show', showId: show } as const;

  it('holds exactly the capabilities of its scopes', () => {
    const c = credential(['show.read', 'timer.control']);
    expect(grantPermits(c, 'show.read', onShow, 1)).toBe(true);
    expect(grantPermits(c, 'queue.read', onShow, 1)).toBe(true);
    expect(grantPermits(c, 'timer.control', onShow, 1)).toBe(true);
    expect(grantPermits(c, 'item.control', onShow, 1)).toBe(false);
    expect(grantPermits(c, 'message.send', onShow, 1)).toBe(false);
  });

  it('never edits structure, manages access, or reaches Boards and Devices', () => {
    const all = credential(['show.read', 'timer.control', 'item.control', 'message.send']);
    for (const p of [
      'queue.manage',
      'board.read',
      'device.read',
      'lock.override',
      'role_link.manage',
      'member.manage',
      'api.manage',
      'show.claim',
    ] as Permission[]) {
      expect(grantPermits(all, p, onShow, 1)).toBe(false);
    }
    expect(grantPermissions(credential(undefined))).toEqual([]);
  });

  it('an Event credential reads the Event and operates its placed Shows', () => {
    const c = credential(['show.read', 'timer.control'], true);
    expect(grantPermits(c, 'event.read', { kind: 'event', eventId: event }, 1)).toBe(true);
    expect(grantPermits(c, 'event.manage', { kind: 'event', eventId: event }, 1)).toBe(false);
    expect(
      grantPermits(c, 'timer.control', { kind: 'show', showId: other, eventId: event }, 1),
    ).toBe(true);
  });

  it('accepts only known scopes, at least one', () => {
    expect(normalizeApiScopes(['timer.control', 'show.read', 'show.read'])).toEqual([
      'show.read',
      'timer.control',
    ]);
    expect(normalizeApiScopes([])).toBeNull();
    expect(normalizeApiScopes(['show.read', 'queue.manage'])).toBeNull();
  });
});
