import { AccountId, ManualClock, MINUTE_MS, ShowId } from '@klockr/domain';

const HOUR_MS = 60 * MINUTE_MS;
import { beforeEach, describe, expect, it } from 'vitest';
import { authenticateToken, describeAccess } from '../auth';
import { GrantAuthorizer } from '../auth/grant-authorizer';
import type { CommandContext } from '../command';
import { createEvent, createShowInEvent } from '../event';
import { createQuickTimer } from '../show';
import {
  FakeTokenService,
  InMemoryIdempotencyStore,
  InMemoryStore,
  RecordingEventPublisher,
  SequentialIds,
} from '../testing';
import {
  claimEvent,
  claimShow,
  requestMagicLink,
  verifyMagicLink,
  type AccountDeps,
} from './account-service';
import {
  acceptMemberInvitation,
  changeMemberRole,
  createRoleLink,
  inviteMember,
  listMembers,
  listRoleLinks,
  redeemRoleLink,
  regenerateRoleLink,
  removeMember,
  revokeInvitation,
  revokeRoleLink,
} from './collaboration-service';

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

function value<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function lastToken(store: InMemoryStore): string {
  const match = /#token=(\S+)/.exec(store.outbox.at(-1)?.email.text ?? '');
  return must(match?.[1]);
}

describe('M6 collaboration: role links, members and invitations (application)', () => {
  let clock: ManualClock;
  let store: InMemoryStore;
  let events: RecordingEventPublisher;
  let deps: AccountDeps;

  beforeEach(() => {
    clock = new ManualClock(Date.UTC(2026, 11, 8, 9, 0));
    store = new InMemoryStore();
    events = new RecordingEventPublisher();
    deps = {
      clock,
      shows: store,
      state: store,
      timers: store,
      grants: store,
      audit: store,
      locator: store,
      tokens: new FakeTokenService(),
      ids: new SequentialIds(),
      idempotency: new InMemoryIdempotencyStore(),
      events,
      authorizer: new GrantAuthorizer({ grants: store, locator: store, clock }),
      eventStore: store,
      deviceStore: store,
      presence: { isConnected: () => false },
      accounts: store,
      claims: store,
      invitations: store,
      publicUrl: 'https://acc.klockr.live',
    };
  });

  async function anonymousShow() {
    const created = value(await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps));
    const principal = must(await authenticateToken(created.ownerToken, 'owner', deps));
    const showId = ShowId(created.showId);
    return { showId, scope: { showId, eventId: null }, owner: { actor: principal.actor } };
  }

  async function login(email: string): Promise<CommandContext> {
    value(await requestMagicLink({ email }, deps));
    const verified = value(await verifyMagicLink(lastToken(store), deps));
    return { actor: { kind: 'user', id: verified.account.id } };
  }

  /** A Show claimed by jan@example.com (Owner). */
  async function claimedShow() {
    const show = await anonymousShow();
    const owner = await login('jan@example.com');
    value(await claimShow(show.showId, show.owner, AccountId(owner.actor.id), deps));
    return { ...show, owner };
  }

  describe('role links', () => {
    it('an anonymous owner issues an Operator link (24 h default) that operates but cannot edit', async () => {
      const { showId, scope, owner } = await anonymousShow();
      const created = value(
        await createRoleLink(scope, { role: 'operator', label: 'Stage left' }, owner, deps),
      );
      expect(created.roleLink).toMatchObject({ role: 'operator', label: 'Stage left' });
      expect(created.roleLink.expiresAt - created.roleLink.createdAt).toBe(24 * HOUR_MS);
      expect(created.roleLinkToken).toMatch(/^klr_/);

      const redeemed = value(await redeemRoleLink(created.roleLinkToken, deps));
      expect(redeemed.scope).toEqual({ kind: 'show', id: showId });
      const actor = { kind: 'role_link', id: redeemed.grant.id } as const;
      const show = { kind: 'show', id: showId } as const;
      expect(await deps.authorizer.can(actor, 'timer.control', show)).toBe(true);
      expect(await deps.authorizer.can(actor, 'queue.manage', show)).toBe(false);
      expect(await deps.authorizer.can(actor, 'role_link.manage', show)).toBe(false);

      const access = must(await describeAccess(actor, show, deps));
      expect(access).toMatchObject({ via: 'role_link', role: 'operator', label: 'Stage left' });
      expect(access.permissions).toContain('timer.control');
      expect(access.permissions).not.toContain('queue.manage');

      clock.advance(24 * HOUR_MS);
      expect(await deps.authorizer.can(actor, 'show.read', show)).toBe(false);
      expect(await redeemRoleLink(created.roleLinkToken, deps)).toMatchObject({
        ok: false,
        error: { code: 'expired' },
      });
    });

    it('validates role and lifetime; a link holder cannot issue links', async () => {
      const { scope, owner } = await anonymousShow();
      expect(await createRoleLink(scope, { role: 'owner' }, owner, deps)).toMatchObject({
        ok: false,
        error: { code: 'validation_failed' },
      });
      expect(
        await createRoleLink(scope, { role: 'viewer', ttlMs: 8 * 24 * HOUR_MS }, owner, deps),
      ).toMatchObject({ ok: false, error: { code: 'validation_failed' } });
      const master = value(await createRoleLink(scope, { role: 'master' }, owner, deps));
      const holder = {
        actor: { kind: 'role_link', id: master.roleLink.id },
      } as const satisfies CommandContext;
      expect(await createRoleLink(scope, { role: 'viewer' }, holder, deps)).toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      });
      expect(await listRoleLinks(scope, holder, deps)).toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      });
    });

    it('revocation cuts the link off at once; regenerate keeps role and label with a new secret', async () => {
      const { scope, owner } = await anonymousShow();
      const first = value(
        await createRoleLink(
          scope,
          { role: 'operator', label: 'FOH', ttlMs: 2 * HOUR_MS },
          owner,
          deps,
        ),
      );
      const again = value(await regenerateRoleLink(scope, first.roleLink.id, owner, deps));
      expect(again.roleLink).toMatchObject({ role: 'operator', label: 'FOH' });
      expect(again.roleLink.expiresAt - again.roleLink.createdAt).toBe(2 * HOUR_MS);
      expect((await redeemRoleLink(first.roleLinkToken, deps)).ok).toBe(false);
      expect((await redeemRoleLink(again.roleLinkToken, deps)).ok).toBe(true);
      expect(events.events).toContainEqual(
        expect.objectContaining({ type: 'access.revoked', grantId: first.roleLink.id }),
      );

      value(await revokeRoleLink(scope, again.roleLink.id, owner, deps));
      expect((await redeemRoleLink(again.roleLinkToken, deps)).ok).toBe(false);
      expect(value(await listRoleLinks(scope, owner, deps)).roleLinks).toEqual([]);
      expect(store.audit.map((a) => a.action)).toEqual(
        expect.arrayContaining(['role_link.create', 'role_link.revoke']),
      );
    });

    it('an Event role link covers the Shows placed in the Event', async () => {
      const event = value(
        await createEvent({ name: 'Summit', timeZone: 'Europe/Amsterdam' }, deps),
      );
      const eventOwner = must(await authenticateToken(event.ownerToken, 'event', deps));
      const ctx = { actor: eventOwner.actor };
      const placed = value(await createShowInEvent(event.eventId, { title: 'Day 1' }, ctx, deps));
      const link = value(
        await createRoleLink(
          { showId: null, eventId: event.eventId },
          { role: 'operator' },
          ctx,
          deps,
        ),
      );
      const actor = { kind: 'role_link', id: link.roleLink.id } as const;
      expect(
        await deps.authorizer.can(actor, 'timer.control', { kind: 'show', id: placed.showId }),
      ).toBe(true);
      expect(
        await deps.authorizer.can(actor, 'event.manage', { kind: 'event', id: event.eventId }),
      ).toBe(false);
    });
  });

  describe('members and invitations', () => {
    it('only an Owner of a claimed scope invites; accepting signs in and joins with the role', async () => {
      const anon = await anonymousShow();
      expect(
        await inviteMember(
          anon.scope,
          { email: 'op@example.com', role: 'operator' },
          anon.owner,
          deps,
        ),
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } });

      const { showId, scope, owner } = await claimedShow();
      value(
        await inviteMember(scope, { email: ' Op@Example.com ', role: 'operator' }, owner, deps),
      );
      const mail = must(store.outbox.at(-1)).email;
      expect(mail.to).toBe('op@example.com');
      expect(mail.text).toContain('https://acc.klockr.live/invite#token=kli_');
      const token = lastToken(store);

      const accepted = value(await acceptMemberInvitation(token, deps));
      expect(accepted).toMatchObject({ scope: { kind: 'show', id: showId }, joined: true });
      expect(accepted.account.email).toBe('op@example.com');
      expect(accepted.sessionToken).toMatch(/^kls_/);
      const op = { kind: 'user', id: accepted.account.id } as const;
      const show = { kind: 'show', id: showId } as const;
      expect(await deps.authorizer.can(op, 'timer.control', show)).toBe(true);
      expect(await deps.authorizer.can(op, 'queue.manage', show)).toBe(false);
      expect(must(await describeAccess(op, show, deps))).toMatchObject({
        via: 'account',
        role: 'operator',
        expiresAt: null,
      });

      expect(await acceptMemberInvitation(token, deps)).toMatchObject({
        ok: false,
        error: { code: 'expired' },
      });
      const members = value(await listMembers(scope, owner, deps));
      expect(members.members.map((m) => [m.email, m.role, m.isYou])).toEqual([
        ['jan@example.com', 'owner', true],
        ['op@example.com', 'operator', false],
      ]);
      expect(members.invitations).toEqual([]);
      expect(store.audit.map((a) => a.action)).toEqual(
        expect.arrayContaining(['member.invite', 'member.join']),
      );
    });

    it('refuses inviting a member, replaces a pending invitation and can withdraw it', async () => {
      const { scope, owner } = await claimedShow();
      expect(
        await inviteMember(scope, { email: 'jan@example.com', role: 'viewer' }, owner, deps),
      ).toMatchObject({ ok: false, error: { code: 'invalid_transition' } });
      value(await inviteMember(scope, { email: 'a@example.com', role: 'viewer' }, owner, deps));
      const first = lastToken(store);
      const second = value(
        await inviteMember(scope, { email: 'a@example.com', role: 'master' }, owner, deps),
      );
      expect((await acceptMemberInvitation(first, deps)).ok).toBe(false);
      expect(value(await listMembers(scope, owner, deps)).invitations).toEqual([
        expect.objectContaining({ id: second.invitationId, role: 'master' }),
      ]);
      const token = lastToken(store);
      value(await revokeInvitation(scope, second.invitationId, owner, deps));
      expect(await acceptMemberInvitation(token, deps)).toMatchObject({
        ok: false,
        error: { code: 'expired' },
      });
    });

    it('invitations expire after 7 days', async () => {
      const { scope, owner } = await claimedShow();
      value(await inviteMember(scope, { email: 'a@example.com', role: 'viewer' }, owner, deps));
      clock.advance(7 * 24 * HOUR_MS);
      expect((await acceptMemberInvitation(lastToken(store), deps)).ok).toBe(false);
    });

    it('changes roles and removes members, never the last Owner, and reports access changes', async () => {
      const { showId, scope, owner } = await claimedShow();
      value(await inviteMember(scope, { email: 'op@example.com', role: 'operator' }, owner, deps));
      const op = value(await acceptMemberInvitation(lastToken(store), deps));
      const opActor = { kind: 'user', id: op.account.id } as const;
      const show = { kind: 'show', id: showId } as const;
      const members = value(await listMembers(scope, owner, deps)).members;
      const ownerGrant = must(members.find((m) => m.role === 'owner')).grantId;
      const opGrant = must(members.find((m) => m.role === 'operator')).grantId;

      expect(await removeMember(scope, ownerGrant, owner, deps)).toMatchObject({
        ok: false,
        error: { code: 'invalid_transition' },
      });
      expect(await changeMemberRole(scope, ownerGrant, 'viewer', owner, deps)).toMatchObject({
        ok: false,
        error: { code: 'invalid_transition' },
      });
      // The Operator may not manage members.
      expect(
        await changeMemberRole(scope, opGrant, 'owner', { actor: opActor }, deps),
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } });

      value(await changeMemberRole(scope, opGrant, 'viewer', owner, deps));
      expect(await deps.authorizer.can(opActor, 'timer.control', show)).toBe(false);
      expect(await deps.authorizer.can(opActor, 'show.read', show)).toBe(true);
      expect(events.events).toContainEqual(
        expect.objectContaining({ type: 'access.changed', accountIds: [op.account.id] }),
      );

      value(await removeMember(scope, opGrant, owner, deps));
      expect(await deps.authorizer.can(opActor, 'show.read', show)).toBe(false);
      expect(store.audit.map((a) => a.action)).toEqual(
        expect.arrayContaining(['member.role', 'member.remove']),
      );

      // Promote a second Owner; then the first may step down.
      value(await inviteMember(scope, { email: 'co@example.com', role: 'owner' }, owner, deps));
      value(await acceptMemberInvitation(lastToken(store), deps));
      value(await changeMemberRole(scope, ownerGrant, 'master', owner, deps));
      expect(
        await deps.authorizer.can(owner.actor, 'member.manage', { kind: 'show', id: showId }),
      ).toBe(false);
    });

    it('an Event member reaches the Shows placed in the Event', async () => {
      const event = value(
        await createEvent({ name: 'Summit', timeZone: 'Europe/Amsterdam' }, deps),
      );
      const eventOwner = {
        actor: must(await authenticateToken(event.ownerToken, 'event', deps)).actor,
      };
      const eventId = event.eventId;
      const placed = value(await createShowInEvent(eventId, { title: 'Day 1' }, eventOwner, deps));
      const owner = await login('jan@example.com');
      value(await claimEvent(eventId, eventOwner, AccountId(owner.actor.id), deps));
      const scope = { showId: null, eventId };
      value(await inviteMember(scope, { email: 'op@example.com', role: 'operator' }, owner, deps));
      const accepted = value(await acceptMemberInvitation(lastToken(store), deps));
      expect(accepted.scope).toEqual({ kind: 'event', id: eventId });
      const op = { kind: 'user', id: accepted.account.id } as const;
      expect(
        await deps.authorizer.can(op, 'timer.control', { kind: 'show', id: placed.showId }),
      ).toBe(true);
      expect(await deps.authorizer.can(op, 'room.manage', { kind: 'event', id: eventId })).toBe(
        false,
      );
    });
  });
});
