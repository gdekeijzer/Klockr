import type {
  AccessListQuery,
  AccessRow,
  AccessType,
  AuditRecord,
  DeletedScopesEffect,
  RevokedAccess,
  ScopeAdminRepository,
  ScopeDetailRow,
  ScopeDeviceRow,
  ScopeListQuery,
  ScopeOwnerRow,
  ScopeRefRow,
  ScopeRow,
  SupportGrantRow,
} from '@klockr/application';
import {
  AccountId,
  DeviceId,
  EventId,
  GrantId,
  ShowId,
  type EpochMs,
  type PlatformAuditRecord,
} from '@klockr/domain';
import { and, desc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { outboxRow, platformAuditRow } from './account-store';
import type { Database } from './client';
import { PgLifecycleStore } from './lifecycle-store';
import { auditRows, grantFromRow } from './repositories';
import {
  accessGrants,
  accounts,
  auditEvents,
  boards,
  devices,
  emailOutbox,
  events,
  platformAuditEvents,
  rooms,
  shows,
} from './schema';

const toDate = (ms: EpochMs): Date => new Date(ms);
const ms = (d: Date | string | null): EpochMs | null =>
  d === null ? null : (d instanceof Date ? d : new Date(d)).getTime();
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Db = Database | Tx;

const scopeColumn = (kind: 'show' | 'event') =>
  kind === 'show' ? accessGrants.showId : accessGrants.eventId;

/**
 * Soft-delete a standalone Show or an Event with its Shows (V1.1 slice 11c, any ownership).
 * Shared by staff deletion and account deletion. Null when already deleted or placed in an Event.
 */
export async function softDeleteScopeTx(
  tx: Tx,
  scope: ScopeRefRow,
  at: EpochMs,
): Promise<DeletedScopesEffect | null> {
  if (!UUID.test(scope.id)) return null;
  const when = toDate(at);
  let showIds: string[];
  if (scope.kind === 'show') {
    const done = await tx
      .update(shows)
      .set({ deletedAt: when })
      .where(and(eq(shows.id, scope.id), isNull(shows.eventId), isNull(shows.deletedAt)))
      .returning({ id: shows.id });
    if (done.length === 0) return null;
    showIds = [scope.id];
  } else {
    await tx.execute(sql`select id from ${events} where id = ${scope.id} for update`);
    await tx.execute(sql`select id from ${shows} where event_id = ${scope.id} for update`);
    const done = await tx
      .update(events)
      .set({ deletedAt: when })
      .where(and(eq(events.id, scope.id), isNull(events.deletedAt)))
      .returning({ id: events.id });
    if (done.length === 0) return null;
    const placed = await tx
      .update(shows)
      .set({ deletedAt: when })
      .where(and(eq(shows.eventId, scope.id), isNull(shows.deletedAt)))
      .returning({ id: shows.id });
    showIds = placed.map((s) => s.id);
  }
  const eventIds = scope.kind === 'event' ? [scope.id] : [];
  const boardRows = await tx
    .select({ id: boards.id })
    .from(boards)
    .where(
      or(
        showIds.length > 0 ? inArray(boards.showId, showIds) : sql`false`,
        eventIds.length > 0 ? inArray(boards.eventId, eventIds) : sql`false`,
      ),
    );
  const deviceRows = await tx
    .select({ id: devices.id })
    .from(devices)
    .where(
      and(
        isNull(devices.revokedAt),
        or(
          showIds.length > 0 ? inArray(devices.showId, showIds) : sql`false`,
          eventIds.length > 0 ? inArray(devices.eventId, eventIds) : sql`false`,
        ),
      ),
    );
  return {
    showIds,
    eventIds,
    boardIds: boardRows.map((b) => b.id),
    deviceIds: deviceRows.map((d) => d.id),
  };
}

/** Revoke the new owner's other member grant on the scope and add an owner grant. */
export async function grantOwnershipTx(
  tx: Tx,
  scope: ScopeRefRow,
  to: AccountId,
  grantId: GrantId,
  at: EpochMs,
): Promise<GrantId[]> {
  const revoked = await tx
    .update(accessGrants)
    .set({ revokedAt: toDate(at) })
    .where(
      and(
        eq(scopeColumn(scope.kind), scope.id),
        eq(accessGrants.kind, 'member'),
        eq(accessGrants.accountId, to),
        isNull(accessGrants.revokedAt),
      ),
    )
    .returning({ id: accessGrants.id });
  await tx.insert(accessGrants).values({
    id: grantId,
    kind: 'member',
    showId: scope.kind === 'show' ? scope.id : null,
    eventId: scope.kind === 'event' ? scope.id : null,
    accountId: to,
    role: 'owner',
    createdAt: toDate(at),
  });
  return revoked.map((r) => GrantId(r.id));
}

const OWNERS = (id: SQL) => sql<string[]>`array(
  select a.email from ${accessGrants} g join ${accounts} a on a.id = g.account_id
  where g.kind = 'member' and g.role = 'owner' and g.revoked_at is null
    and (g.show_id = ${id} or g.event_id = ${id})
  order by g.created_at)`;

type ScopeSqlRow = {
  kind: 'show' | 'event';
  id: string;
  title: string;
  ownership: string;
  event_id: string | null;
  event_name: string | null;
  created_at: Date;
  last_active_at: Date;
  expires_at: Date | null;
  deleted_at: Date | null;
  owners: string[];
};

/** Shows (with their Event) and Events as one relation. */
const SCOPES = sql`(
  select 'show' as kind, s.id, s.title, s.ownership, s.event_id, e.name as event_name,
    s.created_at, s.last_active_at, s.expires_at, s.deleted_at
  from ${shows} s left join ${events} e on e.id = s.event_id
  union all
  select 'event', e.id, e.name, e.ownership, null, null,
    e.created_at, e.last_active_at, null, e.deleted_at
  from ${events} e
) x`;

function scopeRow(r: ScopeSqlRow): ScopeRow {
  return {
    kind: r.kind,
    id: r.id,
    title: r.title,
    ownership: r.ownership === 'account' ? 'account' : 'anonymous',
    eventId: r.event_id,
    eventName: r.event_name,
    owners: r.owners,
    createdAt: ms(r.created_at) ?? 0,
    lastActiveAt: ms(r.last_active_at) ?? 0,
    expiresAt: ms(r.expires_at),
    deletedAt: ms(r.deleted_at),
  };
}

/** V1.1 slice 11c: Shows/Events administration and the access view on PostgreSQL. */
export class PgScopeAdminStore implements ScopeAdminRepository {
  readonly #lifecycle: PgLifecycleStore;

  constructor(private readonly db: Database) {
    this.#lifecycle = new PgLifecycleStore(db);
  }

  async listScopes(
    query: ScopeListQuery,
  ): Promise<{ readonly rows: readonly ScopeRow[]; readonly total: number }> {
    const where: SQL[] = [sql`true`];
    if (query.kind !== 'all') where.push(sql`x.kind = ${query.kind}`);
    if (query.state === 'deleted') where.push(sql`x.deleted_at is not null`);
    if (query.state === 'claimed') where.push(sql`x.ownership = 'account'`);
    if (query.state === 'anonymous') where.push(sql`x.ownership = 'anonymous'`);
    if (query.query) {
      const q = like(query.query);
      where.push(sql`(x.title ilike ${q}
        ${UUID.test(query.query) ? sql`or x.id = ${query.query}::uuid` : sql``}
        or exists (
          select 1 from ${accessGrants} g join ${accounts} a on a.id = g.account_id
          where g.kind = 'member' and g.role = 'owner' and g.revoked_at is null
            and (g.show_id = x.id or g.event_id = x.id) and a.email ilike ${q}))`);
    }
    const cond = sql.join(where, sql` and `);
    const rows = await this.db.execute<ScopeSqlRow>(sql`
      select x.*, ${OWNERS(sql`x.id`)} as owners from ${SCOPES}
      where ${cond}
      order by x.created_at desc, x.id
      limit ${query.limit} offset ${query.offset}`);
    const total = await this.db.execute<{ n: number }>(
      sql`select count(*)::int as n from ${SCOPES} where ${cond}`,
    );
    return { rows: rows.rows.map(scopeRow), total: total.rows[0]?.n ?? 0 };
  }

  async findScope(kind: 'show' | 'event', id: string): Promise<ScopeDetailRow | null> {
    if (!UUID.test(id)) return null;
    const found = await this.db.execute<ScopeSqlRow>(sql`
      select x.*, ${OWNERS(sql`x.id`)} as owners from ${SCOPES}
      where x.kind = ${kind} and x.id = ${id}::uuid`);
    const row = found.rows[0];
    if (!row) return null;
    const showIds = sql`(${
      kind === 'show'
        ? sql`select ${id}::uuid`
        : sql`select id from ${shows} where event_id = ${id}::uuid`
    })`;
    const counts = await this.db.execute<{
      queues: number;
      items: number;
      boards: number;
      rooms: number;
      running: number;
    }>(sql`select
      (select count(*)::int from queues where show_id in ${showIds}) as queues,
      (select count(*)::int from queue_items i join queues q on q.id = i.queue_id
        where q.show_id in ${showIds}) as items,
      (select count(*)::int from boards b where b.show_id in ${showIds}
        ${kind === 'event' ? sql`or b.event_id = ${id}::uuid` : sql``}) as boards,
      (select count(*)::int from rooms r where r.event_id = ${kind === 'event' ? id : null}::uuid) as rooms,
      (select count(*)::int from item_timers t join queue_items i on i.id = t.queue_item_id
        join queues q on q.id = i.queue_id
        where q.show_id in ${showIds} and t.status = 'running') as running`);
    const c = counts.rows[0];
    const placed =
      kind === 'event'
        ? await this.db
            .select({ id: shows.id, title: shows.title, roomName: rooms.name })
            .from(shows)
            .leftJoin(rooms, eq(rooms.id, shows.roomId))
            .where(eq(shows.eventId, id))
            .orderBy(shows.eventPosition)
        : [];
    return {
      ...scopeRow(row),
      queues: c?.queues ?? 0,
      items: c?.items ?? 0,
      boards: c?.boards ?? 0,
      rooms: c?.rooms ?? 0,
      runningTimers: c?.running ?? 0,
      shows: placed,
    };
  }

  async listScopeGrants(kind: 'show' | 'event', id: string): Promise<readonly SupportGrantRow[]> {
    if (!UUID.test(id)) return [];
    const rows = await this.db
      .select({ grant: accessGrants, email: accounts.email })
      .from(accessGrants)
      .leftJoin(accounts, eq(accounts.id, accessGrants.accountId))
      .where(eq(scopeColumn(kind), id))
      .orderBy(desc(accessGrants.createdAt));
    return rows.map((r) => ({ grant: grantFromRow(r.grant), accountEmail: r.email }));
  }

  async listScopeDevices(kind: 'show' | 'event', id: string): Promise<readonly ScopeDeviceRow[]> {
    if (!UUID.test(id)) return [];
    const rows = await this.db
      .select({ device: devices, boardName: boards.name })
      .from(devices)
      .leftJoin(boards, eq(boards.id, devices.assignedBoardId))
      .where(eq(kind === 'show' ? devices.showId : devices.eventId, id))
      .orderBy(desc(devices.createdAt));
    return rows.map(({ device: d, boardName }) => ({
      id: DeviceId(d.id),
      name: d.name,
      boardName,
      createdAt: d.createdAt.getTime(),
      lastSeenAt: ms(d.lastSeenAt),
      revokedAt: ms(d.revokedAt),
    }));
  }

  async listScopeAudit(
    kind: 'show' | 'event',
    id: string,
    limit: number,
  ): Promise<readonly AuditRecord[]> {
    if (!UUID.test(id)) return [];
    const rows = await this.db
      .select()
      .from(auditEvents)
      .where(eq(kind === 'show' ? auditEvents.showId : auditEvents.eventId, id))
      .orderBy(desc(auditEvents.at), desc(auditEvents.seq))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      showId: r.showId === null ? null : ShowId(r.showId),
      eventId: r.eventId === null ? null : EventId(r.eventId),
      at: r.at.getTime(),
      actor: {
        kind: r.actorKind,
        id: r.actorId,
        ...(r.actorImpersonatedBy !== null ? { impersonatedBy: r.actorImpersonatedBy } : {}),
      },
      action: r.action,
      resource: { kind: r.resourceKind, id: r.resourceId },
      details: r.details,
    }));
  }

  async listOwners(kind: 'show' | 'event', id: string): Promise<readonly ScopeOwnerRow[]> {
    return this.#owners(this.db, kind, id);
  }

  async #owners(db: Db, kind: 'show' | 'event', id: string): Promise<ScopeOwnerRow[]> {
    if (!UUID.test(id)) return [];
    const rows = await db
      .select({ grantId: accessGrants.id, accountId: accounts.id, email: accounts.email })
      .from(accessGrants)
      .innerJoin(accounts, eq(accounts.id, accessGrants.accountId))
      .where(
        and(
          eq(scopeColumn(kind), id),
          eq(accessGrants.kind, 'member'),
          eq(accessGrants.role, 'owner'),
          isNull(accessGrants.revokedAt),
        ),
      )
      .orderBy(accessGrants.createdAt);
    return rows.map((r) => ({
      grantId: GrantId(r.grantId),
      accountId: AccountId(r.accountId),
      email: r.email,
    }));
  }

  async softDeleteScope(
    scope: ScopeRefRow,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<DeletedScopesEffect | null> {
    return this.db.transaction(async (tx) => {
      const effect = await softDeleteScopeTx(tx, scope, at);
      if (!effect) return null;
      await tx
        .insert(platformAuditEvents)
        .values(
          platformAuditRow({ ...audit, details: { ...audit.details, showIds: effect.showIds } }),
        );
      return effect;
    });
  }

  async restoreScope(
    scope: ScopeRefRow,
    at: EpochMs,
    minExpiry: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<boolean> {
    return this.#lifecycle.restore(scope, at, minExpiry, audit);
  }

  async transferOwnership(
    input: Parameters<ScopeAdminRepository['transferOwnership']>[0],
  ): Promise<{ readonly revokedGrantIds: readonly GrantId[] } | null> {
    return this.db.transaction(async (tx) => {
      // Compare-and-set: the previous owner's grant must still be an active owner grant.
      const from = await tx
        .update(accessGrants)
        .set({ revokedAt: toDate(input.at) })
        .where(
          and(
            eq(accessGrants.id, input.fromGrantId),
            eq(scopeColumn(input.scope.kind), input.scope.id),
            eq(accessGrants.role, 'owner'),
            isNull(accessGrants.revokedAt),
          ),
        )
        .returning({ id: accessGrants.id });
      if (from.length === 0) return null;
      const revoked = await grantOwnershipTx(
        tx,
        input.scope,
        input.to,
        input.ownerGrantId,
        input.at,
      );
      if (input.masterGrant) {
        await tx.insert(accessGrants).values({
          id: input.masterGrant.id,
          kind: 'member',
          showId: input.scope.kind === 'show' ? input.scope.id : null,
          eventId: input.scope.kind === 'event' ? input.scope.id : null,
          accountId: input.masterGrant.accountId,
          role: 'master',
          createdAt: toDate(input.at),
        });
      }
      if (input.emails.length > 0) await tx.insert(emailOutbox).values(input.emails.map(outboxRow));
      await tx.insert(auditEvents).values(auditRows([input.scoped]));
      await tx.insert(platformAuditEvents).values(platformAuditRow(input.audit));
      return { revokedGrantIds: [GrantId(input.fromGrantId), ...revoked] };
    });
  }

  async revokeAll(input: Parameters<ScopeAdminRepository['revokeAll']>[0]): Promise<RevokedAccess> {
    return this.db.transaction(async (tx) => {
      const when = toDate(input.at);
      let grantIds: GrantId[] = [];
      let deviceIds: DeviceId[] = [];
      let accountIds: AccountId[] = [];
      if (input.type === 'device') {
        const done = await tx
          .update(devices)
          .set({ revokedAt: when, revision: sql`${devices.revision} + 1` })
          .where(
            and(
              eq(input.scope.kind === 'show' ? devices.showId : devices.eventId, input.scope.id),
              isNull(devices.revokedAt),
            ),
          )
          .returning({ id: devices.id });
        deviceIds = done.map((d) => DeviceId(d.id));
      } else {
        const done = await tx
          .update(accessGrants)
          .set({ revokedAt: when })
          .where(
            and(
              eq(scopeColumn(input.scope.kind), input.scope.id),
              eq(accessGrants.kind, input.type),
              isNull(accessGrants.revokedAt),
              or(isNull(accessGrants.expiresAt), sql`${accessGrants.expiresAt} > ${when}`),
            ),
          )
          .returning({ id: accessGrants.id, accountId: accessGrants.accountId });
        grantIds = done.map((g) => GrantId(g.id));
        accountIds = [
          ...new Set(done.flatMap((g) => (g.accountId ? [AccountId(g.accountId)] : []))),
        ];
      }
      await tx.insert(auditEvents).values(
        auditRows([
          {
            ...input.scoped,
            details: { ...input.scoped.details, count: grantIds.length + deviceIds.length },
          },
        ]),
      );
      await tx.insert(platformAuditEvents).values(
        platformAuditRow({
          ...input.audit,
          details: { ...input.audit.details, count: grantIds.length + deviceIds.length },
        }),
      );
      return { grantIds, deviceIds, accountIds };
    });
  }

  async revokeDevice(
    id: DeviceId,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<{ readonly scope: ScopeRefRow } | null> {
    if (!UUID.test(id)) return null;
    return this.db.transaction(async (tx) => {
      const [done] = await tx
        .update(devices)
        .set({ revokedAt: toDate(at), revision: sql`${devices.revision} + 1` })
        .where(and(eq(devices.id, id), isNull(devices.revokedAt)))
        .returning({ showId: devices.showId, eventId: devices.eventId, name: devices.name });
      if (!done) return null;
      const scope: ScopeRefRow = done.showId
        ? { kind: 'show', id: done.showId }
        : { kind: 'event', id: done.eventId ?? '' };
      await tx
        .insert(platformAuditEvents)
        .values(
          platformAuditRow({ ...audit, details: { ...audit.details, name: done.name, scope } }),
        );
      return { scope };
    });
  }

  async listAccess(
    query: AccessListQuery,
    now: EpochMs,
  ): Promise<{ readonly rows: readonly AccessRow[]; readonly total: number }> {
    const at = toDate(now);
    const rel = sql`(
      select g.kind as type, g.id, g.label, g.role,
        case when g.show_id is not null then 'show' else 'event' end as scope_kind,
        coalesce(g.show_id, g.event_id) as scope_id,
        coalesce(s.title, e.name) as scope_title,
        a.email as account_email, g.created_at, g.expires_at, g.revoked_at,
        null::timestamptz as last_seen_at
      from ${accessGrants} g
        left join ${shows} s on s.id = g.show_id
        left join ${events} e on e.id = g.event_id
        left join ${accounts} a on a.id = g.account_id
      union all
      select 'device', d.id, d.name, null,
        case when d.show_id is not null then 'show' else 'event' end,
        coalesce(d.show_id, d.event_id), coalesce(s.title, e.name),
        null, d.created_at, null, d.revoked_at, d.last_seen_at
      from ${devices} d
        left join ${shows} s on s.id = d.show_id
        left join ${events} e on e.id = d.event_id
    ) x`;
    const where: SQL[] = [sql`true`];
    if (query.type !== 'all') where.push(sql`x.type = ${query.type}`);
    if (query.status === 'active') {
      where.push(sql`x.revoked_at is null and (x.expires_at is null or x.expires_at > ${at})`);
    }
    if (query.status === 'revoked') where.push(sql`x.revoked_at is not null`);
    if (query.status === 'expired') {
      where.push(sql`x.revoked_at is null and x.expires_at <= ${at}`);
    }
    if (query.query) {
      const q = like(query.query);
      where.push(sql`(x.scope_title ilike ${q} or x.account_email ilike ${q}
        ${UUID.test(query.query) ? sql`or x.scope_id = ${query.query}::uuid or x.id = ${query.query}::uuid` : sql``})`);
    }
    const cond = sql.join(where, sql` and `);
    const rows = await this.db.execute<{
      type: AccessType;
      id: string;
      label: string | null;
      role: string | null;
      scope_kind: 'show' | 'event';
      scope_id: string;
      scope_title: string | null;
      account_email: string | null;
      created_at: Date;
      expires_at: Date | null;
      revoked_at: Date | null;
      last_seen_at: Date | null;
    }>(sql`select * from ${rel} where ${cond}
      order by x.created_at desc, x.id limit ${query.limit} offset ${query.offset}`);
    const total = await this.db.execute<{ n: number }>(
      sql`select count(*)::int as n from ${rel} where ${cond}`,
    );
    return {
      total: total.rows[0]?.n ?? 0,
      rows: rows.rows.map((r) => ({
        type: r.type,
        id: r.id,
        label: r.label,
        role: r.role,
        scope: { kind: r.scope_kind, id: r.scope_id, title: r.scope_title ?? r.scope_id },
        accountEmail: r.account_email,
        createdAt: ms(r.created_at) ?? 0,
        expiresAt: ms(r.expires_at),
        revokedAt: ms(r.revoked_at),
        lastSeenAt: ms(r.last_seen_at),
      })),
    };
  }
}
