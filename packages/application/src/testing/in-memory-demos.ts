import type { Demo, EpochMs, EventId, PlatformAuditRecord } from '@klockr/domain';
import type { DemoRepository, NewGrantRecord } from '../ports';
import type { InMemoryStore } from './in-memory-store';

/** ADR-0015: demo markings next to the in-memory Shows, Events and grants. */
export class InMemoryDemos implements DemoRepository {
  readonly demos = new Map<string, Demo>();

  constructor(private readonly store: InMemoryStore) {}

  createDemo(demo: Demo, audit: PlatformAuditRecord): Promise<void> {
    this.demos.set(demo.id, demo);
    this.store.platformAudit.push(audit);
    return Promise.resolve();
  }

  findDemoByEvent(eventId: EventId): Promise<Demo | null> {
    return Promise.resolve([...this.demos.values()].find((d) => d.eventId === eventId) ?? null);
  }

  async listDemos(limit: number): Promise<readonly Demo[]> {
    const alive: Demo[] = [];
    for (const d of this.demos.values()) if (await this.store.loadEvent(d.eventId)) alive.push(d);
    return alive.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  saveDemo(prev: Demo, next: Demo): Promise<boolean> {
    if (this.demos.get(prev.id)?.revision !== prev.revision) return Promise.resolve(false);
    this.demos.set(next.id, next);
    return Promise.resolve(true);
  }

  touchDemo(id: string, openedAt: EpochMs): Promise<void> {
    const demo = this.demos.get(id);
    if (demo) this.demos.set(id, { ...demo, lastOpenedAt: openedAt });
    return Promise.resolve();
  }

  putDemoShares(records: readonly NewGrantRecord[]): Promise<void> {
    for (const record of records) {
      const known = [...this.store.grants.values()].find((g) => g.tokenHash === record.tokenHash);
      const id = known?.grant.id ?? record.grant.id;
      this.store.grants.set(id, { ...record, grant: { ...record.grant, id } });
    }
    return Promise.resolve();
  }
}
