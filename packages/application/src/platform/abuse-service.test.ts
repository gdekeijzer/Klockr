import { ABUSE_THRESHOLDS, AccountId, ManualClock, MINUTE_MS, ShowId } from '@klockr/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import { claimShow, requestMagicLink, verifyMagicLink } from '../account/account-service';
import { authenticateToken } from '../auth';
import { GrantAuthorizer } from '../auth/grant-authorizer';
import { createQuickTimer } from '../show';
import {
  FakeSecretBox,
  FakeTokenService,
  FakeTotp,
  InMemoryIdempotencyStore,
  InMemorySignals,
  InMemoryStore,
  RecordingEventPublisher,
  SequentialIds,
  testStaffContext,
} from '../testing';
import {
  auditCsv,
  createAbuseRecorder,
  csvCell,
  exportAudit,
  getAbuseSignals,
  runSignalRetention,
  searchAudit,
  type AbuseSignalDeps,
  type AuditSearchDeps,
} from './abuse-service';

const DAY = 24 * 60 * MINUTE_MS;

function value<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const query = (q: Partial<Parameters<typeof searchAudit>[1]> = {}) => ({
  source: 'all' as const,
  actor: 'all' as const,
  query: '',
  action: '',
  offset: 0,
  ...q,
});

describe('V1.1 slice 11d: abuse signals and audit search (application)', () => {
  let clock: ManualClock;
  let store: InMemoryStore;
  let signals: InMemorySignals;
  let deps: AbuseSignalDeps & AuditSearchDeps & Parameters<typeof claimShow>[3];

  beforeEach(() => {
    clock = new ManualClock(Date.UTC(2026, 11, 10, 9, 0));
    store = new InMemoryStore();
    signals = new InMemorySignals(store);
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
      bootstrapAdmins: [],
      platform: store,
      abuse: signals,
      auditSearch: signals,
    };
  });

  const support = () =>
    testStaffContext('support', { id: 'support-1', email: 'support@klockr.example' }, clock.now());

  it('counts per client per day under a day-salted hash, never the address', async () => {
    const recorder = createAbuseRecorder(deps);
    for (let i = 0; i < ABUSE_THRESHOLDS.anonymous_show; i++) {
      await recorder.record('anonymous_show', '203.0.113.7');
    }
    await recorder.record('rate_limited', '198.51.100.1');
    const keys = [...signals.counters.keys()];
    expect(keys.some((k) => k.includes('203.0.113.7'))).toBe(false);

    // The next day the same address gets another hash: days cannot be linked.
    clock.advance(DAY);
    await recorder.record('anonymous_show', '203.0.113.7');
    const hashes = new Set([...signals.counters.keys()].map((k) => k.split('|')[1]));
    expect(hashes.size).toBe(3);

    const view = value(await getAbuseSignals(support(), deps));
    expect(view.clients[0]?.flags).toEqual(['anonymous_show']);
    expect(view.clients[0]?.client).toHaveLength(12);
    expect(view.days.map((d) => d.day)).toEqual(['2026-12-10', '2026-12-11']);
    expect(view.days[0]?.counts.anonymous_show).toBe(ABUSE_THRESHOLDS.anonymous_show);
  });

  it('never fails the caller when the store is down', async () => {
    const errors: unknown[] = [];
    const down = new InMemorySignals(store);
    down.daySalt = () => Promise.reject(new Error('down'));
    const recorder = createAbuseRecorder({ ...deps, abuse: down }, (e) => errors.push(e));
    await expect(recorder.record('magic_link', '192.0.2.1')).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
  });

  it('shows sign-in link floods per address and Accounts that create a lot', async () => {
    // Five links per address per hour are sent; ten over two hours flag the address.
    for (let i = 0; i < 10; i++) {
      if (i === 5) clock.advance(61 * MINUTE_MS);
      value(await requestMagicLink({ email: 'flood@example.com' }, deps));
    }
    const token = /#token=(\S+)/.exec(store.outbox.at(-1)?.email.text ?? '')?.[1] ?? '';
    const jan = value(await verifyMagicLink(token, deps)).account;
    const created = value(await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps));
    const principal = await authenticateToken(created.ownerToken, 'owner', deps);
    if (!principal) throw new Error('owner');
    value(await claimShow(ShowId(created.showId), { actor: principal.actor }, jan.id, deps));

    const view = value(await getAbuseSignals(support(), deps));
    expect(view.emails[0]).toMatchObject({
      email: 'flood@example.com',
      requests: 10,
      accountId: jan.id,
      flagged: true,
    });
    expect(view.accounts[0]).toMatchObject({ accountId: jan.id, last24h: 1, last7d: 1 });
    expect(view.accounts[0]?.flagged).toBe(false);
  });

  it('searches platform and scoped audit together, and exports CSV (audited)', async () => {
    const created = value(await createQuickTimer({ durationMs: 5 * MINUTE_MS }, deps));
    store.platformAudit.push({
      id: 'p1',
      at: clock.now() + 1,
      adminAccountId: AccountId('support-1'),
      adminEmail: 'support@klockr.example',
      action: 'support.scope.view',
      target: { kind: 'show', id: created.showId },
      details: { note: '=HYPERLINK("x")' },
    });
    store.audit.push({
      id: 's1',
      showId: ShowId(created.showId),
      at: clock.now(),
      actor: { kind: 'user', id: 'someone', impersonatedBy: 'support-1' },
      action: 'timer.start',
      resource: { kind: 'queue_item', id: 'i1' },
      details: {},
    });
    const all = value(await searchAudit(support(), query({ query: created.showId }), deps));
    expect(all.rows.map((r) => r.source)).toEqual(['platform', 'scope']);
    expect(all.rows[1]?.scope).toMatchObject({ kind: 'show', id: created.showId });
    expect(all.rows[0]).toMatchObject({ source: 'platform', actor: { family: 'staff' } });

    const staffOnly = value(await searchAudit(support(), query({ actor: 'staff' }), deps));
    expect(staffOnly.rows.every((r) => r.actor.family === 'staff')).toBe(true);
    const accounts = value(await searchAudit(support(), query({ actor: 'account' }), deps));
    expect(accounts.rows.map((r) => r.action)).toEqual(['timer.start']);
    const byAction = value(await searchAudit(support(), query({ action: 'support.' }), deps));
    expect(byAction.total).toBe(1);
    const none = value(await searchAudit(support(), query({ from: clock.now() + 10 }), deps));
    expect(none.total).toBe(0);

    const exported = value(await exportAudit(support(), query({ source: 'platform' }), deps));
    expect(exported.csv.split('\r\n')[0]).toMatch(/^at,source,actor_family/);
    expect(exported.rows).toBe(1);
    expect(store.platformAudit.at(-1)).toMatchObject({
      action: 'support.audit.export',
      details: { rows: 1 },
    });
  });

  it('neutralises spreadsheet formulas in CSV cells', () => {
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell(null)).toBe('');
    expect(auditCsv([]).trim().split(',')).toHaveLength(14);
  });

  it('purges counters after 14 days, old salts, and platform audit after two years', async () => {
    const recorder = createAbuseRecorder(deps);
    await recorder.record('magic_link', '192.0.2.1');
    store.platformAudit.push({
      id: 'old',
      at: clock.now(),
      adminAccountId: null,
      adminEmail: 'system:worker',
      action: 'lifecycle.purge',
      target: { kind: 'show', id: 'x' },
      details: {},
    });
    clock.advance(2 * DAY);
    expect((await runSignalRetention(deps)).abuse).toBe(0);
    expect(signals.salts.size).toBe(0);
    clock.advance(13 * DAY);
    expect((await runSignalRetention(deps)).abuse).toBe(1);
    clock.advance(730 * DAY);
    expect((await runSignalRetention(deps)).platformAudit).toBe(1);
  });
});
