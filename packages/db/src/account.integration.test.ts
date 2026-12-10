import {
  authenticateSession,
  authenticateToken,
  claimEvent,
  acceptMemberInvitation,
  changeMemberRole,
  claimShow,
  createEvent,
  createApiCredential,
  createRoleLink,
  endImpersonation,
  getSupportOverview,
  getSupportShow,
  listPlatformAudit,
  revokeGrantAsSupport,
  listAccounts,
  listScopes,
  getScopeDetail,
  transferOwnership,
  revokeAllAccess,
  listAccess,
  softDeleteScope,
  restoreScope,
  deleteAccount,
  restoreAccount,
  blockAccount,
  unblockAccount,
  signOutEverywhere,
  requestEmailChange,
  confirmEmailChange,
  getAccountDetail,
  startImpersonation,
  describeAccess,
  listApiCredentials,
  revokeApiCredential,
  inviteMember,
  listMembers,
  listRoleLinks,
  redeemRoleLink,
  revokeRoleLink,
  createQuickTimer,
  createShowInEvent,
  getAccountOverview,
  getShowStateWithContext,
  GrantAuthorizer,
  requestMagicLink,
  verifyMagicLink,
  authenticatePlatform,
  signInPlatform,
  setStaffSuspended,
  type AccountDeps,
  type StaffRecord,
} from '@klockr/application';
import {
  FakeSecretBox,
  FakeTokenService,
  FakeTotp,
  RecordingEventPublisher,
} from '@klockr/application/testing';
import { AccountId, EventId, ManualClock, MINUTE_MS, ShowId } from '@klockr/domain';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAccountAdminStore } from './account-admin-store';
import { PgScopeAdminStore } from './scope-admin-store';
import { PgAccountStore } from './account-store';
import { PgLifecycleStore } from './lifecycle-store';
import { PgPlatformStore } from './platform-store';
import { PgPlatformStaffStore } from './staff-store';
import { createDatabase, type DatabaseHandle } from './client';
import { migrationsFolder, runMigrations } from './migrate';
import { PgIdempotencyStore, PgShowStore } from './repositories';

/** Narrow a value the test just established (instead of a non-null assertion). */
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

const url = process.env.DATABASE_URL ?? 'postgres://klockr:klockr@localhost:54329/klockr_dev';
const handle = createDatabase(url);
const tokens = new FakeTokenService(randomUUID().slice(0, 8));

beforeAll(async () => {
  await runMigrations(handle);
});
afterAll(async () => {
  await handle.close();
});

/** An active, enrolled staff record whose TOTP secret is `S1` (FakeSecretBox / FakeTotp). */
function staffRecord(
  accountId: AccountId,
  email: string,
  role: StaffRecord['role'],
  now: number,
): StaffRecord {
  return {
    accountId,
    email,
    role,
    status: 'active',
    totpEnrolledAt: now,
    addedBy: null,
    createdAt: now,
    updatedAt: now,
    lastSignInAt: null,
    totpSecret: 'sealed:S1',
    totpPendingSecret: null,
    totpLastStep: null,
    recoveryCodeHashes: ['h1', 'h2'],
    codeFailures: 0,
    codeLockedUntil: null,
  };
}

/** Fresh adapters per call = a server restart (nothing kept in memory). */
function services(clock: ManualClock, db: DatabaseHandle = handle): AccountDeps {
  const store = new PgShowStore(db.db);
  const accounts = new PgAccountStore(db.db);
  return {
    clock,
    shows: store,
    state: store,
    timers: store,
    grants: store,
    audit: store,
    locator: store,
    tokens,
    ids: { uuid: () => randomUUID() },
    idempotency: new PgIdempotencyStore(db.db),
    events: new RecordingEventPublisher(),
    authorizer: new GrantAuthorizer({ grants: store, locator: store, clock }),
    eventStore: store,
    deviceStore: store,
    presence: { isConnected: () => false },
    accounts,
    claims: accounts,
    invitations: accounts,
    publicUrl: 'http://localhost:3000',
  };
}

/** Read the newest magic link token for an address from the outbox (as the worker would send). */
async function linkTokenFor(email: string): Promise<string> {
  const { rows } = await handle.pool.query<{ body: string }>(
    'select body from email_outbox where recipient = $1 order by created_at desc limit 1',
    [email],
  );
  const match = /#token=(\S+)/.exec(rows[0]?.body ?? '');
  if (!match?.[1]) throw new Error('no magic link');
  return match[1];
}

const uniqueEmail = () => `user-${randomUUID().slice(0, 8)}@example.com`;

describe('M6 accounts on PostgreSQL', () => {
  const clock = new ManualClock(Date.UTC(2026, 11, 8, 9, 0));

  async function login(email: string) {
    clock.advance(1_000); // newest-first lookup of the outbox needs distinct timestamps
    expect((await requestMagicLink({ email }, services(clock))).ok).toBe(true);
    const verified = await verifyMagicLink(
      await linkTokenFor(email.toLowerCase()),
      services(clock),
    );
    if (!verified.ok) throw new Error(verified.error.message);
    return verified.value;
  }

  it('stores only hashes; login creates the Account once and survives a restart', async () => {
    const email = uniqueEmail();
    const first = await login(email);
    const second = await login(email.toUpperCase());
    expect(second.account.id).toBe(first.account.id);
    const { rows } = await handle.pool.query<{ token_hash: string }>(
      'select token_hash from account_sessions where account_id = $1',
      [first.account.id],
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => !r.token_hash.includes(first.sessionToken))).toBe(true);
    const authenticated = await authenticateSession(first.sessionToken, services(clock));
    expect(authenticated?.account.email).toBe(email);
  });

  it('a magic link can be consumed by only one of two concurrent requests', async () => {
    const email = uniqueEmail();
    await requestMagicLink({ email }, services(clock));
    const token = await linkTokenFor(email);
    const results = await Promise.all([
      verifyMagicLink(token, services(clock)),
      verifyMagicLink(token, services(clock)),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const { rows } = await handle.pool.query<{ n: number }>(
      'select count(*)::int as n from accounts where email = $1',
      [email],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('claims a Show and an Event (with its Shows) atomically; the Account manages them', async () => {
    const deps = services(clock);
    const { account } = await login(uniqueEmail());
    const user = { actor: { kind: 'user' as const, id: account.id } };

    const quick = await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps);
    if (!quick.ok) throw new Error('setup');
    const owner = await authenticateToken(quick.value.ownerToken, 'owner', deps);
    const showId = ShowId(quick.value.showId);
    expect(await claimShow(showId, { actor: must(owner).actor }, account.id, deps)).toMatchObject({
      ok: true,
      value: { claimed: true },
    });
    expect(await new PgShowStore(handle.db).getShow(showId)).toMatchObject({
      ownership: 'account',
      expiresAt: null,
    });
    expect((await getShowStateWithContext(showId, user, services(clock))).ok).toBe(true);

    const event = await createEvent({ name: 'Congress', timeZone: 'Europe/Amsterdam' }, deps);
    if (!event.ok) throw new Error('setup');
    const eventOwner = await authenticateToken(event.value.ownerToken, 'event', deps);
    const inside = await createShowInEvent(
      event.value.eventId,
      { title: 'Main stage' },
      { actor: must(eventOwner).actor },
      deps,
    );
    if (!inside.ok) throw new Error('setup');
    const claimed = await claimEvent(
      EventId(event.value.eventId),
      { actor: must(eventOwner).actor },
      account.id,
      services(clock),
    );
    expect(claimed).toEqual({ ok: true, value: { claimed: true, showIds: [inside.value.showId] } });
    const loaded = await new PgShowStore(handle.db).loadEvent(EventId(event.value.eventId));
    expect(loaded?.event).toMatchObject({ ownership: 'account', claimedAt: clock.now() });

    const overview = await getAccountOverview(account.id, services(clock));
    expect(
      overview.ok && overview.value.scopes.map((s) => [s.kind, s.title, s.grant.role]).sort(),
    ).toEqual([
      ['event', 'Congress', 'owner'],
      ['show', 'Main stage', 'owner'],
      ['show', 'Quick Timer', 'owner'],
    ]);
    const { rows } = await handle.pool.query<{ action: string }>(
      `select action from audit_events where actor_kind = 'user' and actor_id = $1 order by seq`,
      [account.id],
    );
    expect(rows.map((r) => r.action)).toEqual(['show.claim', 'event.claim', 'show.claim']);

    // A second claim by another Account is rejected by the database compare-and-set as well.
    const other = await login(uniqueEmail());
    expect(
      await new PgAccountStore(handle.db).claimShow(
        showId,
        clock.now(),
        {
          id: randomUUID() as never,
          kind: 'member',
          showId,
          eventId: null,
          boardId: null,
          label: null,
          accountId: other.account.id,
          role: 'owner',
          createdAt: clock.now(),
          expiresAt: null,
          revokedAt: null,
        },
        [],
      ),
    ).toMatchObject({ ok: false, error: { code: 'invalid_transition' } });
  });

  it('the outbox hands each e-mail to one worker and erases the body once sent', async () => {
    const email = uniqueEmail();
    await requestMagicLink({ email }, services(clock));
    const store = new PgAccountStore(handle.db);
    const later = clock.now() + MINUTE_MS;
    const [a, b] = await Promise.all([
      store.takePending(500, later),
      store.takePending(500, later),
    ]);
    const mine = [...a, ...b].filter((m) => m.to === email);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.text).toContain('#token=');
    // Leased: not handed out again right away.
    expect((await store.takePending(500, later)).some((m) => m.to === email)).toBe(false);
    await store.markSent(must(mine[0]).id, later);
    const { rows } = await handle.pool.query<{ body: string | null; sent_at: Date | null }>(
      'select body, sent_at from email_outbox where id = $1',
      [must(mine[0]).id],
    );
    expect(rows[0]).toMatchObject({ body: null });
    expect(rows[0]?.sent_at).not.toBeNull();
  });
});

describe('M6 collaboration on PostgreSQL', () => {
  const clock = new ManualClock(Date.UTC(2026, 11, 9, 9, 0));

  async function tokenFor(email: string): Promise<string> {
    clock.advance(1_000);
    return linkTokenFor(email);
  }

  async function claimedShow() {
    const deps = services(clock);
    const email = uniqueEmail();
    clock.advance(1_000);
    await requestMagicLink({ email }, deps);
    const verified = await verifyMagicLink(await linkTokenFor(email), deps);
    if (!verified.ok) throw new Error('setup');
    const quick = await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps);
    if (!quick.ok) throw new Error('setup');
    const anon = must(await authenticateToken(quick.value.ownerToken, 'owner', deps));
    const showId = ShowId(quick.value.showId);
    await claimShow(showId, { actor: anon.actor }, verified.value.account.id, deps);
    return {
      showId,
      scope: { showId, eventId: null },
      owner: { actor: { kind: 'user' as const, id: verified.value.account.id } },
    };
  }

  it('an API credential stores its scopes, authenticates on its own channel and is revoked at once', async () => {
    const { showId, scope, owner } = await claimedShow();
    const deps = services(clock);
    const created = await createApiCredential(
      scope,
      { label: 'Companion', scopes: ['timer.control', 'show.read'] },
      owner,
      deps,
    );
    if (!created.ok) throw new Error(created.error.message);
    const principal = must(await authenticateToken(created.value.apiToken, 'api', deps));
    expect(principal.grant).toMatchObject({
      kind: 'api_credential',
      label: 'Companion',
      apiScopes: ['show.read', 'timer.control'],
      expiresAt: null,
    });
    const show = { kind: 'show', id: showId } as const;
    expect(await deps.authorizer.can(principal.actor, 'timer.control', show)).toBe(true);
    expect(await deps.authorizer.can(principal.actor, 'item.control', show)).toBe(false);
    const listed = await listApiCredentials(scope, owner, deps);
    expect(listed.ok && listed.value.apiCredentials.map((c) => c.label)).toEqual(['Companion']);
    const revoked = await revokeApiCredential(scope, created.value.apiCredential.id, owner, deps);
    expect(revoked.ok).toBe(true);
    expect(await authenticateToken(created.value.apiToken, 'api', deps)).toBeNull();
  });

  it('platform support: inspect, revoke and impersonate with a persisted, attributed audit trail', async () => {
    const { showId, scope, owner } = await claimedShow();
    const adminEmail = uniqueEmail();
    const staff = new PgPlatformStaffStore(handle.db);
    const deps = {
      ...services(clock),
      staff,
      totp: new FakeTotp(),
      secretBox: new FakeSecretBox(),
      bootstrapAdmins: [],
      platform: new PgPlatformStore(handle.db),
      accountAdmin: new PgAccountAdminStore(handle.db),
      scopeAdmin: new PgScopeAdminStore(handle.db),
      lifecycle: new PgLifecycleStore(handle.db),
    };
    clock.advance(1_000);
    await requestMagicLink({ email: adminEmail }, deps);
    const signedIn = await verifyMagicLink(await linkTokenFor(adminEmail), deps);
    if (!signedIn.ok) throw new Error('admin login');
    const own = must(await authenticateSession(signedIn.value.sessionToken, deps));
    await staff.saveStaff(staffRecord(own.account.id, adminEmail, 'support', clock.now()), null);
    clock.advance(30_000);
    const opened = await signInPlatform(own, FakeTotp.code('S1', clock.now()), deps);
    if (!opened.ok) throw new Error(opened.error.message);
    const admin = must(await authenticatePlatform(own, opened.value.token, deps));
    const jan = must(await deps.accounts.findAccountById(AccountId(owner.actor.id)));

    const overview = await getSupportOverview(admin, deps);
    expect(overview.ok && overview.value.accounts).toBeGreaterThan(1);
    const found = await listAccounts(
      admin,
      { query: jan.email.toUpperCase(), status: 'all', offset: 0 },
      deps,
    );
    expect(found.ok && found.value.accounts.map((a) => a.email)).toEqual([jan.email]);
    expect(found.ok && found.value.accounts[0]?.scopes).toBe(1);

    const link = await createRoleLink(scope, { role: 'operator' }, owner, deps);
    if (!link.ok) throw new Error('role link');
    const detail = await getSupportShow(admin, showId, deps);
    if (!detail.ok) throw new Error(detail.error.message);
    expect(detail.value.grants.find((g) => g.kind === 'member')?.accountEmail).toBe(jan.email);
    const grant = must(detail.value.grants.find((g) => g.kind === 'role_link'));
    expect((await revokeGrantAsSupport(admin, grant.id, 'Leaked link', deps)).ok).toBe(true);
    expect(await authenticateToken(link.value.roleLinkToken, 'role', deps)).toBeNull();

    const started = await startImpersonation(
      admin,
      { accountId: jan.id, reason: 'Ticket 4711' },
      deps,
    );
    if (!started.ok) throw new Error(started.error.message);
    const acting = must(await authenticateSession(started.value.token, deps));
    expect(acting.actor).toEqual({ kind: 'user', id: jan.id, impersonatedBy: admin.account.id });
    await createRoleLink(scope, { role: 'viewer' }, { actor: acting.actor }, deps);
    const { rows } = await handle.pool.query<{ actor_impersonated_by: string | null }>(
      `select actor_impersonated_by from audit_events
        where show_id = $1 and action = 'role_link.create' order by seq desc limit 1`,
      [showId],
    );
    expect(rows[0]?.actor_impersonated_by).toBe(admin.account.id);
    expect((await endImpersonation(admin.account, acting, deps)).ok).toBe(true);
    expect(await authenticateSession(started.value.token, deps)).toBeNull();

    const trail = await listPlatformAudit(admin, deps);
    expect(
      trail.ok &&
        trail.value.events.filter((e) => e.adminEmail === adminEmail).map((e) => e.action),
    ).toEqual([
      'support.impersonation.end',
      'support.impersonation.start',
      'support.grant.revoke',
      'support.show.view',
      'staff.signin',
    ]);
  });

  it('platform staff: record, bound sessions, suspension ends platform and impersonation access', async () => {
    const staff = new PgPlatformStaffStore(handle.db);
    const deps = {
      ...services(clock),
      staff,
      totp: new FakeTotp(),
      secretBox: new FakeSecretBox(),
      bootstrapAdmins: [],
      platform: new PgPlatformStore(handle.db),
      accountAdmin: new PgAccountAdminStore(handle.db),
      scopeAdmin: new PgScopeAdminStore(handle.db),
      lifecycle: new PgLifecycleStore(handle.db),
    };
    async function signedIn(email: string) {
      clock.advance(1_000);
      await requestMagicLink({ email }, deps);
      const verified = await verifyMagicLink(await linkTokenFor(email), deps);
      if (!verified.ok) throw new Error('login');
      return must(await authenticateSession(verified.value.sessionToken, deps));
    }
    const ownerEmail = uniqueEmail();
    const memberEmail = uniqueEmail();
    const ownerOwn = await signedIn(ownerEmail);
    const memberOwn = await signedIn(memberEmail);
    await staff.saveStaff(staffRecord(ownerOwn.account.id, ownerEmail, 'owner', clock.now()), null);
    await staff.saveStaff(
      {
        ...staffRecord(memberOwn.account.id, memberEmail, 'support', clock.now()),
        addedBy: ownerOwn.account.id,
      },
      null,
    );
    expect(await staff.findStaff(memberOwn.account.id)).toMatchObject({
      email: memberEmail,
      role: 'support',
      status: 'active',
      totpSecret: 'sealed:S1',
      recoveryCodeHashes: ['h1', 'h2'],
      codeFailures: 0,
      codeLockedUntil: null,
      addedBy: ownerOwn.account.id,
    });
    expect(await staff.countActiveOwners()).toBeGreaterThanOrEqual(1);
    const existing = await staff.ensureAccount({
      id: AccountId(randomUUID()),
      email: memberEmail,
      displayName: null,
      createdAt: clock.now(),
      lastLoginAt: null,
    });
    expect(existing.id).toBe(memberOwn.account.id);

    clock.advance(30_000);
    const ownerSession = await signInPlatform(ownerOwn, FakeTotp.code('S1', clock.now()), deps);
    const memberSession = await signInPlatform(memberOwn, FakeTotp.code('S1', clock.now()), deps);
    if (!ownerSession.ok || !memberSession.ok) throw new Error('platform sign-in');
    const owner = must(await authenticatePlatform(ownerOwn, ownerSession.value.token, deps));
    // Bound to the Account session it was opened in.
    expect(await authenticatePlatform(ownerOwn, memberSession.value.token, deps)).toBeNull();
    expect(await authenticatePlatform(memberOwn, memberSession.value.token, deps)).not.toBeNull();
    const jan = await signedIn(uniqueEmail());
    const member = must(await authenticatePlatform(memberOwn, memberSession.value.token, deps));
    const started = await startImpersonation(
      member,
      { accountId: jan.account.id, reason: 'Ticket 99' },
      deps,
    );
    if (!started.ok) throw new Error(started.error.message);
    expect(await authenticateSession(started.value.token, deps)).not.toBeNull();

    expect((await setStaffSuspended(owner, memberOwn.account.id, true, deps)).ok).toBe(true);
    expect(await authenticatePlatform(memberOwn, memberSession.value.token, deps)).toBeNull();
    expect(await authenticateSession(started.value.token, deps)).toBeNull();
    expect((await staff.findStaff(memberOwn.account.id))?.status).toBe('suspended');
    const { rows } = await handle.pool.query<{ action: string }>(
      `select action from platform_audit_events where target_id = $1 order by seq`,
      [memberOwn.account.id],
    );
    expect(rows.map((r) => r.action)).toEqual(['staff.signin', 'staff.suspend']);
  });

  it('an invitation is accepted once (concurrently), creates the Account and the member grant', async () => {
    const { showId, scope, owner } = await claimedShow();
    const email = uniqueEmail();
    const invited = await inviteMember(scope, { email, role: 'operator' }, owner, services(clock));
    expect(invited.ok).toBe(true);
    const token = await tokenFor(email);
    expect(token).toMatch(/^kli_/);
    const results = await Promise.all([
      acceptMemberInvitation(token, services(clock)),
      acceptMemberInvitation(token, services(clock)),
    ]);
    const accepted = results.filter((r) => r.ok);
    expect(accepted).toHaveLength(1);
    const op = must(accepted[0]?.ok ? accepted[0].value : null);
    expect(op).toMatchObject({ joined: true, scope: { kind: 'show', id: showId } });
    const actor = { kind: 'user' as const, id: op.account.id };
    expect(
      await describeAccess(actor, { kind: 'show', id: showId }, services(clock)),
    ).toMatchObject({ via: 'account', role: 'operator' });

    const members = await listMembers(scope, owner, services(clock));
    if (!members.ok) throw new Error(members.error.message);
    const opGrant = must(members.value.members.find((m) => m.email === email)).grantId;
    expect((await changeMemberRole(scope, opGrant, 'viewer', owner, services(clock))).ok).toBe(
      true,
    );
    expect(
      await describeAccess(actor, { kind: 'show', id: showId }, services(clock)),
    ).toMatchObject({ role: 'viewer' });
    const { rows } = await handle.pool.query<{ action: string }>(
      `select action from audit_events where show_id = $1 and action like 'member.%' order by seq`,
      [showId],
    );
    expect(rows.map((r) => r.action)).toEqual(['member.invite', 'member.join', 'member.role']);
  });

  it('role links are stored as hashes with an expiry and stop at revocation', async () => {
    const { scope, owner } = await claimedShow();
    const created = await createRoleLink(
      scope,
      { role: 'operator', label: 'Stage left' },
      owner,
      services(clock),
    );
    if (!created.ok) throw new Error(created.error.message);
    const { rows } = await handle.pool.query<{ token_hash: string; expires_at: Date }>(
      'select token_hash, expires_at from access_grants where id = $1',
      [created.value.roleLink.id],
    );
    expect(rows[0]?.token_hash).not.toContain(created.value.roleLinkToken);
    expect(rows[0]?.expires_at.getTime()).toBe(created.value.roleLink.expiresAt);
    expect((await redeemRoleLink(created.value.roleLinkToken, services(clock))).ok).toBe(true);
    const listed = await listRoleLinks(scope, owner, services(clock));
    expect(listed.ok && listed.value.roleLinks.map((l) => l.label)).toEqual(['Stage left']);
    await revokeRoleLink(scope, created.value.roleLink.id, owner, services(clock));
    expect((await redeemRoleLink(created.value.roleLinkToken, services(clock))).ok).toBe(false);
  });

  it('the database refuses a role link without an expiry', async () => {
    const { showId } = await claimedShow();
    await expect(
      handle.pool.query(
        `insert into access_grants (id, kind, show_id, role, token_hash, created_at)
         values ($1, 'role_link', $2, 'operator', $3, now())`,
        [randomUUID(), showId, `h-${randomUUID()}`],
      ),
    ).rejects.toThrow(/access_grants_role_link_check/);
  });
});

describe('V1.1 slice 11b: account administration on PostgreSQL', () => {
  const clock = new ManualClock(Date.UTC(2026, 11, 10, 9, 0));

  it('lists, blocks (API keys paused), signs out everywhere and changes the address with confirmation', async () => {
    const staff = new PgPlatformStaffStore(handle.db);
    const deps = {
      ...services(clock),
      staff,
      totp: new FakeTotp(),
      secretBox: new FakeSecretBox(),
      bootstrapAdmins: [],
      platform: new PgPlatformStore(handle.db),
      accountAdmin: new PgAccountAdminStore(handle.db),
      scopeAdmin: new PgScopeAdminStore(handle.db),
      lifecycle: new PgLifecycleStore(handle.db),
    };
    async function signedIn(email: string) {
      clock.advance(1_000);
      await requestMagicLink({ email }, deps);
      const verified = await verifyMagicLink(await linkTokenFor(email), deps);
      if (!verified.ok) throw new Error(verified.error.message);
      return { token: verified.value.sessionToken, account: verified.value.account };
    }
    const adminEmail = uniqueEmail();
    const adminOwn = must(await authenticateSession((await signedIn(adminEmail)).token, deps));
    await staff.saveStaff(staffRecord(adminOwn.account.id, adminEmail, 'admin', clock.now()), null);
    clock.advance(30_000);
    const opened = await signInPlatform(adminOwn, FakeTotp.code('S1', clock.now()), deps);
    if (!opened.ok) throw new Error(opened.error.message);
    const admin = must(await authenticatePlatform(adminOwn, opened.value.token, deps));

    // A customer with a claimed Show and an API credential, signed in twice.
    const janEmail = uniqueEmail();
    const jan = await signedIn(janEmail);
    await signedIn(janEmail);
    const quick = await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps);
    if (!quick.ok) throw new Error('setup');
    const anon = must(await authenticateToken(quick.value.ownerToken, 'owner', deps));
    const showId = ShowId(quick.value.showId);
    await claimShow(showId, { actor: anon.actor }, jan.account.id, deps);
    const api = await createApiCredential(
      { showId, eventId: null },
      { label: 'Companion', scopes: ['timer.control'] },
      { actor: { kind: 'user', id: jan.account.id } },
      deps,
    );
    if (!api.ok) throw new Error(api.error.message);

    const byId = await listAccounts(
      admin,
      { query: jan.account.id, status: 'all', offset: 0 },
      deps,
    );
    expect(byId.ok && byId.value.accounts.map((a) => a.email)).toEqual([janEmail]);
    expect(byId.ok && byId.value.total).toBe(1);
    const detail = await getAccountDetail(admin, jan.account.id, deps);
    if (!detail.ok) throw new Error(detail.error.message);
    expect(detail.value.sessions).toHaveLength(2);
    expect(detail.value.apiCredentials.map((c) => c.label)).toEqual(['Companion']);

    const out = await signOutEverywhere(
      admin,
      { accountId: jan.account.id, reason: 'Lost laptop 1' },
      deps,
    );
    expect(out.ok && out.value.sessions).toBe(2);
    expect(await authenticateSession(jan.token, deps)).toBeNull();

    expect(
      (await blockAccount(admin, { accountId: jan.account.id, reason: 'Abuse 1' }, deps)).ok,
    ).toBe(true);
    expect(await authenticateToken(api.value.apiToken, 'api', deps)).toBeNull();
    const blocked = await listAccounts(
      admin,
      { query: janEmail, status: 'blocked', offset: 0 },
      deps,
    );
    expect(blocked.ok && blocked.value.accounts[0]?.blockedAt).toBe(clock.now());
    expect(
      (await unblockAccount(admin, { accountId: jan.account.id, reason: 'Resolved 1' }, deps)).ok,
    ).toBe(true);
    expect(await authenticateToken(api.value.apiToken, 'api', deps)).not.toBeNull();

    // E-mail change: confirmation by the new address; the unique address is enforced.
    const newEmail = uniqueEmail();
    const requested = await requestEmailChange(
      admin,
      { accountId: jan.account.id, email: newEmail, reason: 'Customer asked 1' },
      deps,
    );
    expect(requested.ok).toBe(true);
    const token = await linkTokenFor(newEmail);
    const confirmed = await confirmEmailChange(token, deps);
    expect(confirmed.ok && confirmed.value.email).toBe(newEmail);
    expect((await deps.accounts.findAccountById(jan.account.id))?.email).toBe(newEmail);
    expect((await confirmEmailChange(token, deps)).ok).toBe(false);

    const second = await requestEmailChange(
      admin,
      { accountId: jan.account.id, email: uniqueEmail(), reason: 'Customer asked 2' },
      deps,
    );
    expect(second.ok).toBe(true);
    const trail = await getAccountDetail(admin, jan.account.id, deps);
    if (!trail.ok) throw new Error(trail.error.message);
    expect(trail.value.pendingEmailChange).not.toBeNull();
    expect(trail.value.audit.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'account.sessions.revoke',
        'account.block',
        'account.unblock',
        'account.email.change_requested',
        'account.email.changed',
        'support.account.view',
      ]),
    );
  });
});

describe('V1.1 slice 11c: Shows/Events administration and account deletion on PostgreSQL', () => {
  const clock = new ManualClock(Date.UTC(2026, 11, 11, 9, 0));

  it('searches, transfers, bulk-revokes, soft-deletes/restores and deletes/restores an account', async () => {
    const staff = new PgPlatformStaffStore(handle.db);
    const lifecycle = new PgLifecycleStore(handle.db);
    const deps = {
      ...services(clock),
      staff,
      totp: new FakeTotp(),
      secretBox: new FakeSecretBox(),
      bootstrapAdmins: [],
      platform: new PgPlatformStore(handle.db),
      accountAdmin: new PgAccountAdminStore(handle.db),
      scopeAdmin: new PgScopeAdminStore(handle.db),
      lifecycle,
    };
    async function signedIn(email: string) {
      clock.advance(1_000);
      await requestMagicLink({ email }, deps);
      const verified = await verifyMagicLink(await linkTokenFor(email), deps);
      if (!verified.ok) throw new Error(verified.error.message);
      return { token: verified.value.sessionToken, account: verified.value.account };
    }
    const adminEmail = uniqueEmail();
    const adminOwn = must(await authenticateSession((await signedIn(adminEmail)).token, deps));
    await staff.saveStaff(staffRecord(adminOwn.account.id, adminEmail, 'admin', clock.now()), null);
    clock.advance(30_000);
    const opened = await signInPlatform(adminOwn, FakeTotp.code('S1', clock.now()), deps);
    if (!opened.ok) throw new Error(opened.error.message);
    const admin = must(await authenticatePlatform(adminOwn, opened.value.token, deps));

    const janEmail = uniqueEmail();
    const pietEmail = uniqueEmail();
    const jan = await signedIn(janEmail);
    const piet = await signedIn(pietEmail);
    const quick = await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps);
    if (!quick.ok) throw new Error('setup');
    const anon = must(await authenticateToken(quick.value.ownerToken, 'owner', deps));
    const showId = ShowId(quick.value.showId);
    await claimShow(showId, { actor: anon.actor }, jan.account.id, deps);
    const api = await createApiCredential(
      { showId, eventId: null },
      { label: 'Companion', scopes: ['timer.control'] },
      { actor: { kind: 'user', id: jan.account.id } },
      deps,
    );
    if (!api.ok) throw new Error(api.error.message);
    const ref = { kind: 'show' as const, id: showId };

    // Search by owner e-mail; detail with live impact.
    const found = await listScopes(
      admin,
      { query: janEmail, kind: 'all', state: 'claimed', offset: 0 },
      deps,
    );
    expect(found.ok && found.value.scopes.map((s) => s.id)).toEqual([showId]);
    expect(found.ok && found.value.scopes[0]?.owners).toEqual([janEmail]);
    const detail = await getScopeDetail(admin, ref, deps);
    if (!detail.ok) throw new Error(detail.error.message);
    expect(detail.value.counts).toMatchObject({ queues: 1, items: 1, runningTimers: 0 });

    // Transfer jan -> piet, jan stays Master.
    const moved = await transferOwnership(
      admin,
      {
        ...ref,
        fromAccountId: jan.account.id,
        toEmail: pietEmail,
        previousOwner: 'master',
        reason: 'Customer moved 1',
      },
      deps,
    );
    expect(moved.ok).toBe(true);
    expect((await deps.scopeAdmin.listOwners('show', showId)).map((o) => o.email)).toEqual([
      pietEmail,
    ]);
    const janScopes = await deps.accounts.listAccountScopes(jan.account.id, clock.now());
    expect(janScopes.map((s) => s.grant.role)).toEqual(['master']);

    // Bulk revoke the API credentials; the access view shows it revoked.
    const revoked = await revokeAllAccess(
      admin,
      { ...ref, type: 'api_credential', reason: 'Leaked key 1' },
      deps,
    );
    expect(revoked.ok && revoked.value.revoked).toBe(1);
    expect(await authenticateToken(api.value.apiToken, 'api', deps)).toBeNull();
    const access = await listAccess(
      admin,
      { type: 'api_credential', status: 'revoked', query: showId, offset: 0 },
      deps,
    );
    expect(access.ok && access.value.rows.map((r) => r.label)).toEqual(['Companion']);

    // Soft delete a saved Show (the old anonymous-only constraint is gone) and restore it.
    expect((await softDeleteScope(admin, { ...ref, reason: 'Abuse 1 2' }, deps)).ok).toBe(true);
    expect(await deps.shows.getShow(showId)).toBeNull();
    // The lifecycle view finds a saved scope deleted by staff (looked up directly: the queue's
    // first page depends on what other tests left in the shared database).
    expect((await lifecycle.findLifecycleScope('show', showId))?.ownership).toBe('account');
    expect((await restoreScope(admin, { ...ref, reason: 'Mistake 1' }, deps)).ok).toBe(true);
    const back = must(await deps.shows.getShow(showId));
    expect(back.expiresAt).toBeNull();

    // Delete piet (sole owner) with the Show deleted along; restore brings both back.
    const deleted = await deleteAccount(
      admin,
      {
        accountId: piet.account.id,
        reason: 'GDPR request 1',
        plan: [{ ...ref, action: 'delete' }],
      },
      deps,
    );
    if (!deleted.ok) throw new Error(deleted.error.message);
    expect(await authenticateSession(piet.token, deps)).toBeNull();
    expect(await deps.shows.getShow(showId)).toBeNull();
    const listed = await listAccounts(
      admin,
      { query: pietEmail, status: 'deleted', offset: 0 },
      deps,
    );
    expect(listed.ok && listed.value.total).toBe(1);
    const restored = await restoreAccount(
      admin,
      { accountId: piet.account.id, reason: 'Mistake 2' },
      deps,
    );
    expect(restored.ok && restored.value).toEqual({ memberships: 1, scopes: 1 });
    expect(await deps.shows.getShow(showId)).not.toBeNull();

    // Delete jan (Master only, no sole-owned scope); the worker purges after 30 days.
    expect(
      (
        await deleteAccount(
          admin,
          { accountId: jan.account.id, reason: 'Closed 1', plan: [] },
          deps,
        )
      ).ok,
    ).toBe(true);
    clock.advance(31 * 24 * 60 * MINUTE_MS);
    // Purge only this account: the platform-wide cleanup would also remove the anonymous
    // Shows other integration files create in parallel on the same database.
    const purgeable = await lifecycle.findPurgeableAccounts(clock.now(), 1000);
    expect(purgeable.map((r) => r.id)).toContain(jan.account.id);
    expect(
      await lifecycle.purgeAccount(jan.account.id, clock.now(), {
        id: randomUUID(),
        at: clock.now(),
        adminAccountId: null,
        adminEmail: 'system:worker',
        action: 'lifecycle.account.purge',
        target: { kind: 'account', id: jan.account.id },
        details: { reason: 'retention_passed' },
      }),
    ).toBe(true);
    expect(await deps.accounts.findAccountById(jan.account.id)).toBeNull();
    const trail = await deps.accountAdmin.listPlatformAuditFor(
      { kind: 'account', id: jan.account.id },
      10,
    );
    expect(trail.some((e) => JSON.stringify(e.details).includes(janEmail))).toBe(false);
  });
});

describe('M5 -> M6 migration on a database with M5 data', () => {
  const dbName = `klockr_m6mig_${randomUUID().slice(0, 8)}`;
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  const target = url.replace(/\/[^/?]+(\?|$)/, `/${dbName}$1`);
  let m5: DatabaseHandle;
  let folder: string;

  beforeAll(async () => {
    await admin.query(`create database ${dbName}`);
    m5 = createDatabase(target);
    // Migrations 0000-0007 only (= the schema ACC runs with M5).
    folder = mkdtempSync(join(tmpdir(), 'klockr-m5-'));
    cpSync(migrationsFolder, folder, { recursive: true });
    const journalPath = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number }[] };
    writeFileSync(
      journalPath,
      JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= 7) }),
    );
    await runMigrations(m5, folder);
  });
  afterAll(async () => {
    await m5.close();
    for (let i = 0; i < 50; i++) {
      const { rows } = await admin.query<{ n: number }>(
        'select count(*)::int as n from pg_stat_activity where datname = $1',
        [dbName],
      );
      if (rows[0]?.n === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await admin.query(`drop database if exists ${dbName}`);
    await admin.end();
    rmSync(folder, { recursive: true, force: true });
  });

  it('keeps M5 Shows/Events anonymous with their credentials; they can then be claimed', async () => {
    const show = randomUUID();
    const queue = randomUUID();
    const event = randomUUID();
    const ownerToken = tokens.issue('owner');
    const eventToken = tokens.issue('event');
    const now = new Date('2026-12-01T10:00:00Z');
    const q = (sql: string, params: unknown[]) => m5.pool.query(sql, params);
    await q(
      `insert into events (id, name, time_zone, status, created_at, updated_at) values ($1, 'ACC Event', 'Europe/Amsterdam', 'draft', $2, $2)`,
      [event, now],
    );
    await q(
      `insert into shows (id, title, ownership, primary_queue_id, created_at, last_active_at, expires_at, time_zone, revision, event_id)
       values ($1, 'ACC Show', 'anonymous', $2, $3, $3, $3::timestamptz + interval '7 days', 'Europe/Amsterdam', 4, $4)`,
      [show, queue, now, event],
    );
    await q(
      `insert into queues (id, show_id, name, discipline, position, current_item_id, revision) values ($1, $2, 'Program', 'Program', 0, null, 0)`,
      [queue, show],
    );
    await q(
      `insert into access_grants (id, kind, show_id, event_id, token_hash, created_at) values
       ($1, 'anonymous_owner', $2, null, $3, $4), ($5, 'anonymous_event_owner', null, $6, $7, $4)`,
      [randomUUID(), show, ownerToken.hash, now, randomUUID(), event, eventToken.hash],
    );

    // Upgrade to M6 (what the ACC `migrate` job does).
    await runMigrations(m5);

    const clock = new ManualClock(now.getTime() + MINUTE_MS);
    const deps = services(clock, m5);
    const store = new PgShowStore(m5.db);
    expect(await store.getShow(ShowId(show))).toMatchObject({
      ownership: 'anonymous',
      claimedAt: null,
      expiresAt: now.getTime() + 7 * 24 * 60 * MINUTE_MS,
    });
    expect((await store.loadEvent(EventId(event)))?.event).toMatchObject({
      ownership: 'anonymous',
      claimedAt: null,
    });
    const owner = await authenticateToken(ownerToken.token, 'owner', deps);
    const eventOwner = await authenticateToken(eventToken.token, 'event', deps);
    expect(owner?.grant).toMatchObject({ accountId: null, role: null });
    expect(eventOwner).not.toBeNull();

    const email = uniqueEmail();
    expect((await requestMagicLink({ email }, deps)).ok).toBe(true);
    const { rows } = await m5.pool.query<{ body: string }>(
      'select body from email_outbox where recipient = $1',
      [email],
    );
    const token = /#token=(\S+)/.exec(rows[0]?.body ?? '')?.[1] ?? '';
    const verified = await verifyMagicLink(token, deps);
    if (!verified.ok) throw new Error('login');
    const claimed = await claimEvent(
      EventId(event),
      { actor: must(eventOwner).actor },
      verified.value.account.id,
      deps,
    );
    expect(claimed).toEqual({ ok: true, value: { claimed: true, showIds: [show] } });
    expect(await store.getShow(ShowId(show))).toMatchObject({ ownership: 'account' });
  });
});
