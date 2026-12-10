import { AccountId, BACKUP_STALE_MS, ManualClock } from '@klockr/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FakeSecretBox,
  FakeTokenService,
  FakeTotp,
  InMemoryStore,
  InMemorySystem,
  SequentialIds,
  testStaffContext,
} from '../testing';
import {
  getPublicNotice,
  getSystemOps,
  guardShowCreation,
  retryEmails,
  setAnonymousCreationPaused,
  updateMaintenanceBanner,
  type SettingsDeps,
  type SystemOpsDeps,
} from './system-service';

function value<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
const code = (result: { ok: true } | { ok: false; error: { code: string } }) =>
  result.ok ? 'ok' : result.error.code;

describe('V1.1 slice 11e: System and operational switches (application)', () => {
  let clock: ManualClock;
  let store: InMemoryStore;
  let system: InMemorySystem;
  let deps: SettingsDeps & SystemOpsDeps;

  beforeEach(() => {
    clock = new ManualClock(Date.UTC(2026, 11, 10, 9, 0));
    store = new InMemoryStore();
    system = new InMemorySystem(store);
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
      idempotency: { get: () => Promise.resolve(null), put: () => Promise.resolve() } as never,
      events: { publish: () => undefined } as never,
      authorizer: { can: () => Promise.resolve(false) },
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
      bootstrapAdmins: [],
      settings: system,
      systemOps: system,
    };
  });

  const admin = () =>
    testStaffContext('admin', { id: 'admin-1', email: 'admin@klockr.example' }, clock.now());
  const support = () =>
    testStaffContext('support', { id: 'support-1', email: 'support@klockr.example' }, clock.now());

  it('sets, shows publicly until its end time, and clears the maintenance banner', async () => {
    const input = {
      text: ' Maintenance\ttonight ',
      endsAt: clock.now() + 60_000,
      reason: 'Planned work',
    };
    expect(code(await updateMaintenanceBanner(support(), input, deps))).toBe('forbidden');
    expect(code(await updateMaintenanceBanner(admin(), { ...input, reason: 'x' }, deps))).toBe(
      'validation_failed',
    );
    expect(
      code(await updateMaintenanceBanner(admin(), { ...input, endsAt: clock.now() }, deps)),
    ).toBe('validation_failed');
    const set = value(await updateMaintenanceBanner(admin(), input, deps));
    expect(set.maintenance).toEqual({ text: 'Maintenance tonight', endsAt: input.endsAt });
    expect(set.changed.maintenance).toEqual({ at: clock.now(), by: 'admin@klockr.example' });
    expect((await getPublicNotice(deps)).banner?.text).toBe('Maintenance tonight');
    clock.advance(60_000);
    expect((await getPublicNotice(deps)).banner).toBeNull();

    value(
      await updateMaintenanceBanner(admin(), { text: '', endsAt: null, reason: 'Done now' }, deps),
    );
    expect(system.settings.maintenance).toBeNull();
    expect(store.platformAudit.map((a) => a.action)).toEqual([
      'settings.maintenance.set',
      'settings.maintenance.clear',
    ]);
  });

  it('changing a switch needs a fresh second factor (ADR-0014), retrying e-mail does not', async () => {
    const ctx = admin();
    clock.advance(11 * 60_000);
    expect(
      code(await setAnonymousCreationPaused(ctx, { paused: true, reason: 'Spam wave' }, deps)),
    ).toBe('step_up_required');
    expect(
      code(
        await updateMaintenanceBanner(ctx, { text: 'Hi', endsAt: null, reason: 'Planned' }, deps),
      ),
    ).toBe('step_up_required');
    expect(code(await retryEmails(ctx, { reason: 'SMTP fixed' }, deps))).toBe('ok');
  });

  it('pausing anonymous creation refuses anonymous requesters only', async () => {
    expect(code(await guardShowCreation(false, deps))).toBe('ok');
    value(await setAnonymousCreationPaused(admin(), { paused: true, reason: 'Spam wave' }, deps));
    expect(code(await guardShowCreation(false, deps))).toBe('creation_paused');
    expect(code(await guardShowCreation(true, deps))).toBe('ok');
    expect((await getPublicNotice(deps)).anonymousCreationPaused).toBe(true);
    value(await setAnonymousCreationPaused(admin(), { paused: false, reason: 'Spam over' }, deps));
    expect(code(await guardShowCreation(false, deps))).toBe('ok');
    expect(store.platformAudit.at(-1)?.action).toBe('settings.anonymous_creation.resume');
  });

  it('reports backups and the outbox, and retries only messages still being retried', async () => {
    let ops = value(await getSystemOps(support(), deps));
    expect(ops.backups.backup.health).toBe('unknown');
    system.backups.push({
      kind: 'backup',
      lastRunAt: clock.now(),
      lastOk: true,
      lastSuccessAt: clock.now(),
      file: 'klockr-20261210-033000.dump',
      sizeBytes: 1234,
      detail: null,
    });
    const mail = (id: string, attempts: number) => ({
      email: { id, to: 'a@example.com', subject: 'Sign in', text: 'x', createdAt: clock.now() },
      sentAt: null,
      attempts,
    });
    store.outbox.push(mail('m1', 0), mail('m2', 2), mail('m3', 5));
    ops = value(await getSystemOps(support(), deps));
    expect(ops.backups.backup.health).toBe('ok');
    expect(ops.outbox).toMatchObject({ queued: 1, retrying: 1, givenUp24h: 1 });
    expect(ops.outbox.problems.map((p) => [p.id, p.givenUp])).toEqual([
      ['m3', true],
      ['m2', false],
    ]);
    clock.advance(BACKUP_STALE_MS + 1);
    expect(value(await getSystemOps(support(), deps)).backups.backup.health).toBe('stale');

    expect(code(await retryEmails(support(), { reason: 'Retry all' }, deps))).toBe('forbidden');
    expect(value(await retryEmails(admin(), { reason: 'SMTP fixed' }, deps)).retried).toBe(1);
    expect(code(await retryEmails(admin(), { emailId: 'm3', reason: 'Retry this' }, deps))).toBe(
      'invalid_transition',
    );
    expect(store.platformAudit.at(-1)).toMatchObject({
      action: 'support.outbox.retry',
      adminAccountId: AccountId('admin-1'),
    });
  });
});
