import { AccountId, ManualClock, MINUTE_MS, ShowId } from '@klockr/domain';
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
  blockAccount,
  confirmEmailChange,
  getAccountDetail,
  listAccounts,
  requestEmailChange,
  signOutEverywhere,
  unblockAccount,
  type AccountAdminDeps,
} from './account-admin-service';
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

describe('V1.1 slice 11b: account administration (application)', () => {
  let clock: ManualClock;
  let store: InMemoryStore;
  let events: RecordingEventPublisher;
  let deps: SupportDeps & AccountAdminDeps;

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

  it('lists Accounts with filters and paging; the detail view is audited and holds no secrets', async () => {
    const jan = await owner();
    await signIn('piet@example.com');
    const all = value(await listAccounts(admin(), { query: '', status: 'all', offset: 0 }, deps));
    expect(all.total).toBe(2);
    const byId = value(
      await listAccounts(admin(), { query: jan.account.id, status: 'all', offset: 0 }, deps),
    );
    expect(byId.accounts.map((a) => a.email)).toEqual(['jan@example.com']);
    const page2 = value(await listAccounts(admin(), { query: '', status: 'all', offset: 1 }, deps));
    expect(page2.accounts).toHaveLength(1);

    const detail = value(await getAccountDetail(supporter(), jan.account.id, deps));
    expect(detail.scopes).toEqual([
      expect.objectContaining({ kind: 'show', id: jan.showId, role: 'owner' }),
    ]);
    expect(detail.sessions).toHaveLength(1);
    expect(detail.apiCredentials).toEqual([
      expect.objectContaining({ label: 'Companion', active: true, apiScopes: ['timer.control'] }),
    ]);
    expect(JSON.stringify(detail)).not.toMatch(/kla_|kls_|tokenHash/);
    expect(store.platformAudit.at(-1)?.action).toBe('support.account.view');
  });

  it('signs an Account out everywhere (Support may), with a reason', async () => {
    const jan = await owner();
    await signIn('jan@example.com');
    expect(
      code(await signOutEverywhere(supporter(), { accountId: jan.account.id, reason: 'x' }, deps)),
    ).toBe('validation_failed');
    const result = value(
      await signOutEverywhere(
        supporter(),
        { accountId: jan.account.id, reason: 'Lost laptop, ticket 7' },
        deps,
      ),
    );
    expect(result.sessions).toBe(2);
    expect(await authenticateSession(jan.token, deps)).toBeNull();
    expect(events.events.map((e) => e.type)).toContain('account.signed_out');
    expect(store.platformAudit.at(-1)).toMatchObject({
      action: 'account.sessions.revoke',
      details: { reason: 'Lost laptop, ticket 7' },
    });
  });

  it('blocks: no sign-in, no sessions, API keys paused while every owner is blocked; Boards keep working', async () => {
    const jan = await owner();
    const input = { accountId: jan.account.id, reason: 'Abuse report 12' };
    expect(code(await blockAccount(supporter(), input, deps))).toBe('forbidden');
    const stale = {
      ...admin(),
      session: { ...admin().session, stepUpAt: clock.now() - 11 * MINUTE_MS },
    };
    expect(code(await blockAccount(stale, input, deps))).toBe('step_up_required');

    value(await blockAccount(admin(), input, deps));
    expect(await authenticateSession(jan.token, deps)).toBeNull();
    expect(await authenticateToken(jan.apiToken, 'api', deps)).toBeNull();
    // No new magic link, and an old one is refused.
    const before = store.outbox.length;
    value(await requestMagicLink({ email: 'jan@example.com' }, deps));
    expect(store.outbox.length).toBe(before);
    const detail = value(await getAccountDetail(admin(), jan.account.id, deps));
    expect(detail.account.blockedReason).toBe('Abuse report 12');
    const blocked = value(
      await listAccounts(admin(), { query: '', status: 'blocked', offset: 0 }, deps),
    );
    expect(blocked.accounts.map((a) => a.email)).toEqual(['jan@example.com']);

    value(await unblockAccount(admin(), { ...input, reason: 'Resolved, ticket 12' }, deps));
    expect(await authenticateToken(jan.apiToken, 'api', deps)).not.toBeNull();
    await signIn('jan@example.com');
    expect(store.platformAudit.map((a) => a.action)).toEqual(
      expect.arrayContaining(['account.block', 'account.unblock']),
    );
  });

  it('never restricts oneself, staff without staff.manage, or the last Owner', async () => {
    const own = admin();
    store.accounts.set(own.account.id, own.account);
    expect(
      code(await blockAccount(own, { accountId: own.account.id, reason: 'Testing self' }, deps)),
    ).toBe('validation_failed');
    const staffMember = await signIn('ops@klockr.example');
    store.staff.set(staffMember.account.id, {
      accountId: staffMember.account.id,
      email: 'ops@klockr.example',
      role: 'owner',
      status: 'active',
      totpEnrolledAt: 0,
      addedBy: null,
      createdAt: 0,
      updatedAt: 0,
      lastSignInAt: null,
      totpSecret: null,
      totpPendingSecret: null,
      totpLastStep: null,
      recoveryCodeHashes: [],
      codeFailures: 0,
      codeLockedUntil: null,
    });
    const input = { accountId: staffMember.account.id, reason: 'Testing staff' };
    expect(code(await blockAccount(own, input, deps))).toBe('forbidden');
    const ownerCtx = testStaffContext(
      'owner',
      { id: 'owner-2', email: 'o@klockr.example' },
      clock.now(),
    );
    expect(code(await blockAccount(ownerCtx, input, deps))).toBe('validation_failed');
  });

  it('changes the e-mail address only after the new address confirms; the old one is told', async () => {
    const jan = await owner();
    await signIn('taken@example.com');
    const input = { accountId: jan.account.id, reason: 'Customer request 3' };
    expect(
      code(await requestEmailChange(admin(), { ...input, email: 'taken@example.com' }, deps)),
    ).toBe('validation_failed');
    value(await requestEmailChange(admin(), { ...input, email: 'Jan.New@Example.com' }, deps));
    expect(store.outbox.at(-1)?.email.to).toBe('jan.new@example.com');
    const token = lastToken(store);
    const detail = value(await getAccountDetail(admin(), jan.account.id, deps));
    expect(detail.pendingEmailChange?.newEmail).toBe('jan.new@example.com');

    expect(value(await confirmEmailChange(token, deps)).email).toBe('jan.new@example.com');
    expect(store.outbox.at(-1)?.email.to).toBe('jan@example.com');
    expect(code(await confirmEmailChange(token, deps))).toBe('expired');
    expect((await deps.accounts.findAccountById(jan.account.id))?.email).toBe(
      'jan.new@example.com',
    );
    expect(store.platformAudit.map((a) => a.action)).toEqual(
      expect.arrayContaining(['account.email.change_requested', 'account.email.changed']),
    );
  });

  it('lets an e-mail change link expire after 24 hours', async () => {
    const jan = await owner();
    value(
      await requestEmailChange(
        admin(),
        { accountId: jan.account.id, email: 'later@example.com', reason: 'Customer request 4' },
        deps,
      ),
    );
    const token = lastToken(store);
    clock.advance(24 * 60 * MINUTE_MS);
    expect(code(await confirmEmailChange(token, deps))).toBe('expired');
    expect(AccountId(jan.account.id)).toBe(jan.account.id);
  });
});
