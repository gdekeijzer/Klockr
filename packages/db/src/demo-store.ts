import type {
  DeletedScopesEffect,
  DemoRepository,
  NewGrantRecord,
  OutgoingEmail,
} from '@klockr/application';
import {
  demoBoardIds,
  EventId,
  GrantId,
  DEMO_SHARE_LABEL,
  type Demo,
  type EpochMs,
  type PlatformAuditRecord,
} from '@klockr/domain';
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import { outboxRow, platformAuditRow } from './account-store';
import type { Database } from './client';
import { grantColumns } from './repositories';
import { softDeleteScopeTx } from './scope-admin-store';
import { accessGrants, demos, emailOutbox, events, platformAuditEvents, shows } from './schema';

const orNull = (ms: EpochMs | null): Date | null => (ms === null ? null : new Date(ms));

const fromRow = (r: typeof demos.$inferSelect): Demo => ({
  id: r.id,
  eventId: EventId(r.eventId),
  grantId: GrantId(r.grantId),
  customer: r.customer,
  customerEmail: r.customerEmail,
  language: r.language,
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
  customerEmail: d.customerEmail,
  language: d.language,
  createdBy: d.createdBy,
  createdAt: new Date(d.createdAt),
  expiresAt: new Date(d.expiresAt),
  dayStartsAt: new Date(d.dayStartsAt),
  openedAt: orNull(d.openedAt),
  lastOpenedAt: orNull(d.lastOpenedAt),
  revision: d.revision,
  ids: { ...d.ids },
});

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Compare-and-set on the revision. */
const save = async (db: Database | Tx, prev: Demo, next: Demo): Promise<boolean> =>
  (
    await db
      .update(demos)
      .set(columns(next))
      .where(and(eq(demos.id, prev.id), eq(demos.revision, prev.revision)))
      .returning({ id: demos.id })
  ).length > 0;

/** The active Board shares that KLOCKR made for this demo (not ones the visitor made). */
const demoShares = (demo: Demo) =>
  and(
    eq(accessGrants.kind, 'board_share'),
    eq(accessGrants.label, DEMO_SHARE_LABEL),
    inArray(accessGrants.boardId, demoBoardIds(demo)),
    isNull(accessGrants.revokedAt),
  );

/** ADR-0015: demo Events. */
export class PgDemoStore implements DemoRepository {
  constructor(private readonly db: Database) {}

  async createDemo(
    demo: Demo,
    audit: PlatformAuditRecord,
    email: OutgoingEmail | null,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(demos).values(columns(demo));
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
      if (email) await tx.insert(emailOutbox).values(outboxRow(email));
    });
  }

  async findDemo(id: string): Promise<Demo | null> {
    const [row] = await this.db.select().from(demos).where(eq(demos.id, id)).limit(1);
    return row ? fromRow(row) : null;
  }

  async findDemoByEvent(eventId: EventId): Promise<Demo | null> {
    const [row] = await this.db.select().from(demos).where(eq(demos.eventId, eventId)).limit(1);
    return row ? fromRow(row) : null;
  }

  async listDemos(limit: number, now: EpochMs): Promise<readonly Demo[]> {
    const rows = await this.db
      .select(getTableColumns(demos))
      .from(demos)
      .innerJoin(events, eq(events.id, demos.eventId))
      .where(
        and(
          isNull(events.deletedAt),
          or(isNotNull(demos.customer), gt(demos.expiresAt, new Date(now))),
        ),
      )
      .orderBy(sql`${demos.customer} is null`, desc(demos.createdAt))
      .limit(limit);
    return rows.map(fromRow);
  }

  async countSelfServiceDemos(now: EpochMs): Promise<number> {
    const [row] = await this.db
      .select({ n: count() })
      .from(demos)
      .innerJoin(events, eq(events.id, demos.eventId))
      .where(
        and(isNull(demos.customer), gt(demos.expiresAt, new Date(now)), isNull(events.deletedAt)),
      );
    return row?.n ?? 0;
  }

  async saveDemo(prev: Demo, next: Demo): Promise<boolean> {
    return save(this.db, prev, next);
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

  async extendDemo(prev: Demo, next: Demo, audit: PlatformAuditRecord): Promise<boolean> {
    const expiresAt = new Date(next.expiresAt);
    return this.db.transaction(async (tx) => {
      const [link] = await tx
        .select({ id: accessGrants.id })
        .from(accessGrants)
        .where(and(eq(accessGrants.id, prev.grantId), isNull(accessGrants.revokedAt)));
      if (!link || !(await save(tx, prev, next))) return false;
      await tx.update(accessGrants).set({ expiresAt }).where(eq(accessGrants.id, prev.grantId));
      await tx.update(accessGrants).set({ expiresAt }).where(demoShares(prev));
      // Keeps the anonymous cleanup away until the demo has ended.
      await tx
        .update(shows)
        .set({ expiresAt: sql`greatest(${shows.expiresAt}, ${expiresAt})` })
        .where(and(eq(shows.eventId, prev.eventId), eq(shows.ownership, 'anonymous')));
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
      return true;
    });
  }

  async renewDemoLink(
    input: Parameters<DemoRepository['renewDemoLink']>[0],
  ): Promise<readonly GrantId[] | null> {
    const { prev, next } = input;
    const revokedAt = new Date(input.at);
    return this.db.transaction(async (tx) => {
      if (!(await save(tx, prev, next))) return null;
      await tx
        .update(accessGrants)
        .set({ tokenHash: input.tokenHash, revokedAt: null })
        .where(eq(accessGrants.id, prev.grantId));
      const shares = await tx
        .update(accessGrants)
        .set({ revokedAt })
        .where(demoShares(prev))
        .returning({ id: accessGrants.id });
      await tx.insert(platformAuditEvents).values(platformAuditRow(input.audit));
      if (input.email) await tx.insert(emailOutbox).values(outboxRow(input.email));
      return [prev.grantId, ...shares.map((s) => GrantId(s.id))];
    });
  }

  async withdrawDemo(
    demo: Demo,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<DeletedScopesEffect | null> {
    const revokedAt = new Date(at);
    return this.db.transaction(async (tx) => {
      const effect = await softDeleteScopeTx(tx, { kind: 'event', id: demo.eventId }, at);
      if (!effect) return null;
      await tx.update(accessGrants).set({ revokedAt }).where(demoShares(demo));
      await tx
        .update(accessGrants)
        .set({ revokedAt })
        .where(and(eq(accessGrants.id, demo.grantId), isNull(accessGrants.revokedAt)));
      await tx
        .update(demos)
        .set({
          expiresAt: sql`least(${demos.expiresAt}, ${revokedAt})`,
          revision: sql`${demos.revision} + 1`,
        })
        .where(eq(demos.id, demo.id));
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
      return effect;
    });
  }
}
