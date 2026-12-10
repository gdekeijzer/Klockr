import {
  isCleanupEligible,
  purgeCutoff,
  type EpochMs,
  type PlatformAuditRecord,
} from '@klockr/domain';
import type {
  HousekeepingCounts,
  LifecycleQueueRow,
  LifecycleRepository,
  LifecycleScopeKind,
  LifecycleScopeRef,
  RetentionPolicy,
} from '../lifecycle/lifecycle-service';

/**
 * In-memory lifecycle facts for unit tests of the cleanup/restore use cases. Eligibility uses the
 * domain rule; the PostgreSQL adapter enforces the same rule in SQL (integration-tested there).
 */
export class InMemoryLifecycle implements LifecycleRepository {
  readonly scopes = new Map<string, LifecycleQueueRow>();
  readonly audit: PlatformAuditRecord[] = [];
  /** V1.1 slice 11c: deleted Accounts (id -> deletedAt). */
  readonly deletedAccounts = new Map<string, EpochMs>();
  readonly activity: { showIds: string[]; eventIds: string[]; at: EpochMs }[] = [];
  /** Simulates activity committed between selection and deletion. */
  touchBeforeDelete = new Set<string>();

  add(row: LifecycleQueueRow): void {
    this.scopes.set(row.id, row);
  }

  #eligible(row: LifecycleQueueRow, now: EpochMs): boolean {
    return (
      row.ownership === 'anonymous' &&
      row.expiresAt !== null &&
      isCleanupEligible({ ...row, ownership: 'anonymous', expiresAt: row.expiresAt }, now)
    );
  }

  findCleanupCandidates(now: EpochMs, limit: number): Promise<readonly LifecycleScopeRef[]> {
    return Promise.resolve(
      [...this.scopes.values()]
        .filter((r) => this.#eligible(r, now))
        .slice(0, limit)
        .map(({ kind, id, title }) => ({ kind, id, title })),
    );
  }

  softDelete(ref: LifecycleScopeRef, now: EpochMs, audit: PlatformAuditRecord): Promise<boolean> {
    const row = this.scopes.get(ref.id);
    if (row && this.touchBeforeDelete.has(ref.id)) {
      this.scopes.set(ref.id, { ...row, lastActiveAt: now });
    }
    const current = this.scopes.get(ref.id);
    if (!current || !this.#eligible(current, now)) return Promise.resolve(false);
    this.scopes.set(ref.id, { ...current, deletedAt: now });
    this.audit.push(audit);
    return Promise.resolve(true);
  }

  findPurgeable(now: EpochMs, limit: number): Promise<readonly LifecycleScopeRef[]> {
    return Promise.resolve(
      [...this.scopes.values()]
        .filter((r) => r.deletedAt !== null && r.deletedAt <= purgeCutoff(now))
        .slice(0, limit)
        .map(({ kind, id, title }) => ({ kind, id, title })),
    );
  }

  purge(ref: LifecycleScopeRef, now: EpochMs, audit: PlatformAuditRecord): Promise<boolean> {
    const row = this.scopes.get(ref.id);
    if (row?.deletedAt == null || row.deletedAt > purgeCutoff(now)) return Promise.resolve(false);
    this.scopes.delete(ref.id);
    this.audit.push(audit);
    return Promise.resolve(true);
  }

  restore(
    ref: { kind: LifecycleScopeKind; id: string },
    now: EpochMs,
    minExpiry: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<boolean> {
    const row = this.scopes.get(ref.id);
    if (row?.deletedAt == null) return Promise.resolve(false);
    this.scopes.set(ref.id, {
      ...row,
      deletedAt: null,
      lastActiveAt: now,
      expiresAt:
        row.kind === 'show' && row.expiresAt !== null
          ? Math.max(row.expiresAt, minExpiry)
          : row.expiresAt,
    });
    this.audit.push(audit);
    return Promise.resolve(true);
  }

  findPurgeableAccounts(now: EpochMs, limit: number): Promise<readonly LifecycleScopeRef[]> {
    return Promise.resolve(
      [...this.deletedAccounts.entries()]
        .filter(([, at]) => at <= purgeCutoff(now))
        .slice(0, limit)
        .map(([id]) => ({ kind: 'show' as const, id, title: '' })),
    );
  }

  purgeAccount(id: string, now: EpochMs, audit: PlatformAuditRecord): Promise<boolean> {
    const at = this.deletedAccounts.get(id);
    if (at === undefined || at > purgeCutoff(now)) return Promise.resolve(false);
    this.deletedAccounts.delete(id);
    this.audit.push(audit);
    return Promise.resolve(true);
  }

  recordActivity(
    scopes: { readonly showIds: readonly string[]; readonly eventIds: readonly string[] },
    at: EpochMs,
  ): Promise<void> {
    this.activity.push({ showIds: [...scopes.showIds], eventIds: [...scopes.eventIds], at });
    for (const id of [...scopes.showIds, ...scopes.eventIds]) {
      const row = this.scopes.get(id);
      if (row && row.deletedAt === null) {
        this.scopes.set(id, { ...row, lastActiveAt: Math.max(row.lastActiveAt, at) });
      }
    }
    return Promise.resolve();
  }

  purgeExpiredRecords(_now: EpochMs, _policy: RetentionPolicy): Promise<HousekeepingCounts> {
    return Promise.resolve({
      magicLinks: 0,
      sessions: 0,
      pairings: 0,
      outbox: 0,
      invitations: 0,
      idempotency: 0,
    });
  }

  listLifecycleQueue(_now: EpochMs, limit: number): Promise<readonly LifecycleQueueRow[]> {
    return Promise.resolve([...this.scopes.values()].slice(0, limit));
  }

  findLifecycleScope(kind: LifecycleScopeKind, id: string): Promise<LifecycleQueueRow | null> {
    const row = this.scopes.get(id);
    return Promise.resolve(row?.kind === kind ? row : null);
  }
}
