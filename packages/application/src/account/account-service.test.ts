import { AccountId, EventId, ManualClock, MINUTE_MS, ShowId } from '@klockr/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import { authenticateToken } from '../auth';
import { GrantAuthorizer } from '../auth/grant-authorizer';
import type { CommandContext } from '../command';
import { createEvent, createShowInEvent, duplicateShow, getShowStateWithContext } from '../event';
import { createQuickTimer, runShowTimerCommand } from '../show';
import {
  FakeTokenService,
  InMemoryIdempotencyStore,
  InMemoryStore,
  RecordingEventPublisher,
  SequentialIds,
} from '../testing';
import {
  authenticateSession,
  claimEvent,
  claimShow,
  getAccountOverview,
  logout,
  requestMagicLink,
  verifyMagicLink,
  type AccountDeps,
} from './account-service';

/** Narrow a value the test just established (instead of a non-null assertion). */
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

/** The token of the latest magic link e-mail in the outbox. */
function lastLinkToken(store: InMemoryStore): string {
  const text = store.outbox.at(-1)?.email.text ?? '';
  const match = /#token=(\S+)/.exec(text);
  if (!match?.[1]) throw new Error('no magic link in outbox');
  return match[1];
}

describe('M6 accounts: magic link login, sessions and claiming (application)', () => {
  let clock: ManualClock;
  let store: InMemoryStore;
  let deps: AccountDeps;

  beforeEach(() => {
    clock = new ManualClock(Date.UTC(2026, 11, 8, 9, 0));
    store = new InMemoryStore();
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
      events: new RecordingEventPublisher(),
      authorizer: new GrantAuthorizer({ grants: store, locator: store, clock }),
      eventStore: store,
      deviceStore: store,
      presence: { isConnected: () => false },
      accounts: store,
      claims: store,
      invitations: store,
      publicUrl: 'https://acc.klockr.live/',
    };
  });

  async function login(email = 'jan@example.com', returnTo?: string) {
    const requested = await requestMagicLink({ email, returnTo }, deps);
    if (!requested.ok) throw new Error(requested.error.message);
    const verified = await verifyMagicLink(lastLinkToken(store), deps);
    if (!verified.ok) throw new Error(verified.error.message);
    return verified.value;
  }

  async function anonymousShow() {
    const created = await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps);
    if (!created.ok) throw new Error('setup');
    const principal = await authenticateToken(created.value.ownerToken, 'owner', deps);
    if (!principal) throw new Error('setup');
    return { showId: ShowId(created.value.showId), owner: { actor: principal.actor } };
  }

  describe('magic link', () => {
    it('writes one e-mail with a link on the configured public origin (fragment token)', async () => {
      const result = await requestMagicLink({ email: ' Jan@Example.com ' }, deps);
      expect(result.ok).toBe(true);
      expect(store.outbox).toHaveLength(1);
      const mail = must(store.outbox[0]).email;
      expect(mail.to).toBe('jan@example.com');
      expect(mail.text).toContain('https://acc.klockr.live/auth/verify#token=klm_');
    });

    it('refuses without a configured public origin and validates the address', async () => {
      expect(
        await requestMagicLink({ email: 'jan@example.com' }, { ...deps, publicUrl: null }),
      ).toMatchObject({ ok: false, error: { code: 'not_configured' } });
      expect(await requestMagicLink({ email: 'nope' }, deps)).toMatchObject({
        ok: false,
        error: { code: 'validation_failed' },
      });
    });

    it('silently stops sending after the per-address limit (same answer)', async () => {
      for (let i = 0; i < 7; i++) {
        expect((await requestMagicLink({ email: 'jan@example.com' }, deps)).ok).toBe(true);
      }
      expect(store.outbox).toHaveLength(5);
      clock.advance(61 * MINUTE_MS);
      await requestMagicLink({ email: 'jan@example.com' }, deps);
      expect(store.outbox).toHaveLength(6);
    });

    it('creates the Account on first login and reuses it later; keeps a safe returnTo only', async () => {
      const first = await login('jan@example.com', '/show/abc/master');
      expect(first.returnTo).toBe('/show/abc/master');
      expect(first.account.email).toBe('jan@example.com');
      const second = await login('JAN@example.com', 'https://evil.example');
      expect(second.account.id).toBe(first.account.id);
      expect(second.returnTo).toBeNull();
      expect(store.accounts.size).toBe(1);
    });

    it('is single-use and expires after 15 minutes', async () => {
      await requestMagicLink({ email: 'jan@example.com' }, deps);
      const token = lastLinkToken(store);
      expect((await verifyMagicLink(token, deps)).ok).toBe(true);
      expect(await verifyMagicLink(token, deps)).toMatchObject({
        ok: false,
        error: { code: 'expired' },
      });

      await requestMagicLink({ email: 'jan@example.com' }, deps);
      const late = lastLinkToken(store);
      clock.advance(15 * MINUTE_MS);
      expect(await verifyMagicLink(late, deps)).toMatchObject({
        ok: false,
        error: { code: 'expired' },
      });
    });

    it('rejects unknown tokens and tokens of another kind', async () => {
      const show = await createQuickTimer({ durationMs: MINUTE_MS }, deps);
      if (!show.ok) throw new Error('setup');
      for (const token of ['klm_unknown1', show.value.ownerToken, show.value.boardShareToken]) {
        expect(await verifyMagicLink(token, deps)).toMatchObject({
          ok: false,
          error: { code: 'expired' },
        });
      }
    });
  });

  describe('sessions', () => {
    it('authenticates until logout or expiry', async () => {
      const { sessionToken, account } = await login();
      expect((await authenticateSession(sessionToken, deps))?.actor).toEqual({
        kind: 'user',
        id: account.id,
      });
      await logout(sessionToken, deps);
      expect(await authenticateSession(sessionToken, deps)).toBeNull();

      const again = await login();
      clock.advance(30 * 24 * 60 * MINUTE_MS);
      expect(await authenticateSession(again.sessionToken, deps)).toBeNull();
    });

    it('never accepts another credential kind as a session', async () => {
      const { showId } = await anonymousShow();
      expect(showId).toBeTruthy();
      expect(await authenticateSession('klo_test1', deps)).toBeNull();
      expect(await authenticateSession('kls_unknown', deps)).toBeNull();
    });
  });

  describe('claiming a Show', () => {
    it('requires the anonymous owner grant; makes the Show account-owned and audited', async () => {
      const { showId, owner } = await anonymousShow();
      const { account } = await login();
      const user: CommandContext = { actor: { kind: 'user', id: account.id } };

      // Before claiming the Account has no access to the Show.
      expect((await getShowStateWithContext(showId, user, deps)).ok).toBe(false);
      // An Account cannot claim on its own: it needs the anonymous owner credential.
      expect(await claimShow(showId, user, account.id, deps)).toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      });

      expect(await claimShow(showId, owner, account.id, deps)).toEqual({
        ok: true,
        value: { claimed: true, showIds: [showId] },
      });
      const show = await store.getShow(showId);
      expect(show).toMatchObject({ ownership: 'account', expiresAt: null, claimedAt: clock.now() });
      expect(store.audit.at(-1)).toMatchObject({
        action: 'show.claim',
        actor: { kind: 'user', id: account.id },
      });

      // Now the Account manages the Show from any browser…
      const state = await getShowStateWithContext(showId, user, deps);
      expect(state.ok && state.value.show.ownership).toBe('account');
      const item = state.ok ? must(must(state.value.queues[0]).items[0]).id : '';
      const started = await runShowTimerCommand(
        showId,
        { commandId: 'c1', type: 'timer.start', payload: { queueItemId: item } } as never,
        user,
        deps,
      );
      expect(started.ok).toBe(true);
      // …and the anonymous cookie keeps working until it expires on its own.
      expect((await getShowStateWithContext(showId, owner, deps)).ok).toBe(true);
      const overview = await getAccountOverview(account.id, deps);
      expect(overview.ok && overview.value.scopes.map((s) => [s.kind, s.id, s.grant.role])).toEqual(
        [['show', showId, 'owner']],
      );
    });

    it('is idempotent for the same Account and a conflict for another', async () => {
      const { showId, owner } = await anonymousShow();
      const jan = (await login('jan@example.com')).account;
      const piet = (await login('piet@example.com')).account;
      await claimShow(showId, owner, jan.id, deps);
      expect(await claimShow(showId, owner, jan.id, deps)).toEqual({
        ok: true,
        value: { claimed: false, showIds: [] },
      });
      expect(await claimShow(showId, owner, piet.id, deps)).toMatchObject({
        ok: false,
        error: { code: 'invalid_transition' },
      });
      expect(
        await claimShow(ShowId('00000000-0000-4000-8000-000000000999'), owner, jan.id, deps),
      ).toMatchObject({ ok: false, error: { code: 'not_found' } });
    });

    it('a Board share can never claim', async () => {
      const created = await createQuickTimer({ durationMs: MINUTE_MS }, deps);
      if (!created.ok) throw new Error('setup');
      const board = await authenticateToken(created.value.boardShareToken, 'board', deps);
      const { account } = await login();
      expect(
        await claimShow(
          ShowId(created.value.showId),
          { actor: must(board).actor },
          account.id,
          deps,
        ),
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    });
  });

  describe('claiming an Event', () => {
    async function anonymousEvent() {
      const created = await createEvent({ name: 'Congress', timeZone: 'Europe/Amsterdam' }, deps);
      if (!created.ok) throw new Error('setup');
      const principal = await authenticateToken(created.value.ownerToken, 'event', deps);
      return { eventId: EventId(created.value.eventId), owner: { actor: must(principal).actor } };
    }

    it('claims the Event and every anonymous Show placed in it', async () => {
      const { eventId, owner } = await anonymousEvent();
      const a = await createShowInEvent(eventId, { title: 'Main stage' }, owner, deps);
      const b = await createShowInEvent(eventId, { title: 'Room B' }, owner, deps);
      if (!a.ok || !b.ok) throw new Error('setup');
      const { account } = await login();
      const result = await claimEvent(eventId, owner, account.id, deps);
      expect(result).toEqual({
        ok: true,
        value: { claimed: true, showIds: [a.value.showId, b.value.showId] },
      });
      expect((await store.loadEvent(eventId))?.event).toMatchObject({ ownership: 'account' });
      for (const id of [a.value.showId, b.value.showId]) {
        expect(await store.getShow(ShowId(id))).toMatchObject({
          ownership: 'account',
          expiresAt: null,
        });
      }
      const overview = await getAccountOverview(account.id, deps);
      expect(overview.ok && overview.value.scopes).toHaveLength(3);
      expect(await claimEvent(eventId, owner, account.id, deps)).toEqual({
        ok: true,
        value: { claimed: false, showIds: [] },
      });
    });

    it('a Show created in a claimed Event is account-owned (no anonymous expiry)', async () => {
      const { eventId, owner } = await anonymousEvent();
      const { account } = await login();
      await claimEvent(eventId, owner, account.id, deps);
      const created = await createShowInEvent(eventId, { title: 'Late addition' }, owner, deps);
      if (!created.ok) throw new Error('setup');
      expect(await store.getShow(ShowId(created.value.showId))).toMatchObject({
        ownership: 'account',
        expiresAt: null,
      });
      const grants = await store.listMemberGrants({
        showId: ShowId(created.value.showId),
        eventId: null,
      });
      expect(grants.map((g) => [g.accountId, g.role])).toEqual([[account.id, 'owner']]);
    });
  });

  it('a Show duplicated by a logged-in Account belongs to that Account', async () => {
    const { showId, owner } = await anonymousShow();
    const { account } = await login();
    await claimShow(showId, owner, account.id, deps);
    const user: CommandContext = { actor: { kind: 'user', id: account.id } };
    const copy = await duplicateShow(showId, {}, user, deps);
    if (!copy.ok) throw new Error(copy.error.message);
    expect(await store.getShow(ShowId(copy.value.showId))).toMatchObject({ ownership: 'account' });
    expect((await getShowStateWithContext(ShowId(copy.value.showId), user, deps)).ok).toBe(true);
    expect(AccountId(account.id)).toBe(account.id);
  });
});
