import { AccountId, ManualClock, MINUTE_MS, ShowId } from '@klockr/domain';

const HOUR_MS = 60 * MINUTE_MS;
import { beforeEach, describe, expect, it } from 'vitest';
import { authenticateToken } from '../auth';
import { GrantAuthorizer } from '../auth/grant-authorizer';
import type { CommandContext } from '../command';
import { createQuickTimer } from '../show';
import {
  FakeTokenService,
  InMemoryIdempotencyStore,
  InMemoryLifecycle,
  InMemoryStore,
  RecordingEventPublisher,
  SequentialIds,
} from '../testing';
import {
  authenticateSession,
  claimShow,
  requestMagicLink,
  verifyMagicLink,
} from '../account/account-service';
import { createRoleLink } from '../account/collaboration-service';
import {
  endImpersonation,
  getSupportShow,
  listPlatformAudit,
  platformAdminOf,
  revokeGrantAsSupport,
  searchSupportAccounts,
  searchSupportShows,
  startImpersonation,
  type SupportDeps,
} from './support-service';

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

describe('M6 platform support (application)', () => {
  let clock: ManualClock;
  let store: InMemoryStore;
  let events: RecordingEventPublisher;
  let deps: SupportDeps;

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
      platformAdmins: ['support@klockr.example'],
      platform: store,
      lifecycle: new InMemoryLifecycle(),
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

  async function signIn(email: string) {
    value(await requestMagicLink({ email }, deps));
    const verified = value(await verifyMagicLink(lastToken(store), deps));
    return must(await authenticateSession(verified.sessionToken, deps));
  }

  async function support() {
    return must(platformAdminOf(await signIn('support@klockr.example'), deps));
  }

  it('only the own session of a configured Platform Admin is a support principal', async () => {
    const admin = await signIn('support@klockr.example');
    const jan = await signIn('jan@example.com');
    expect(platformAdminOf(admin, deps)?.email).toBe('support@klockr.example');
    expect(platformAdminOf(jan, deps)).toBeNull();
    expect(platformAdminOf(admin, { platformAdmins: [] })).toBeNull();
    // Platform Admin is not a Show capability.
    const { showId } = await claimedShow();
    const show = { kind: 'show', id: showId } as const;
    expect(await deps.authorizer.can(admin.actor, 'show.read', show)).toBe(false);
    expect(
      await deps.authorizer.can(
        { kind: 'platform_admin', id: admin.account.id },
        'show.read',
        show,
      ),
    ).toBe(false);
    // Non-admins get nothing from the support use cases.
    const refused = await searchSupportAccounts(jan.account, '', deps);
    expect(refused.ok ? null : refused.error.code).toBe('forbidden');
  });

  it('inspects accounts and Shows read-only; viewing a Show is audited, secrets never leave', async () => {
    const admin = await support();
    const { showId, scope, owner } = await claimedShow();
    value(await createRoleLink(scope, { role: 'operator', label: 'Stage left' }, owner, deps));
    const accounts = value(await searchSupportAccounts(admin, 'JAN@', deps)).accounts;
    expect(accounts.map((a) => a.email)).toEqual(['jan@example.com']);
    expect(accounts[0]?.platformAdmin).toBe(false);
    const shows = value(await searchSupportShows(admin, showId, deps)).shows;
    expect(shows.map((s) => s.id)).toEqual([showId]);
    const detail = value(await getSupportShow(admin, showId, deps));
    expect(detail.grants.map((g) => g.kind).sort()).toEqual(
      ['anonymous_owner', 'board_share', 'member', 'role_link'].sort(),
    );
    expect(detail.grants.find((g) => g.kind === 'member')?.accountEmail).toBe('jan@example.com');
    expect(JSON.stringify(detail)).not.toMatch(/tokenHash|klr_|klo_|klb_/);
    expect(store.platformAudit.map((a) => a.action)).toEqual(['support.show.view']);
  });

  it('revokes a compromised grant with a reason, audited in the Show and the platform trail', async () => {
    const admin = await support();
    const { scope, owner } = await claimedShow();
    const link = value(await createRoleLink(scope, { role: 'operator' }, owner, deps));
    const principal = must(await authenticateToken(link.roleLinkToken, 'role', deps));
    value(await revokeGrantAsSupport(admin, principal.grant.id, 'Link leaked in chat', deps));
    expect(await authenticateToken(link.roleLinkToken, 'role', deps)).toBeNull();
    const scoped = store.audit.find((a) => a.action === 'support.grant.revoke');
    expect(scoped?.actor).toEqual({ kind: 'platform_admin', id: admin.id });
    expect(scoped?.details).toMatchObject({ reason: 'Link leaked in chat' });
    expect(store.platformAudit.at(-1)?.action).toBe('support.grant.revoke');
    expect(events.events.some((e) => e.type === 'access.revoked')).toBe(true);
  });

  it('impersonation is explicit, time-boxed, attributable and ends on exit', async () => {
    const admin = await support();
    const { scope } = await claimedShow();
    const jan = must([...store.accounts.values()].find((a) => a.email === 'jan@example.com'));
    expect((await startImpersonation(admin, { accountId: jan.id, reason: 'x' }, deps)).ok).toBe(
      false,
    );
    expect(
      (await startImpersonation(admin, { accountId: admin.id, reason: 'Testing myself' }, deps)).ok,
    ).toBe(false);
    const started = value(
      await startImpersonation(admin, { accountId: jan.id, reason: 'Ticket 4711' }, deps),
    );
    expect(started.expiresAt).toBe(clock.now() + HOUR_MS);
    const acting = must(await authenticateSession(started.token, deps));
    expect(acting.account.id).toBe(jan.id);
    expect(acting.impersonator?.id).toBe(admin.id);
    expect(acting.actor).toEqual({ kind: 'user', id: jan.id, impersonatedBy: admin.id });
    // An impersonation session is never a support principal itself.
    expect(platformAdminOf(acting, deps)).toBeNull();

    // Actions act with the user's grants and stay attributable to the admin.
    value(await createRoleLink(scope, { role: 'viewer' }, { actor: acting.actor }, deps));
    expect(store.audit.at(-1)?.actor).toEqual({
      kind: 'user',
      id: jan.id,
      impersonatedBy: admin.id,
    });

    // Removing the admin from the configuration ends the impersonation at once.
    expect(await authenticateSession(started.token, { ...deps, platformAdmins: [] })).toBeNull();
    // It also ends on its own after an hour.
    clock.advance(HOUR_MS);
    expect(await authenticateSession(started.token, deps)).toBeNull();
    clock.advance(-HOUR_MS);

    value(await endImpersonation(admin, acting, deps));
    expect(await authenticateSession(started.token, deps)).toBeNull();
    expect(value(await listPlatformAudit(admin, deps)).events.map((e) => e.action)).toEqual([
      'support.impersonation.end',
      'support.impersonation.start',
    ]);
  });
});
