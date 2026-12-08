import { AccountId, ManualClock, MINUTE_MS, ShowId } from '@klockr/domain';

const HOUR_MS = 60 * MINUTE_MS;
import { beforeEach, describe, expect, it } from 'vitest';
import { authenticateToken, describeAccess } from '../auth';
import { GrantAuthorizer } from '../auth/grant-authorizer';
import type { CommandContext } from '../command';
import { createQuickTimer } from '../show';
import {
  FakeTokenService,
  InMemoryIdempotencyStore,
  InMemoryStore,
  RecordingEventPublisher,
  SequentialIds,
} from '../testing';
import { claimShow, requestMagicLink, verifyMagicLink, type AccountDeps } from './account-service';
import {
  createApiCredential,
  listApiCredentials,
  revokeApiCredential,
} from './api-credential-service';
import { createRoleLink } from './collaboration-service';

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

describe('M6 API credentials (application)', () => {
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

  it('an Owner with an Account issues a scoped credential; the secret authenticates as api_token', async () => {
    const { showId, scope, owner } = await claimedShow();
    const created = value(
      await createApiCredential(
        scope,
        { label: 'Companion', scopes: ['timer.control', 'show.read'] },
        owner,
        deps,
      ),
    );
    expect(created.apiToken).toMatch(/^kla_/);
    expect(created.apiCredential.scopes).toEqual(['show.read', 'timer.control']);
    const principal = must(await authenticateToken(created.apiToken, 'api', deps));
    expect(principal.actor.kind).toBe('api_token');
    const show = { kind: 'show', id: showId } as const;
    expect(await deps.authorizer.can(principal.actor, 'timer.control', show)).toBe(true);
    expect(await deps.authorizer.can(principal.actor, 'show.read', show)).toBe(true);
    expect(await deps.authorizer.can(principal.actor, 'item.control', show)).toBe(false);
    expect(await deps.authorizer.can(principal.actor, 'queue.manage', show)).toBe(false);
    const access = must(await describeAccess(principal.actor, show, deps));
    expect(access.via).toBe('api');
    expect(access.label).toBe('Companion');
    // Never usable on another channel, and other secrets never authenticate as API credentials.
    expect(await authenticateToken(created.apiToken, 'owner', deps)).toBeNull();
    const link = value(await createRoleLink(scope, { role: 'operator' }, owner, deps));
    expect(await authenticateToken(link.roleLinkToken, 'api', deps)).toBeNull();
    expect(store.audit.some((a) => a.action === 'api_credential.create')).toBe(true);
  });

  it('anonymous owners, role links and non-owner members cannot manage credentials', async () => {
    const anon = await anonymousShow();
    const refused = await createApiCredential(
      anon.scope,
      { label: 'x', scopes: ['show.read'] },
      anon.owner,
      deps,
    );
    expect(refused.ok).toBe(false);

    const { scope, owner } = await claimedShow();
    const link = value(await createRoleLink(scope, { role: 'master' }, owner, deps));
    const viaLink = must(await authenticateToken(link.roleLinkToken, 'role', deps));
    expect(
      (await createApiCredential(scope, { label: 'x', scopes: ['show.read'] }, viaLink, deps)).ok,
    ).toBe(false);
    expect((await listApiCredentials(scope, viaLink, deps)).ok).toBe(false);
  });

  it('rejects unknown or empty scopes and an empty name', async () => {
    const { scope, owner } = await claimedShow();
    for (const input of [
      { label: 'x', scopes: [] },
      { label: 'x', scopes: ['queue.manage'] },
      { label: '  ', scopes: ['show.read'] },
    ]) {
      const result = await createApiCredential(scope, input, owner, deps);
      expect(result.ok ? null : result.error.code).toBe('validation_failed');
    }
  });

  it('revocation takes effect at once and is listed no more', async () => {
    const { scope, owner } = await claimedShow();
    const created = value(
      await createApiCredential(
        scope,
        { label: 'Stream Deck', scopes: ['show.read'] },
        owner,
        deps,
      ),
    );
    expect(value(await listApiCredentials(scope, owner, deps)).apiCredentials).toHaveLength(1);
    value(await revokeApiCredential(scope, created.apiCredential.id, owner, deps));
    expect(await authenticateToken(created.apiToken, 'api', deps)).toBeNull();
    expect(value(await listApiCredentials(scope, owner, deps)).apiCredentials).toHaveLength(0);
    expect(events.events.some((e) => e.type === 'access.revoked')).toBe(true);
    const other = await claimedShow();
    const wrongScope = await revokeApiCredential(
      other.scope,
      created.apiCredential.id,
      owner,
      deps,
    );
    expect(wrongScope.ok).toBe(false);
  });

  it('does not expire with time', async () => {
    const { scope, owner } = await claimedShow();
    const created = value(
      await createApiCredential(scope, { label: 'Bitfocus', scopes: ['show.read'] }, owner, deps),
    );
    clock.advance(400 * 24 * HOUR_MS);
    expect(await authenticateToken(created.apiToken, 'api', deps)).not.toBeNull();
  });
});
