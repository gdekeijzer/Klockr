import type {
  AuditRecord,
  PlatformOverview,
  PlatformSupportRepository,
  SupportAccountRow,
  SupportGrantRow,
  SupportShowRow,
  WorkerHeartbeat,
} from '@klockr/application';
import { AccountId, type EpochMs, type GrantId, type PlatformAuditRecord } from '@klockr/domain';
import { and, count, desc, eq, gt, ilike, isNull, or, sql } from 'drizzle-orm';
import { platformAuditRow } from './account-store';
import type { Database } from './client';
import { auditRows, grantFromRow } from './repositories';
import {
  accessGrants,
  accounts,
  auditEvents,
  devices,
  events,
  platformAuditEvents,
  shows,
  workerHeartbeats,
} from './schema';

/** M7: the worker records its heartbeat after every job cycle (upsert by worker name). */
export class PgWorkerHeartbeatStore {
  constructor(private readonly db: Database) {}

  async record(beat: WorkerHeartbeat): Promise<void> {
    const values = {
      name: beat.name,
      version: beat.version,
      startedAt: new Date(beat.startedAt),
      beatAt: new Date(beat.beatAt),
      lastCycle: beat.lastCycle,
    };
    await this.db
      .insert(workerHeartbeats)
      .values(values)
      .onConflictDoUpdate({ target: workerHeartbeats.name, set: values });
  }
}

const toMs = (d: Date): EpochMs => d.getTime();
const toMsOrNull = (d: Date | null): EpochMs | null => (d === null ? null : d.getTime());
/** Escape LIKE wildcards in user input. */
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function showRow(row: typeof shows.$inferSelect): SupportShowRow {
  return {
    id: row.id,
    title: row.title,
    ownership: row.ownership,
    eventId: row.eventId,
    createdAt: toMs(row.createdAt),
    lastActiveAt: toMs(row.lastActiveAt),
    expiresAt: toMsOrNull(row.expiresAt),
    deletedAt: toMsOrNull(row.deletedAt),
  };
}

/** M6 platform support read models on PostgreSQL. Never selects token hashes. */
export class PgPlatformStore implements PlatformSupportRepository {
  constructor(private readonly db: Database) {}

  async platformOverview(now: EpochMs): Promise<PlatformOverview> {
    const at = new Date(now);
    const [accountCount] = await this.db.select({ n: count() }).from(accounts);
    const showCounts = await this.db
      .select({ ownership: shows.ownership, n: count() })
      .from(shows)
      .where(isNull(shows.deletedAt))
      .groupBy(shows.ownership);
    const eventCounts = await this.db
      .select({ ownership: events.ownership, n: count() })
      .from(events)
      .where(isNull(events.deletedAt))
      .groupBy(events.ownership);
    const [deviceCount] = await this.db
      .select({ n: count() })
      .from(devices)
      .where(isNull(devices.revokedAt));
    const grantCounts = await this.db
      .select({ kind: accessGrants.kind, n: count() })
      .from(accessGrants)
      .where(
        and(
          isNull(accessGrants.revokedAt),
          or(isNull(accessGrants.expiresAt), gt(accessGrants.expiresAt, at)),
        ),
      )
      .groupBy(accessGrants.kind);
    const of = (rows: readonly { ownership: string; n: number }[], o: string) =>
      rows.find((r) => r.ownership === o)?.n ?? 0;
    return {
      accounts: accountCount?.n ?? 0,
      shows: { anonymous: of(showCounts, 'anonymous'), account: of(showCounts, 'account') },
      events: { anonymous: of(eventCounts, 'anonymous'), account: of(eventCounts, 'account') },
      devices: deviceCount?.n ?? 0,
      activeGrants: Object.fromEntries(grantCounts.map((g) => [g.kind, g.n])),
    };
  }

  async latestWorkerHeartbeat(): Promise<WorkerHeartbeat | null> {
    const [row] = await this.db
      .select()
      .from(workerHeartbeats)
      .orderBy(desc(workerHeartbeats.beatAt))
      .limit(1);
    return row
      ? {
          name: row.name,
          version: row.version,
          startedAt: toMs(row.startedAt),
          beatAt: toMs(row.beatAt),
          lastCycle: row.lastCycle,
        }
      : null;
  }

  async searchAccounts(query: string, limit: number): Promise<readonly SupportAccountRow[]> {
    const scopes = this.db
      .select({ accountId: accessGrants.accountId, n: count().as('n') })
      .from(accessGrants)
      .where(and(eq(accessGrants.kind, 'member'), isNull(accessGrants.revokedAt)))
      .groupBy(accessGrants.accountId)
      .as('scopes');
    const rows = await this.db
      .select({
        id: accounts.id,
        email: accounts.email,
        createdAt: accounts.createdAt,
        lastLoginAt: accounts.lastLoginAt,
        scopes: sql<number>`coalesce(${scopes.n}, 0)::int`,
      })
      .from(accounts)
      .leftJoin(scopes, eq(scopes.accountId, accounts.id))
      .where(query ? ilike(accounts.email, like(query)) : undefined)
      .orderBy(desc(accounts.createdAt))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      createdAt: toMs(r.createdAt),
      lastLoginAt: toMsOrNull(r.lastLoginAt),
      scopes: r.scopes,
    }));
  }

  async searchShows(query: string, limit: number): Promise<readonly SupportShowRow[]> {
    const rows = await this.db
      .select()
      .from(shows)
      .where(
        query
          ? UUID.test(query)
            ? eq(shows.id, query)
            : ilike(shows.title, like(query))
          : undefined,
      )
      .orderBy(desc(shows.lastActiveAt))
      .limit(limit);
    return rows.map(showRow);
  }

  async findSupportShow(showId: string): Promise<SupportShowRow | null> {
    if (!UUID.test(showId)) return null;
    const [row] = await this.db.select().from(shows).where(eq(shows.id, showId));
    return row ? showRow(row) : null;
  }

  async listSupportGrants(show: SupportShowRow): Promise<readonly SupportGrantRow[]> {
    const rows = await this.db
      .select({ grant: accessGrants, email: accounts.email })
      .from(accessGrants)
      .leftJoin(accounts, eq(accounts.id, accessGrants.accountId))
      .where(
        show.eventId !== null
          ? or(eq(accessGrants.showId, show.id), eq(accessGrants.eventId, show.eventId))
          : eq(accessGrants.showId, show.id),
      )
      .orderBy(desc(accessGrants.createdAt));
    return rows.map((r) => ({ grant: grantFromRow(r.grant), accountEmail: r.email }));
  }

  async revokeGrantAsSupport(
    id: GrantId,
    at: EpochMs,
    audit: readonly AuditRecord[],
    platform: PlatformAuditRecord,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(accessGrants)
        .set({ revokedAt: new Date(at) })
        .where(and(eq(accessGrants.id, id), isNull(accessGrants.revokedAt)));
      if (audit.length > 0) await tx.insert(auditEvents).values(auditRows(audit));
      await tx.insert(platformAuditEvents).values(platformAuditRow(platform));
    });
  }

  async appendPlatformAudit(record: PlatformAuditRecord): Promise<void> {
    await this.db.insert(platformAuditEvents).values(platformAuditRow(record));
  }

  async listPlatformAudit(limit: number): Promise<readonly PlatformAuditRecord[]> {
    const rows = await this.db
      .select()
      .from(platformAuditEvents)
      .orderBy(desc(platformAuditEvents.seq))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      at: toMs(r.at),
      adminAccountId: r.adminAccountId === null ? null : AccountId(r.adminAccountId),
      adminEmail: r.adminEmail,
      action: r.action,
      target: { kind: r.targetKind, id: r.targetId },
      details: r.details,
    }));
  }
}
