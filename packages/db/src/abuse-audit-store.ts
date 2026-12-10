import type {
  AbuseAccountRow,
  AbuseClientDayRow,
  AbuseCounts,
  AbuseEmailRow,
  AbuseSignalRepository,
  AuditSearchQuery,
  AuditSearchRepository,
  AuditSearchRow,
} from '@klockr/application';
import { auditActorFamily, type AbuseKind, type EpochMs } from '@klockr/domain';
import { randomBytes } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import type { Database } from './client';
import {
  abuseCounters,
  abuseSalts,
  accessGrants,
  accounts,
  auditEvents,
  events,
  magicLinkChallenges,
  platformAuditEvents,
  shows,
} from './schema';

const DAY_MS = 24 * 60 * 60 * 1000;
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const ms = (d: Date | string | null): EpochMs | null => (d === null ? null : new Date(d).getTime());
const UUID_SQL = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

interface CounterRow extends Record<string, unknown> {
  day: string;
  client_hash: string;
  kind: string;
  count: number;
}

function groupClientDays(rows: readonly CounterRow[]): AbuseClientDayRow[] {
  const byKey = new Map<
    string,
    { day: string; clientHash: string; counts: Record<string, number> }
  >();
  for (const r of rows) {
    const key = `${r.day}|${r.client_hash}`;
    const row = byKey.get(key) ?? { day: r.day, clientHash: r.client_hash, counts: {} };
    row.counts[r.kind] = r.count;
    byKey.set(key, row);
  }
  return [...byKey.values()];
}

/**
 * V1.1 slice 11d: abuse day counters (§5.6) and the platform-wide audit search (§5.7) on
 * PostgreSQL. Never stores a client address; salts are random per day.
 */
export class PgAbuseAuditStore implements AbuseSignalRepository, AuditSearchRepository {
  constructor(private readonly db: Database) {}

  async daySalt(day: string): Promise<string> {
    await this.db
      .insert(abuseSalts)
      .values({ day, salt: randomBytes(32).toString('hex') })
      .onConflictDoNothing();
    const rows = await this.db.execute<{ salt: string }>(
      sql`select salt from ${abuseSalts} where day = ${day}`,
    );
    const salt = rows.rows[0]?.salt;
    if (!salt) throw new Error('abuse salt missing');
    return salt;
  }

  async increment(day: string, clientHash: string, kind: AbuseKind): Promise<void> {
    await this.db
      .insert(abuseCounters)
      .values({ day, clientHash, kind, count: 1 })
      .onConflictDoUpdate({
        target: [abuseCounters.day, abuseCounters.clientHash, abuseCounters.kind],
        set: { count: sql`${abuseCounters.count} + 1` },
      });
  }

  async dayTotals(fromDay: string): Promise<readonly { day: string; counts: AbuseCounts }[]> {
    const rows = await this.db.execute<{ day: string; kind: string; n: number }>(
      sql`select day, kind, sum(count)::int as n from ${abuseCounters}
        where day >= ${fromDay} group by day, kind order by day`,
    );
    const days = new Map<string, Record<string, number>>();
    for (const r of rows.rows) {
      const counts = days.get(r.day) ?? {};
      counts[r.kind] = r.n;
      days.set(r.day, counts);
    }
    return [...days.entries()].map(([day, counts]) => ({ day, counts }));
  }

  async busiestClientDays(fromDay: string, limit: number): Promise<readonly AbuseClientDayRow[]> {
    const rows = await this.db.execute<CounterRow & { total: number }>(
      sql`with top as (
          select day, client_hash, sum(count) as total from ${abuseCounters}
          where day >= ${fromDay} group by day, client_hash
          order by total desc, day desc limit ${limit}
        )
        select c.day, c.client_hash, c.kind, c.count, top.total from ${abuseCounters} c
          join top on top.day = c.day and top.client_hash = c.client_hash
        order by top.total desc, c.day desc`,
    );
    return groupClientDays(rows.rows);
  }

  async clientDaysReaching(
    fromDay: string,
    minimum: Readonly<Record<AbuseKind, number>>,
    limit: number,
  ): Promise<readonly AbuseClientDayRow[]> {
    const reached = sql.join(
      Object.entries(minimum).map(([kind, n]) => sql`(kind = ${kind} and count >= ${n})`),
      sql` or `,
    );
    const rows = await this.db.execute<CounterRow>(
      sql`with hit as (
          select distinct day, client_hash from ${abuseCounters}
          where day >= ${fromDay} and (${reached})
          order by day desc limit ${limit}
        )
        select c.day, c.client_hash, c.kind, c.count from ${abuseCounters} c
          join hit on hit.day = c.day and hit.client_hash = c.client_hash
        order by c.day desc`,
    );
    return groupClientDays(rows.rows);
  }

  async topAccountCreators(now: EpochMs, limit: number): Promise<readonly AbuseAccountRow[]> {
    const week = new Date(now - 7 * DAY_MS);
    const day = new Date(now - DAY_MS);
    const rows = await this.db.execute<{
      id: string;
      email: string;
      blocked_at: Date | null;
      last24h: number;
      last7d: number;
    }>(
      sql`select a.id, a.email, a.blocked_at,
          count(*) filter (where g.created_at >= ${day})::int as last24h,
          count(*)::int as last7d
        from ${accessGrants} g join ${accounts} a on a.id = g.account_id
        where g.kind = 'member' and g.role = 'owner' and g.created_at >= ${week}
        group by a.id order by last7d desc, a.email limit ${limit}`,
    );
    return rows.rows.map((r) => ({
      accountId: r.id,
      email: r.email,
      blockedAt: ms(r.blocked_at),
      last24h: r.last24h,
      last7d: r.last7d,
    }));
  }

  async magicLinkRequests(since: EpochMs, limit: number): Promise<readonly AbuseEmailRow[]> {
    const rows = await this.db.execute<{
      email: string;
      requests: number;
      account_id: string | null;
      blocked_at: Date | null;
    }>(
      sql`select m.email, m.requests, a.id as account_id, a.blocked_at from (
          select email, count(*)::int as requests from ${magicLinkChallenges}
          where created_at >= ${new Date(since)} group by email
          order by requests desc, email limit ${limit}
        ) m left join ${accounts} a on a.email = m.email
        order by m.requests desc, m.email`,
    );
    return rows.rows.map((r) => ({
      email: r.email,
      requests: r.requests,
      accountId: r.account_id,
      blockedAt: ms(r.blocked_at),
    }));
  }

  async purgeAbuse(countersFrom: string, saltsFrom: string): Promise<number> {
    const counters = await this.db.execute(
      sql`delete from ${abuseCounters} where day < ${countersFrom}`,
    );
    await this.db.execute(sql`delete from ${abuseSalts} where day < ${saltsFrom}`);
    return counters.rowCount ?? 0;
  }

  async searchAudit(
    q: AuditSearchQuery,
  ): Promise<{ readonly rows: readonly AuditSearchRow[]; readonly total: number }> {
    const branches: SQL[] = [];
    if (q.source !== 'scope') {
      branches.push(sql`select 'platform' as source, p.id, p.at, p.seq,
          case when p.admin_email like 'system:%' then 'system' else 'staff' end as actor_kind,
          p.admin_account_id::text as actor_id, p.admin_email as actor_label,
          null::text as impersonated_by, p.action, p.target_kind, p.target_id,
          null::text as scope_kind, null::uuid as scope_id, null::text as scope_title, p.details
        from ${platformAuditEvents} p`);
    }
    if (q.source !== 'platform') {
      // A Show placed in an Event records both ids: the Show is the more specific scope.
      // Same column names as the platform branch: either may be the only one.
      branches.push(sql`select 'scope' as source, a.id, a.at, a.seq, a.actor_kind, a.actor_id,
          ua.email as actor_label, ia.email as impersonated_by, a.action,
          a.resource_kind as target_kind, a.resource_id as target_id,
          case when a.show_id is not null then 'show' else 'event' end as scope_kind,
          coalesce(a.show_id, a.event_id) as scope_id, coalesce(s.title, e.name) as scope_title,
          a.details
        from ${auditEvents} a
          left join ${shows} s on s.id = a.show_id
          left join ${events} e on e.id = a.event_id and a.show_id is null
          -- Actor ids are free text (grant ids, Device ids, 'system'): cast only real uuids.
          left join ${accounts} ua on a.actor_kind in ('user', 'platform_admin')
            and ua.id = case when a.actor_id ~* ${UUID_SQL} then a.actor_id::uuid end
          left join ${accounts} ia on ia.id = case
            when a.actor_impersonated_by ~* ${UUID_SQL} then a.actor_impersonated_by::uuid end`);
    }
    const rel = sql`(${sql.join(branches, sql` union all `)}) x`;
    const where: SQL[] = [sql`true`];
    switch (q.actor) {
      case 'staff':
        where.push(sql`x.actor_kind in ('staff', 'platform_admin')`);
        break;
      case 'system':
        where.push(sql`x.actor_kind = 'system'`);
        break;
      case 'account':
        where.push(sql`x.source = 'scope' and x.actor_kind = 'user'`);
        break;
      case 'other':
        where.push(
          sql`x.source = 'scope' and x.actor_kind not in ('user', 'platform_admin', 'system')`,
        );
        break;
      case 'all':
        break;
    }
    if (q.action)
      where.push(sql`x.action like ${`${q.action.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`);
    if (q.from !== null) where.push(sql`x.at >= ${new Date(q.from)}`);
    if (q.to !== null) where.push(sql`x.at <= ${new Date(q.to)}`);
    if (q.query) {
      const t = like(q.query);
      where.push(sql`(x.actor_id ilike ${t} or x.actor_label ilike ${t} or x.target_id ilike ${t}
        or x.scope_id::text ilike ${t} or x.scope_title ilike ${t})`);
    }
    const cond = sql.join(where, sql` and `);
    const rows = await this.db.execute<{
      source: 'platform' | 'scope';
      id: string;
      at: Date;
      actor_kind: string;
      actor_id: string | null;
      actor_label: string | null;
      impersonated_by: string | null;
      action: string;
      target_kind: string;
      target_id: string;
      scope_kind: 'show' | 'event' | null;
      scope_id: string | null;
      scope_title: string | null;
      details: Record<string, unknown>;
    }>(sql`select * from ${rel} where ${cond}
      order by x.at desc, x.seq desc limit ${q.limit} offset ${q.offset}`);
    const total = await this.db.execute<{ n: number }>(
      sql`select count(*)::int as n from ${rel} where ${cond}`,
    );
    return {
      total: total.rows[0]?.n ?? 0,
      rows: rows.rows.map((r) => ({
        source: r.source,
        id: r.id,
        at: new Date(r.at).getTime(),
        actor: {
          family: auditActorFamily(r.source, r.actor_kind, r.actor_label ?? ''),
          kind: r.actor_kind,
          id: r.actor_id,
          label: r.actor_label,
          impersonatedBy: r.impersonated_by,
        },
        action: r.action,
        target: { kind: r.target_kind, id: r.target_id },
        scope:
          r.scope_kind && r.scope_id
            ? { kind: r.scope_kind, id: r.scope_id, title: r.scope_title }
            : null,
        details: r.details,
      })),
    };
  }

  async purgePlatformAuditBefore(before: EpochMs): Promise<number> {
    const result = await this.db.execute(
      sql`delete from ${platformAuditEvents} where at < ${new Date(before)}`,
    );
    return result.rowCount ?? 0;
  }
}
