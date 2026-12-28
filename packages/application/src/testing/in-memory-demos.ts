import {
  DEMO_SHARE_LABEL,
  demoBoardIds,
  type Demo,
  type EpochMs,
  type EventId,
  type GrantId,
  type PlatformAuditRecord,
} from '@klockr/domain';
import type { DeletedScopesEffect, DemoRepository, NewGrantRecord, OutgoingEmail } from '../ports';
import type { InMemoryStore } from './in-memory-store';

/** ADR-0015: demo markings next to the in-memory Shows, Events and grants. */
export class InMemoryDemos implements DemoRepository {
  readonly demos = new Map<string, Demo>();

  constructor(private readonly store: InMemoryStore) {}

  createDemo(demo: Demo, audit: PlatformAuditRecord, email: OutgoingEmail | null): Promise<void> {
    this.demos.set(demo.id, demo);
    this.store.platformAudit.push(audit);
    if (email) void this.store.enqueueEmail(email);
    return Promise.resolve();
  }

  findDemo(id: string): Promise<Demo | null> {
    return Promise.resolve(this.demos.get(id) ?? null);
  }

  findDemoByEvent(eventId: EventId): Promise<Demo | null> {
    return Promise.resolve([...this.demos.values()].find((d) => d.eventId === eventId) ?? null);
  }

  async #alive(): Promise<Demo[]> {
    const alive: Demo[] = [];
    for (const d of this.demos.values()) if (await this.store.loadEvent(d.eventId)) alive.push(d);
    return alive;
  }

  async listDemos(limit: number, now: EpochMs): Promise<readonly Demo[]> {
    const own = (d: Demo) => Number(d.customer === null);
    return (await this.#alive())
      .filter((d) => d.customer !== null || d.expiresAt > now)
      .sort((a, b) => own(a) - own(b) || b.createdAt - a.createdAt)
      .slice(0, limit);
  }

  async countSelfServiceDemos(now: EpochMs): Promise<number> {
    return (await this.#alive()).filter((d) => d.customer === null && d.expiresAt > now).length;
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

  #shares(demo: Demo): NewGrantRecord[] {
    const boardIds: readonly string[] = demoBoardIds(demo);
    return [...this.store.grants.values()].filter(
      ({ grant: g }) =>
        g.kind === 'board_share' &&
        g.label === DEMO_SHARE_LABEL &&
        g.revokedAt === null &&
        g.boardId !== null &&
        boardIds.includes(g.boardId),
    );
  }

  #patch(id: GrantId, patch: { expiresAt?: EpochMs; revokedAt?: EpochMs | null }, hash?: string) {
    const found = this.store.grants.get(id);
    if (!found) return;
    this.store.grants.set(id, {
      tokenHash: hash ?? found.tokenHash,
      grant: { ...found.grant, ...patch },
    });
  }

  async extendDemo(prev: Demo, next: Demo, audit: PlatformAuditRecord): Promise<boolean> {
    if (this.store.grants.get(prev.grantId)?.grant.revokedAt !== null) return false;
    if (!(await this.saveDemo(prev, next))) return false;
    for (const id of [prev.grantId, ...this.#shares(prev).map((s) => s.grant.id)]) {
      this.#patch(id, { expiresAt: next.expiresAt });
    }
    this.store.platformAudit.push(audit);
    return true;
  }

  async renewDemoLink(
    input: Parameters<DemoRepository['renewDemoLink']>[0],
  ): Promise<readonly GrantId[] | null> {
    if (!(await this.saveDemo(input.prev, input.next))) return null;
    const shares = this.#shares(input.prev).map((s) => s.grant.id);
    for (const id of shares) this.#patch(id, { revokedAt: input.at });
    this.#patch(input.prev.grantId, { revokedAt: null }, input.tokenHash);
    this.store.platformAudit.push(input.audit);
    if (input.email) await this.store.enqueueEmail(input.email);
    return [input.prev.grantId, ...shares];
  }

  async withdrawDemo(
    demo: Demo,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<DeletedScopesEffect | null> {
    const effect = await this.store.softDeleteScope({ kind: 'event', id: demo.eventId }, at, audit);
    if (!effect) return null;
    for (const s of this.#shares(demo)) this.#patch(s.grant.id, { revokedAt: at });
    this.#patch(demo.grantId, { revokedAt: at });
    this.demos.set(demo.id, { ...demo, expiresAt: at, revision: demo.revision + 1 });
    return effect;
  }
}
