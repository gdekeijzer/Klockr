import { ManualClock, MINUTE_MS, ShowId } from '@klockr/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApiCredential } from '../account/api-credential-service';
import {
  authenticateSession,
  claimShow,
  requestMagicLink,
  verifyMagicLink,
} from '../account/account-service';
import { authenticateToken } from '../auth';
import { GrantAuthorizer } from '../auth/grant-authorizer';
import { createQuickTimer } from '../show';
import {
  FakeSecretBox,
  FakeTokenService,
  FakeTotp,
  InMemoryIdempotencyStore,
  InMemoryLifecycle,
  InMemoryStore,
  RecordingEventPublisher,
  SequentialIds,
  testStaffContext,
} from '../testing';
import {
  deleteAccount,
  getAccountDetail,
  restoreAccount,
  type AccountAdminDeps,
} from './account-admin-service';
import {
  getScopeDetail,
  listAccess,
  listScopes,
  restoreScope,
  revokeAllAccess,
  softDeleteScope,
  transferOwnership,
  type ScopeAdminDeps,
} from './scope-admin-service';
import type { SupportDeps } from './support-service';

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

function value<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const code = (result: { ok: true } | { ok: false; error: { code: string } }) =>
  result.ok ? 'ok' : result.error.code;

function lastToken(store: InMemoryStore): string {
  const match = /#token=(\S+)/.exec(store.outbox.at(-1)?.email.text ?? '');
  return must(match?.[1]);
}

describe('V1.1 slice 11c: Shows/Events, ownership and account deletion (application)', () => {
  let clock: ManualClock;
  let store: InMemoryStore;
  let events: RecordingEventPublisher;
  let deps: SupportDeps & AccountAdminDeps & ScopeAdminDeps;

  beforeEach(() => {
    clock = new ManualClock(Date.UTC(2026, 11, 10, 9, 0));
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
      staff: store,
      totp: new FakeTotp(),
      secretBox: new FakeSecretBox(),
      bootstrapAdmins: ['support@klockr.example'],
      platform: store,
      accountAdmin: store,
      scopeAdmin: store,
      lifecycle: new InMemoryLifecycle(),
    };
  });

  const admin = () =>
    testStaffContext('admin', { id: 'admin-1', email: 'admin@klockr.example' }, clock.now());
  const supporter = () =>
    testStaffContext('support', { id: 'support-1', email: 'support@klockr.example' }, clock.now());

  async function signIn(email: string) {
    value(await requestMagicLink({ email }, deps));
    const verified = value(await verifyMagicLink(lastToken(store), deps));
    return { token: verified.sessionToken, account: verified.account };
  }

  /** jan@example.com owns a claimed Show with an API credential. */
  async function owner() {
    const created = value(await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps));
    const principal = must(await authenticateToken(created.ownerToken, 'owner', deps));
    const showId = ShowId(created.showId);
    const jan = await signIn('jan@example.com');
    value(await claimShow(showId, { actor: principal.actor }, jan.account.id, deps));
    const api = value(
      await createApiCredential(
        { showId, eventId: null },
        { label: 'Companion', scopes: ['timer.control'] },
        { actor: { kind: 'user', id: jan.account.id } },
        deps,
      ),
    );
    return { ...jan, showId, apiToken: api.apiToken };
  }

  const show = (id: string) => ({ kind: 'show' as const, id });
  const REASON = 'Ticket 42 from the customer';

  it('finds Shows by owner e-mail and shows the live impact; the view is audited', async () => {
    const jan = await owner();
    const found = value(
      await listScopes(supporter(), { query: 'jan@', kind: 'all', state: 'all', offset: 0 }, deps),
    );
    expect(found.scopes.map((s) => s.id)).toEqual([jan.showId]);
    expect(found.scopes[0]?.owners).toEqual(['jan@example.com']);
    const detail = value(await getScopeDetail(supporter(), show(jan.showId), deps));
    expect(detail.counts.queues).toBe(1);
    expect(detail.counts.items).toBe(1);
    expect(detail.grants.map((g) => g.kind)).toContain('api_credential');
    expect(store.platformAudit.at(-1)?.action).toBe('support.scope.view');
  });

  it('soft-deletes and restores a saved Show (Admin, step-up, reason); Support may not', async () => {
    const jan = await owner();
    const input = { ...show(jan.showId), reason: REASON };
    expect(code(await softDeleteScope(supporter(), input, deps))).toBe('forbidden');
    expect(code(await softDeleteScope(admin(), { ...input, reason: 'x' }, deps))).toBe(
      'validation_failed',
    );
    value(await softDeleteScope(admin(), input, deps));
    expect(events.events.at(-1)).toMatchObject({
      type: 'scopes.deleted',
      effect: { showIds: [jan.showId] },
    });
    expect(await deps.accounts.listAccountScopes(jan.account.id, clock.now())).toEqual([]);
    const deleted = value(
      await listScopes(admin(), { query: '', kind: 'all', state: 'deleted', offset: 0 }, deps),
    );
    expect(deleted.total).toBe(1);
    value(await restoreScope(admin(), input, deps));
    expect(await deps.accounts.listAccountScopes(jan.account.id, clock.now())).toHaveLength(1);
  });

  it('transfers ownership; the previous owner stays Master and both are told', async () => {
    const jan = await owner();
    const piet = await signIn('piet@example.com');
    const mails = store.outbox.length;
    const input = {
      ...show(jan.showId),
      fromAccountId: jan.account.id,
      toEmail: 'piet@example.com',
      previousOwner: 'master' as const,
      reason: REASON,
    };
    expect(code(await transferOwnership(supporter(), input, deps))).toBe('forbidden');
    expect(
      code(await transferOwnership(admin(), { ...input, toEmail: 'nobody@example.com' }, deps)),
    ).toBe('validation_failed');
    value(await transferOwnership(admin(), input, deps));
    expect((await deps.scopeAdmin.listOwners('show', jan.showId)).map((o) => o.email)).toEqual([
      'piet@example.com',
    ]);
    const janScopes = await deps.accounts.listAccountScopes(jan.account.id, clock.now());
    expect(janScopes.map((s) => s.grant.role)).toEqual(['master']);
    expect(store.outbox.slice(mails).map((m) => m.email.to)).toEqual([
      'piet@example.com',
      'jan@example.com',
    ]);
    expect(events.events.at(-1)).toMatchObject({
      type: 'access.changed',
      accountIds: [jan.account.id, piet.account.id],
    });
    expect(store.audit.at(-1)?.action).toBe('support.ownership.transfer');
    // jan is no owner any more: a second transfer from jan is refused.
    expect(code(await transferOwnership(admin(), input, deps))).toBe('validation_failed');
  });

  it('refuses to transfer an anonymous Show', async () => {
    const created = value(await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps));
    const piet = await signIn('piet@example.com');
    const result = await transferOwnership(
      admin(),
      {
        ...show(created.showId),
        fromAccountId: piet.account.id,
        toEmail: 'piet@example.com',
        previousOwner: 'remove',
        reason: REASON,
      },
      deps,
    );
    expect(code(result)).toBe('validation_failed');
  });

  it('revokes every API credential of a Show at once', async () => {
    const jan = await owner();
    expect(await authenticateToken(jan.apiToken, 'api', deps)).not.toBeNull();
    const revoked = value(
      await revokeAllAccess(
        supporter(),
        { ...show(jan.showId), type: 'api_credential', reason: REASON },
        deps,
      ),
    );
    expect(revoked.revoked).toBe(1);
    expect(await authenticateToken(jan.apiToken, 'api', deps)).toBeNull();
    const access = value(
      await listAccess(
        supporter(),
        { type: 'api_credential', status: 'revoked', query: '', offset: 0 },
        deps,
      ),
    );
    expect(access.rows).toHaveLength(1);
  });

  it('deletes an Account only with a decision per sole-owned Show; restore undoes it', async () => {
    const jan = await owner();
    await signIn('piet@example.com');
    const base = { accountId: jan.account.id, reason: REASON };
    expect(code(await deleteAccount(supporter(), { ...base, plan: [] }, deps))).toBe('forbidden');
    expect(code(await deleteAccount(admin(), { ...base, plan: [] }, deps))).toBe(
      'validation_failed',
    );
    const detail = value(await getAccountDetail(admin(), jan.account.id, deps));
    expect(detail.scopes[0]?.soleOwner).toBe(true);

    value(
      await deleteAccount(
        admin(),
        { ...base, plan: [{ ...show(jan.showId), action: 'delete' }] },
        deps,
      ),
    );
    expect(await authenticateSession(jan.token, deps)).toBeNull();
    expect(store.outbox.at(-1)?.email.to).toBe('jan@example.com');
    const before = store.outbox.length;
    value(await requestMagicLink({ email: 'jan@example.com' }, deps));
    expect(store.outbox.length).toBe(before);
    expect(must(await deps.scopeAdmin.findScope('show', jan.showId)).deletedAt).not.toBeNull();
    const deleted = value(await getAccountDetail(admin(), jan.account.id, deps));
    expect(deleted.account.purgeAt).toBe(clock.now() + 30 * 24 * 60 * MINUTE_MS);

    const restored = value(await restoreAccount(admin(), base, deps));
    expect(restored).toEqual({ memberships: 1, scopes: 1 });
    expect(must(await deps.scopeAdmin.findScope('show', jan.showId)).deletedAt).toBeNull();
    const again = await signIn('jan@example.com');
    expect(again.account.id).toBe(jan.account.id);
  });

  it('hands sole-owned Shows to another Account when deleting; transfers are final', async () => {
    const jan = await owner();
    const piet = await signIn('piet@example.com');
    const base = { accountId: jan.account.id, reason: REASON };
    expect(
      code(
        await deleteAccount(
          admin(),
          {
            ...base,
            plan: [{ ...show(jan.showId), action: 'transfer', toEmail: 'jan@example.com' }],
          },
          deps,
        ),
      ),
    ).toBe('validation_failed');
    value(
      await deleteAccount(
        admin(),
        {
          ...base,
          plan: [{ ...show(jan.showId), action: 'transfer', toEmail: 'piet@example.com' }],
        },
        deps,
      ),
    );
    expect((await deps.scopeAdmin.listOwners('show', jan.showId)).map((o) => o.email)).toEqual([
      'piet@example.com',
    ]);
    expect(events.events).toContainEqual(
      expect.objectContaining({ type: 'access.changed', accountIds: [piet.account.id] }),
    );
    // The API credential belongs to the Show and keeps working for the new owner.
    expect(await authenticateToken(jan.apiToken, 'api', deps)).not.toBeNull();
    value(await restoreAccount(admin(), base, deps));
    expect((await deps.scopeAdmin.listOwners('show', jan.showId)).map((o) => o.email)).toEqual([
      'piet@example.com',
    ]);
  });

  it('never deletes oneself or staff', async () => {
    const ctx = admin();
    store.accounts.set(ctx.account.id, ctx.account);
    expect(
      code(await deleteAccount(ctx, { accountId: ctx.account.id, reason: REASON, plan: [] }, deps)),
    ).toBe('validation_failed');
  });
});
