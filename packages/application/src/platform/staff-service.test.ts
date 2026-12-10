import {
  CODE_LOCK_MS,
  ManualClock,
  MINUTE_MS,
  PLATFORM_SESSION_IDLE_MS,
  STEP_UP_WINDOW_MS,
} from '@klockr/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  authenticateSession,
  requestMagicLink,
  verifyMagicLink,
  type AuthenticatedAccount,
} from '../account/account-service';
import { GrantAuthorizer } from '../auth/grant-authorizer';
import {
  FakeSecretBox,
  FakeTokenService,
  FakeTotp,
  InMemoryIdempotencyStore,
  InMemoryLifecycle,
  InMemoryStore,
  RecordingEventPublisher,
  SequentialIds,
} from '../testing';
import {
  authenticatePlatform,
  changeStaffRole,
  confirmEnrolment,
  getPlatformMe,
  inviteStaff,
  listStaff,
  regenerateRecoveryCodes,
  removeStaff,
  resetSecondFactorFromCli,
  resetStaffSecondFactor,
  setStaffSuspended,
  signInPlatform,
  startEnrolment,
  stepUpPlatform,
  type StaffContext,
} from './staff-service';
import { startImpersonation, type SupportDeps } from './support-service';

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

const OWNER = 'owner@klockr.example';

describe('V1.1 platform staff (ADR-0014)', () => {
  let clock: ManualClock;
  let store: InMemoryStore;
  let deps: SupportDeps;

  beforeEach(() => {
    clock = new ManualClock(Date.UTC(2026, 11, 10, 9, 0));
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
      publicUrl: 'https://acc.klockr.live',
      staff: store,
      totp: new FakeTotp(),
      secretBox: new FakeSecretBox(),
      bootstrapAdmins: [OWNER],
      platform: store,
      accountAdmin: store,
      scopeAdmin: store,
      lifecycle: new InMemoryLifecycle(),
    };
  });

  async function signIn(email: string): Promise<AuthenticatedAccount> {
    value(await requestMagicLink({ email }, deps));
    const token = must(/#token=(\S+)/.exec(store.outbox.at(-1)?.email.text ?? '')?.[1]);
    const verified = value(await verifyMagicLink(token, deps));
    return must(await authenticateSession(verified.sessionToken, deps));
  }

  /** Enrol `own` (invited or bootstrap) and return its platform context and secret. */
  async function enrol(own: AuthenticatedAccount) {
    const { secret } = value(await startEnrolment(own, deps));
    const opened = value(await confirmEnrolment(own, FakeTotp.code(secret, clock.now()), deps));
    const ctx = must(await authenticatePlatform(own, opened.token, deps));
    return { ctx, secret, opened };
  }

  it('bootstraps the first Owner from the list, and only while no Owner exists', async () => {
    const jan = await signIn('jan@example.com');
    expect(code(await startEnrolment(jan, deps))).toBe('forbidden');
    expect((await getPlatformMe(jan, undefined, deps)).next).toBe('none');

    const own = await signIn(OWNER);
    const me = await getPlatformMe(own, undefined, deps);
    expect(me).toMatchObject({ next: 'enrol', bootstrap: true, staff: null, configured: true });
    const { ctx, opened } = await enrol(own);
    expect(ctx.staff).toMatchObject({ role: 'owner', status: 'active', addedBy: null });
    expect(opened.recoveryCodes).toHaveLength(10);
    expect(store.platformAudit.at(-1)).toMatchObject({
      action: 'staff.enrol',
      details: { role: 'owner', bootstrap: true },
    });
    const ready = await getPlatformMe(own, opened.token, deps);
    expect(ready).toMatchObject({ next: 'ready', session: { stepUpFresh: true } });
    expect(ready.staff?.capabilities).toContain('platform.staff.manage');

    // Once an Owner exists the list has no effect.
    const deputy = await signIn('deputy@klockr.example');
    const withDeputy = { ...deps, bootstrapAdmins: [OWNER, 'deputy@klockr.example'] };
    expect(code(await startEnrolment(deputy, withDeputy))).toBe('forbidden');
  });

  it('needs KLOCKR_SECRET_KEY', async () => {
    const own = await signIn(OWNER);
    const unconfigured = { ...deps, secretBox: null };
    expect(code(await startEnrolment(own, unconfigured))).toBe('not_configured');
    expect((await getPlatformMe(own, undefined, unconfigured)).configured).toBe(false);
  });

  it('enrolment needs a matching first code', async () => {
    const own = await signIn(OWNER);
    value(await startEnrolment(own, deps));
    expect(code(await confirmEnrolment(own, '000000', deps))).toBe('validation_failed');
    expect(must(store.staff.get(own.account.id)).status).toBe('invited');
  });

  it('signs in with an authenticator code once per time step, or a recovery code once', async () => {
    const own = await signIn(OWNER);
    const { secret, opened } = await enrol(own);
    // The enrolment code cannot be replayed.
    expect(code(await signInPlatform(own, FakeTotp.code(secret, clock.now()), deps))).toBe(
      'validation_failed',
    );
    clock.advance(30_000);
    const totp = FakeTotp.code(secret, clock.now());
    expect(code(await signInPlatform(own, totp, deps))).toBe('ok');
    expect(code(await signInPlatform(own, totp, deps))).toBe('validation_failed');
    const recovery = must(opened.recoveryCodes[0]);
    expect(code(await signInPlatform(own, recovery.toUpperCase(), deps))).toBe('ok');
    expect(code(await signInPlatform(own, recovery, deps))).toBe('validation_failed');
    expect(must(store.staff.get(own.account.id)).recoveryCodeHashes).toHaveLength(9);
    expect(store.platformAudit.at(-1)).toMatchObject({
      action: 'staff.signin',
      details: { method: 'recovery_code', recoveryCodesLeft: 9 },
    });
  });

  it('locks code entry for 15 minutes after five wrong codes in a row (11f)', async () => {
    const own = await signIn(OWNER);
    const { secret } = await enrol(own);
    clock.advance(30_000);
    for (let i = 0; i < 4; i++) {
      expect(code(await signInPlatform(own, '000000', deps))).toBe('validation_failed');
    }
    // A correct code resets the count.
    expect(code(await signInPlatform(own, FakeTotp.code(secret, clock.now()), deps))).toBe('ok');
    expect(must(store.staff.get(own.account.id)).codeFailures).toBe(0);
    for (let i = 0; i < 5; i++) await signInPlatform(own, 'wrong-code', deps);
    expect(store.platformAudit.at(-1)).toMatchObject({ action: 'staff.code.locked' });
    clock.advance(30_000);
    // Even the right code is refused while locked.
    expect(code(await signInPlatform(own, FakeTotp.code(secret, clock.now()), deps))).toBe(
      'rate_limited',
    );
    clock.advance(CODE_LOCK_MS);
    expect(code(await signInPlatform(own, FakeTotp.code(secret, clock.now()), deps))).toBe('ok');
  });

  it('binds the platform session to the Account session and ends it when idle', async () => {
    const own = await signIn(OWNER);
    const { opened } = await enrol(own);
    const otherBrowser = await signIn(OWNER);
    expect(await authenticatePlatform(otherBrowser, opened.token, deps)).toBeNull();
    expect(await authenticatePlatform(own, opened.token, deps)).not.toBeNull();
    clock.advance(PLATFORM_SESSION_IDLE_MS);
    expect(await authenticatePlatform(own, opened.token, deps)).toBeNull();
    expect((await getPlatformMe(own, opened.token, deps)).next).toBe('verify');
  });

  it('keeps an active session alive while it is used', async () => {
    const own = await signIn(OWNER);
    const { opened } = await enrol(own);
    for (let i = 0; i < 4; i++) {
      clock.advance(PLATFORM_SESSION_IDLE_MS - MINUTE_MS);
      expect(await authenticatePlatform(own, opened.token, deps)).not.toBeNull();
    }
  });

  describe('staff management', () => {
    let owner: StaffContext;
    let ownerOwn: AuthenticatedAccount;
    let secret: string;

    beforeEach(async () => {
      ownerOwn = await signIn(OWNER);
      ({ ctx: owner, secret } = await enrol(ownerOwn));
    });

    /** A new platform session for the Owner (next time step: codes are single-use). */
    async function fresh(): Promise<StaffContext> {
      clock.advance(30_000);
      return must(
        await authenticatePlatform(
          ownerOwn,
          value(await signInPlatform(ownerOwn, FakeTotp.code(secret, clock.now()), deps)).token,
          deps,
        ),
      );
    }

    async function addMember(email: string, role: 'support' | 'admin' | 'owner') {
      value(await inviteStaff(owner, { email, role }, deps));
      const own = await signIn(email);
      return { own, ...(await enrol(own)) };
    }

    it('invites by e-mail; the member enrols on their first visit', async () => {
      value(await inviteStaff(owner, { email: 'Ana@Klockr.example', role: 'support' }, deps));
      expect(store.outbox.at(-1)?.email).toMatchObject({
        to: 'ana@klockr.example',
        subject: 'You were added to KLOCKR platform staff',
      });
      expect(store.outbox.at(-1)?.email.text).toContain('https://acc.klockr.live/platform');
      expect(
        code(await inviteStaff(owner, { email: 'ana@klockr.example', role: 'admin' }, deps)),
      ).toBe('validation_failed');
      const ana = await signIn('ana@klockr.example');
      expect((await getPlatformMe(ana, undefined, deps)).next).toBe('enrol');
      const { ctx } = await enrol(ana);
      expect(ctx.staff).toMatchObject({ role: 'support', addedBy: owner.account.id });
      // Support cannot manage staff.
      expect(code(await listStaff(ctx, deps))).toBe('forbidden');
      const list = value(await listStaff(owner, deps)).staff;
      expect(list.map((s) => [s.email, s.role, s.addedByEmail])).toEqual([
        [OWNER, 'owner', null],
        ['ana@klockr.example', 'support', OWNER],
      ]);
    });

    it('dangerous actions need a fresh second-factor confirmation', async () => {
      clock.advance(STEP_UP_WINDOW_MS + 1);
      const current = { ...owner, session: { ...owner.session, lastUsedAt: clock.now() } };
      expect(
        code(await inviteStaff(current, { email: 'x@klockr.example', role: 'support' }, deps)),
      ).toBe('step_up_required');
      clock.advance(30_000);
      value(await stepUpPlatform(current, FakeTotp.code(secret, clock.now()), deps));
      const confirmed = must(store.platformSessions.get(owner.session.id)).session;
      expect(confirmed.stepUpAt).toBe(clock.now());
      expect(
        code(
          await inviteStaff(
            { ...current, session: confirmed },
            { email: 'x@klockr.example', role: 'support' },
            deps,
          ),
        ),
      ).toBe('ok');
    });

    it('keeps at least one Owner and never changes oneself', async () => {
      const ana = await addMember('ana@klockr.example', 'owner');
      owner = await fresh();
      expect(code(await changeStaffRole(owner, owner.account.id, 'admin', deps))).toBe(
        'validation_failed',
      );
      value(await changeStaffRole(owner, ana.ctx.account.id, 'admin', deps));
      // Ana is now an Admin: the Owner is the last one and cannot be demoted by Ana either.
      const anaCtx = must(await authenticatePlatform(ana.own, ana.opened.token, deps));
      expect(code(await changeStaffRole(anaCtx, owner.account.id, 'admin', deps))).toBe(
        'forbidden',
      );
      expect(store.platformAudit.at(-1)).toMatchObject({
        action: 'staff.role',
        details: { from: 'owner', to: 'admin' },
      });
    });

    it('suspending ends platform sessions and impersonations at once', async () => {
      const ana = await addMember('ana@klockr.example', 'support');
      const jan = await signIn('jan@example.com');
      const started = value(
        await startImpersonation(ana.ctx, { accountId: jan.account.id, reason: 'Ticket 1' }, deps),
      );
      expect(await authenticateSession(started.token, deps)).not.toBeNull();
      owner = await fresh();
      value(await setStaffSuspended(owner, ana.ctx.account.id, true, deps));
      expect(await authenticatePlatform(ana.own, ana.opened.token, deps)).toBeNull();
      expect(await authenticateSession(started.token, deps)).toBeNull();
      expect((await getPlatformMe(ana.own, undefined, deps)).next).toBe('none');
      value(await setStaffSuspended(owner, ana.ctx.account.id, false, deps));
      expect((await getPlatformMe(ana.own, undefined, deps)).next).toBe('verify');
    });

    it('resets a lost second factor and removes staff', async () => {
      const ana = await addMember('ana@klockr.example', 'admin');
      owner = await fresh();
      value(await resetStaffSecondFactor(owner, ana.ctx.account.id, deps));
      expect(await authenticatePlatform(ana.own, ana.opened.token, deps)).toBeNull();
      expect((await getPlatformMe(ana.own, undefined, deps)).next).toBe('enrol');
      value(await removeStaff(owner, ana.ctx.account.id, deps));
      expect(store.staff.has(ana.ctx.account.id)).toBe(false);
      expect((await getPlatformMe(ana.own, undefined, deps)).next).toBe('none');
      expect(store.platformAudit.slice(-2).map((a) => a.action)).toEqual([
        'staff.reset_2fa',
        'staff.remove',
      ]);
    });

    it('regenerates recovery codes after a step-up', async () => {
      const before = must(store.staff.get(owner.account.id)).recoveryCodeHashes;
      const codes = value(await regenerateRecoveryCodes(owner, deps));
      expect(codes).toHaveLength(10);
      expect(must(store.staff.get(owner.account.id)).recoveryCodeHashes).not.toEqual(before);
    });

    it('break-glass reset from the command line', async () => {
      expect(await resetSecondFactorFromCli('nobody@example.com', deps)).toBe('not_staff');
      expect(await resetSecondFactorFromCli(OWNER, deps)).toBe('reset');
      expect(await authenticatePlatform(ownerOwn, undefined, deps)).toBeNull();
      expect((await getPlatformMe(ownerOwn, undefined, deps)).next).toBe('enrol');
      expect(store.platformAudit.at(-1)).toMatchObject({
        action: 'staff.reset_2fa',
        adminAccountId: null,
        adminEmail: 'system:cli',
        details: { breakGlass: true },
      });
      // Re-enrolment works (the record exists, no bootstrap needed).
      expect((await enrol(ownerOwn)).ctx.staff.status).toBe('active');
    });
  });
});
