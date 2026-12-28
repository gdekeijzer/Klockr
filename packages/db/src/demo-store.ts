import type { DemoRepository, NewGrantRecord } from '@klockr/application';
import {
  EventId,
  GrantId,
  type Demo,
  type EpochMs,
  type PlatformAuditRecord,
} from '@klockr/domain';
import { and, desc, eq, getTableColumns, isNull } from 'drizzle-orm';
import { platformAuditRow } from './account-store';
import type { Database } from './client';
import { grantColumns } from './repositories';
import { accessGrants, demos, events, platformAuditEvents } from './schema';

const orNull = (ms: EpochMs | null): Date | null => (ms === null ? null : new Date(ms));

const fromRow = (r: typeof demos.$inferSelect): Demo => ({
  id: r.id,
  eventId: EventId(r.eventId),
  grantId: GrantId(r.grantId),
  customer: r.customer,
  createdAt: r.createdAt.getTime(),
  createdBy: r.createdBy,
  expiresAt: r.expiresAt.getTime(),
  dayStartsAt: r.dayStartsAt.getTime(),
  openedAt: r.openedAt?.getTime() ?? null,
  lastOpenedAt: r.lastOpenedAt?.getTime() ?? null,
  revision: r.revision,
  ids: r.ids,
});

const columns = (d: Demo) => ({
  id: d.id,
  eventId: d.eventId,
  grantId: d.grantId,
  customer: d.customer,
  createdBy: d.createdBy,
  createdAt: new Date(d.createdAt),
  expiresAt: new Date(d.expiresAt),
  dayStartsAt: new Date(d.dayStartsAt),
  openedAt: orNull(d.openedAt),
  lastOpenedAt: orNull(d.lastOpenedAt),
  revision: d.revision,
  ids: { ...d.ids },
});

/** ADR-0015: demo Events. */
export class PgDemoStore implements DemoRepository {
  constructor(private readonly db: Database) {}

  async createDemo(demo: Demo, audit: PlatformAuditRecord): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(demos).values(columns(demo));
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
    });
  }

  async findDemoByEvent(eventId: EventId): Promise<Demo | null> {
    const [row] = await this.db.select().from(demos).where(eq(demos.eventId, eventId)).limit(1);
    return row ? fromRow(row) : null;
  }

  async listDemos(limit: number): Promise<readonly Demo[]> {
    const rows = await this.db
      .select(getTableColumns(demos))
      .from(demos)
      .innerJoin(events, eq(events.id, demos.eventId))
      .where(isNull(events.deletedAt))
      .orderBy(desc(demos.createdAt))
      .limit(limit);
    return rows.map(fromRow);
  }

  async saveDemo(prev: Demo, next: Demo): Promise<boolean> {
    const done = await this.db
      .update(demos)
      .set(columns(next))
      .where(and(eq(demos.id, prev.id), eq(demos.revision, prev.revision)))
      .returning({ id: demos.id });
    return done.length > 0;
  }

  async touchDemo(id: string, openedAt: EpochMs): Promise<void> {
    await this.db
      .update(demos)
      .set({ lastOpenedAt: new Date(openedAt) })
      .where(eq(demos.id, id));
  }

  async putDemoShares(records: readonly NewGrantRecord[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      for (const record of records) {
        const row = grantColumns(record);
        await tx
          .insert(accessGrants)
          .values(row)
          .onConflictDoUpdate({
            target: accessGrants.tokenHash,
            set: {
              showId: row.showId,
              eventId: row.eventId,
              boardId: row.boardId,
              expiresAt: row.expiresAt,
              revokedAt: null,
            },
          });
      }
    });
  }
}
