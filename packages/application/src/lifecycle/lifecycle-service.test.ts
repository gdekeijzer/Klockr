import { ANONYMOUS_SHOW_TTL_MS, ManualClock } from '@klockr/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  getLifecycleQueue,
  getSystemHealth,
  restoreScopeAsSupport,
  WORKER_STALE_MS,
  type SupportDeps,
} from '../platform';
import { InMemoryLifecycle, InMemoryStore, SequentialIds, testStaffContext } from '../testing';
import { runAnonymousCleanup, SYSTEM_ACTOR_EMAIL } from './lifecycle-service';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1, 9, 0);

function show(id: string, over: Partial<{ lastActiveAt: number; deletedAt: number | null }> = {}) {
  return {
    kind: 'show' as const,
    ownership: 'anonymous' as const,
    id,
    title: `Show ${id}`,
    createdAt: T0,
    lastActiveAt: over.lastActiveAt ?? T0,
    expiresAt: T0 + ANONYMOUS_SHOW_TTL_MS,
    deletedAt: over.deletedAt ?? null,
    shows: 1,
  };
}

describe('M7 anonymous cleanup (application)', () => {
  let clock: ManualClock;
  let lifecycle: InMemoryLifecycle;

  beforeEach(() => {
    clock = new ManualClock(T0);
    lifecycle = new InMemoryLifecycle();
  });

  const deps = () => ({ lifecycle, clock, ids: new SequentialIds() });

  it('does nothing before expiry + grace', async () => {
    lifecycle.add(show('a'));
    clock.set(T0 + 14 * DAY - 1);
    expect(await runAnonymousCleanup(deps())).toEqual({ softDeleted: 0, skipped: 0, purged: 0 });
  });

  it('soft-deletes an expired, inactive Show once and audits it as the system', async () => {
    lifecycle.add(show('a'));
    clock.set(T0 + 14 * DAY);
    expect(await runAnonymousCleanup(deps())).toEqual({ softDeleted: 1, skipped: 0, purged: 0 });
    expect(lifecycle.scopes.get('a')?.deletedAt).toBe(T0 + 14 * DAY);
    expect(lifecycle.audit).toEqual([
      expect.objectContaining({
        adminAccountId: null,
        adminEmail: SYSTEM_ACTOR_EMAIL,
        action: 'lifecycle.soft_delete',
        target: { kind: 'show', id: 'a' },
      }),
    ]);
    // Idempotent: a second pass changes nothing.
    expect(await runAnonymousCleanup(deps())).toEqual({ softDeleted: 0, skipped: 0, purged: 0 });
  });

  it('never deletes a Show that is in use (activity within the grace period)', async () => {
    lifecycle.add(show('a', { lastActiveAt: T0 + 20 * DAY }));
    clock.set(T0 + 26 * DAY);
    expect(await runAnonymousCleanup(deps())).toEqual({ softDeleted: 0, skipped: 0, purged: 0 });
  });

  it('skips a candidate that became active between selection and deletion', async () => {
    lifecycle.add(show('a'));
    lifecycle.touchBeforeDelete.add('a');
    clock.set(T0 + 14 * DAY);
    expect(await runAnonymousCleanup(deps())).toEqual({ softDeleted: 0, skipped: 1, purged: 0 });
    expect(lifecycle.scopes.get('a')?.deletedAt).toBeNull();
  });

  it('purges soft-deleted scopes after 30 days', async () => {
    lifecycle.add(show('a', { deletedAt: T0 }));
    clock.set(T0 + 30 * DAY - 1);
    expect((await runAnonymousCleanup(deps())).purged).toBe(0);
    clock.set(T0 + 30 * DAY);
    expect((await runAnonymousCleanup(deps())).purged).toBe(1);
    expect(lifecycle.scopes.has('a')).toBe(false);
    expect(lifecycle.audit.at(-1)?.action).toBe('lifecycle.purge');
  });

  it('stops between scopes when the worker shuts down', async () => {
    lifecycle.add(show('a'));
    lifecycle.add(show('b'));
    clock.set(T0 + 14 * DAY);
    const controller = new AbortController();
    controller.abort();
    expect((await runAnonymousCleanup(deps(), { signal: controller.signal })).softDeleted).toBe(0);
  });
});

describe('M7 support: cleanup queue and restore', () => {
  const admin = testStaffContext('admin', { id: 'admin-1', email: 'support@klockr.example' });
  let lifecycle: InMemoryLifecycle;
  let support: SupportDeps;
  let clock: ManualClock;

  beforeEach(() => {
    clock = new ManualClock(T0 + 20 * DAY);
    lifecycle = new InMemoryLifecycle();
    support = {
      clock,
      ids: new SequentialIds(),
      lifecycle,
    } as unknown as SupportDeps;
  });

  it('lists scopes with their lifecycle state and purge date', async () => {
    lifecycle.add(show('gone', { deletedAt: T0 + 15 * DAY }));
    lifecycle.add(show('due'));
    const result = await getLifecycleQueue(admin, support);
    expect(result.ok && result.value.scopes).toEqual([
      expect.objectContaining({ id: 'gone', state: 'deleted', purgeAt: T0 + 45 * DAY }),
      expect.objectContaining({ id: 'due', state: 'pending_cleanup', purgeAt: null }),
    ]);
  });

  it('refuses Support staff (restore is an Admin capability) and suspended staff', async () => {
    const supportOnly = testStaffContext('support', { id: 's-1', email: 's@klockr.example' });
    const denied = await restoreScopeAsSupport(
      supportOnly,
      { kind: 'show', id: 'gone', reason: 'Customer asked for it back' },
      support,
    );
    expect(!denied.ok && denied.error.code).toBe('forbidden');
    const other = testStaffContext('owner', { id: 'o', email: 'o@klockr.example' }, 0, 'suspended');
    const result = await getLifecycleQueue(other, support);
    expect(!result.ok && result.error.code).toBe('forbidden');
  });

  it('restores a soft-deleted Show with a reason, fresh activity and lifetime', async () => {
    lifecycle.add(show('gone', { deletedAt: T0 + 15 * DAY }));
    const short = await restoreScopeAsSupport(
      admin,
      { kind: 'show', id: 'gone', reason: 'no' },
      support,
    );
    expect(!short.ok && short.error.code).toBe('validation_failed');
    const result = await restoreScopeAsSupport(
      admin,
      { kind: 'show', id: 'gone', reason: 'Customer asked for it back' },
      support,
    );
    expect(result.ok).toBe(true);
    expect(lifecycle.scopes.get('gone')).toMatchObject({
      deletedAt: null,
      lastActiveAt: clock.now(),
      expiresAt: clock.now() + ANONYMOUS_SHOW_TTL_MS,
    });
    expect(lifecycle.audit.at(-1)).toMatchObject({
      action: 'support.lifecycle.restore',
      adminEmail: 'support@klockr.example',
      details: { reason: 'Customer asked for it back' },
    });
  });

  it('reports a purged scope as not found', async () => {
    const result = await restoreScopeAsSupport(
      admin,
      { kind: 'show', id: 'nope', reason: 'Customer asked for it back' },
      support,
    );
    expect(!result.ok && result.error.code).toBe('not_found');
  });
});

describe('M7 support: system health', () => {
  it('reports the worker as ok while its heartbeat is recent, stale afterwards', async () => {
    const clock = new ManualClock(T0);
    const store = new InMemoryStore();
    const deps = {
      clock,
      platform: store,
      staff: store,
      bootstrapAdmins: [],
      secretBox: null,
    } as unknown as SupportDeps;
    const admin = testStaffContext('support', { id: 'a', email: 'support@klockr.example' });
    const server = {
      server: { version: 'v', startedAt: T0, database: 'ok' as const },
      realtime: { connections: {}, connectsTotal: 0, disconnectsTotal: 0, rejected: {} },
      commands: { total: 0, byStatus: {}, p50Ms: null, p95Ms: null },
    };
    const none = await getSystemHealth(admin, server, deps);
    expect(none.ok && none.value.worker).toBeNull();
    store.workerHeartbeat = {
      name: 'worker',
      version: 'w',
      startedAt: T0,
      beatAt: T0,
      lastCycle: [],
    };
    clock.set(T0 + WORKER_STALE_MS);
    const ok = await getSystemHealth(admin, server, deps);
    expect(ok.ok && ok.value.worker?.status).toBe('ok');
    expect(ok.ok && ok.value.warnings).toEqual(['secret_key_missing', 'public_url_missing']);
    clock.set(T0 + WORKER_STALE_MS + 1);
    const stale = await getSystemHealth(admin, server, deps);
    expect(stale.ok && stale.value.worker?.status).toBe('stale');
    const other = testStaffContext('owner', { id: 'x', email: 'x@example.com' }, 0, 'invited');
    const denied = await getSystemHealth(other, server, deps);
    expect(!denied.ok && denied.error.code).toBe('forbidden');
  });
});
