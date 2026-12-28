import type {
  HousekeepingCounts,
  LifecycleQueueRow,
  LifecycleRepository,
  LifecycleScopeKind,
  LifecycleScopeRef,
  RetentionPolicy,
} from '@klockr/application';
import {
  ANONYMOUS_SHOW_TTL_MS,
  cleanupActivityCutoff,
  cleanupExpiryCutoff,
  EXPIRY_WARNING_MS,
  purgeCutoff,
  type EpochMs,
  type PlatformAuditRecord,
} from '@klockr/domain';
import { and, eq, inArray, isNotNull, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import { platformAuditRow } from './account-store';
import type { Database } from './client';
import {
  accounts,
  accountSessions,
  demos,
  platformSessions,
  devicePairings,
  devices,
  emailOutbox,
  events,
  idempotencyRecords,
  magicLinkChallenges,
  memberInvitations,
  platformAuditEvents,
  shows,
} from './schema';

const toDate = (ms: EpochMs): Date => new Date(ms);
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** An Event has no expiry column: it follows the anonymous lifetime from its creation. */
const TTL = sql.raw(`interval '${String(ANONYMOUS_SHOW_TTL_MS)} milliseconds'`);

/**
 * Eligibility of a standalone anonymous Show (M7, domain `isCleanupEligible`): expired for the
 * grace period, no activity for the grace period, no Device of it seen within the grace period.
 * Shows placed in an Event are only handled with their Event.
 */
function showEligible(now: EpochMs): SQL {
  const expiry = toDate(cleanupExpiryCutoff(now));
  const activity = toDate(cleanupActivityCutoff(now));
  return sql`${shows.deletedAt} is null
    and ${shows.ownership} = 'anonymous'
    and ${shows.eventId} is null
    and ${shows.expiresAt} <= ${expiry}
    and ${shows.lastActiveAt} <= ${activity}
    and not exists (
      select 1 from ${devices}
      where ${devices.showId} = ${shows.id}
        and ${devices.revokedAt} is null
        and ${devices.lastSeenAt} > ${activity}
    )`;
}

/**
 * Eligibility of an anonymous Event: its own lifetime expired for the grace period, no activity
 * for the grace period, and every Show in it anonymous, expired and inactive as well (a claimed
 * or recently used Show protects the whole Event); no Device seen within the grace period.
 */
function eventEligible(now: EpochMs): SQL {
  const expiry = toDate(cleanupExpiryCutoff(now));
  const activity = toDate(cleanupActivityCutoff(now));
  return sql`${events.deletedAt} is null
    and ${events.ownership} = 'anonymous'
    and ${events.createdAt} + ${TTL} <= ${expiry}
    and ${events.lastActiveAt} <= ${activity}
    and not exists (
      select 1 from ${demos} dm where dm.event_id = ${events.id} and dm.expires_at > ${expiry}
    )
    and not exists (
      select 1 from ${shows} s
      where s.event_id = ${events.id}
        and s.deleted_at is null
        and (s.ownership <> 'anonymous' or s.last_active_at > ${activity} or s.expires_at > ${expiry})
    )
    and not exists (
      select 1 from ${devices} d
      where d.revoked_at is null
        and d.last_seen_at > ${activity}
        and (d.event_id = ${events.id}
          or d.show_id in (select s2.id from ${shows} s2 where s2.event_id = ${events.id}))
    )`;
}

/** M7 anonymous lifecycle on PostgreSQL (ADR-0010: used by the worker and platform support). */
export class PgLifecycleStore implements LifecycleRepository {
  constructor(private readonly db: Database) {}

  async findCleanupCandidates(now: EpochMs, limit: number): Promise<readonly LifecycleScopeRef[]> {
    const showRows = await this.db
      .select({ id: shows.id, title: shows.title })
      .from(shows)
      .where(showEligible(now))
      .orderBy(shows.expiresAt)
      .limit(limit);
    const eventRows = await this.db
      .select({ id: events.id, title: events.name })
      .from(events)
      .where(eventEligible(now))
      .orderBy(events.createdAt)
      .limit(limit);
    return [
      ...showRows.map((r) => ({ kind: 'show' as const, ...r })),
      ...eventRows.map((r) => ({ kind: 'event' as const, ...r })),
    ];
  }

  async softDelete(
    ref: LifecycleScopeRef,
    now: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (ref.kind === 'show') {
        // The WHERE clause is re-evaluated on the locked row: activity committed meanwhile wins.
        const done = await tx
          .update(shows)
          .set({ deletedAt: toDate(now) })
          .where(and(eq(shows.id, ref.id), showEligible(now)))
          .returning({ id: shows.id });
        if (done.length === 0) return false;
        await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
        return true;
      }
      // Lock the Event and its Shows first, so activity on any of them waits for this decision.
      await lockEvent(tx, ref.id);
      const done = await tx
        .update(events)
        .set({ deletedAt: toDate(now) })
        .where(and(eq(events.id, ref.id), eventEligible(now)))
        .returning({ id: events.id });
      if (done.length === 0) return false;
      const placed = await tx
        .update(shows)
        .set({ deletedAt: toDate(now) })
        .where(and(eq(shows.eventId, ref.id), isNull(shows.deletedAt)))
        .returning({ id: shows.id });
      await tx.insert(platformAuditEvents).values(
        platformAuditRow({
          ...audit,
          details: { ...audit.details, showIds: placed.map((s) => s.id) },
        }),
      );
      return true;
    });
  }

  async findPurgeable(now: EpochMs, limit: number): Promise<readonly LifecycleScopeRef[]> {
    const cutoff = toDate(purgeCutoff(now));
    const showRows = await this.db
      .select({ id: shows.id, title: shows.title })
      .from(shows)
      .where(and(isNull(shows.eventId), lte(shows.deletedAt, cutoff)))
      .limit(limit);
    const eventRows = await this.db
      .select({ id: events.id, title: events.name })
      .from(events)
      .where(lte(events.deletedAt, cutoff))
      .limit(limit);
    return [
      ...showRows.map((r) => ({ kind: 'show' as const, ...r })),
      ...eventRows.map((r) => ({ kind: 'event' as const, ...r })),
    ];
  }

  async purge(ref: LifecycleScopeRef, now: EpochMs, audit: PlatformAuditRecord): Promise<boolean> {
    const cutoff = toDate(purgeCutoff(now));
    return this.db.transaction(async (tx) => {
      if (ref.kind === 'show') {
        // Cascades to Queues, Items, timers, Boards, grants, Devices and the Show's audit.
        const done = await tx
          .delete(shows)
          .where(and(eq(shows.id, ref.id), isNull(shows.eventId), lte(shows.deletedAt, cutoff)))
          .returning({ id: shows.id });
        if (done.length === 0) return false;
        await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
        return true;
      }
      await lockEvent(tx, ref.id);
      const [event] = await tx
        .select({ id: events.id })
        .from(events)
        .where(and(eq(events.id, ref.id), lte(events.deletedAt, cutoff)));
      if (!event) return false;
      // Only the Shows deleted with the Event (a restored Event never reaches this point).
      const placed = await tx
        .delete(shows)
        .where(and(eq(shows.eventId, ref.id), isNotNull(shows.deletedAt)))
        .returning({ id: shows.id });
      await tx.delete(events).where(eq(events.id, ref.id));
      await tx.insert(platformAuditEvents).values(
        platformAuditRow({
          ...audit,
          details: { ...audit.details, showIds: placed.map((s) => s.id) },
        }),
      );
      return true;
    });
  }

  async restore(
    ref: Pick<LifecycleScopeRef, 'kind' | 'id'>,
    now: EpochMs,
    minExpiry: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<boolean> {
    const fresh = {
      deletedAt: null,
      lastActiveAt: toDate(now),
      // A saved Show never expires (null); an anonymous one gets a fresh lifetime.
      expiresAt: sql`case when ${shows.ownership} = 'anonymous' then greatest(${shows.expiresAt}, ${toDate(minExpiry)}) end`,
    };
    return this.db.transaction(async (tx) => {
      if (ref.kind === 'show') {
        const done = await tx
          .update(shows)
          .set(fresh)
          .where(and(eq(shows.id, ref.id), isNull(shows.eventId), isNotNull(shows.deletedAt)))
          .returning({ id: shows.id });
        if (done.length === 0) return false;
        await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
        return true;
      }
      await lockEvent(tx, ref.id);
      const [event] = await tx
        .select({ deletedAt: events.deletedAt })
        .from(events)
        .where(and(eq(events.id, ref.id), isNotNull(events.deletedAt)));
      if (!event?.deletedAt) return false;
      await tx
        .update(events)
        .set({ deletedAt: null, lastActiveAt: toDate(now) })
        .where(eq(events.id, ref.id));
      await tx
        .update(shows)
        .set(fresh)
        .where(and(eq(shows.eventId, ref.id), eq(shows.deletedAt, event.deletedAt)));
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
      return true;
    });
  }

  async findPurgeableAccounts(now: EpochMs, limit: number): Promise<readonly LifecycleScopeRef[]> {
    const rows = await this.db
      .select({ id: accounts.id, title: accounts.email })
      .from(accounts)
      .where(lte(accounts.deletedAt, toDate(purgeCutoff(now))))
      .limit(limit);
    // `kind` is not meaningful for an Account; the worker only uses the id.
    return rows.map((r) => ({ kind: 'show' as const, id: r.id, title: '' }));
  }

  async purgeAccount(id: string, now: EpochMs, audit: PlatformAuditRecord): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      // Cascades: sessions, platform sessions, member grants, invitations sent, e-mail changes.
      const done = await tx
        .delete(accounts)
        .where(and(eq(accounts.id, id), lte(accounts.deletedAt, toDate(purgeCutoff(now)))))
        .returning({ id: accounts.id });
      if (done.length === 0) return false;
      // Keep the id, not the address (D5): erase e-mail addresses from records about it.
      await tx
        .update(platformAuditEvents)
        .set({
          details: sql`${platformAuditEvents.details} - 'email' - 'from' - 'to' - 'newEmail'`,
        })
        .where(
          and(eq(platformAuditEvents.targetKind, 'account'), eq(platformAuditEvents.targetId, id)),
        );
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
      return true;
    });
  }

  async recordActivity(
    scopes: { readonly showIds: readonly string[]; readonly eventIds: readonly string[] },
    at: EpochMs,
  ): Promise<void> {
    const when = toDate(at);
    if (scopes.showIds.length > 0) {
      await this.db
        .update(shows)
        .set({ lastActiveAt: sql`greatest(${shows.lastActiveAt}, ${when})` })
        .where(and(inArray(shows.id, [...scopes.showIds]), isNull(shows.deletedAt)));
    }
    if (scopes.eventIds.length > 0) {
      await this.db
        .update(events)
        .set({ lastActiveAt: sql`greatest(${events.lastActiveAt}, ${when})` })
        .where(and(inArray(events.id, [...scopes.eventIds]), isNull(events.deletedAt)));
    }
  }

  async purgeExpiredRecords(now: EpochMs, policy: RetentionPolicy): Promise<HousekeepingCounts> {
    const before = (ms: number) => toDate(now - ms);
    const magicLinks = await this.db
      .delete(magicLinkChallenges)
      .where(lt(magicLinkChallenges.expiresAt, before(policy.shortLivedMs)))
      .returning({ id: magicLinkChallenges.id });
    const pairings = await this.db
      .delete(devicePairings)
      .where(lt(devicePairings.expiresAt, before(policy.shortLivedMs)))
      .returning({ id: devicePairings.id });
    // Impersonation sessions are sessions too; their start/end stay in the platform audit.
    const sessions = await this.db
      .delete(accountSessions)
      .where(
        or(
          lt(accountSessions.expiresAt, before(policy.sessionsMs)),
          lt(accountSessions.revokedAt, before(policy.sessionsMs)),
        ),
      )
      .returning({ id: accountSessions.id });
    // V1.1 platform sessions (a deleted Account session takes its platform sessions with it).
    const platform = await this.db
      .delete(platformSessions)
      .where(
        or(
          lt(platformSessions.expiresAt, before(policy.sessionsMs)),
          lt(platformSessions.revokedAt, before(policy.sessionsMs)),
        ),
      )
      .returning({ id: platformSessions.id });
    // ADR-0015: a customer's address goes 30 days after the demo ended.
    await this.db
      .update(demos)
      .set({ customerEmail: null })
      .where(
        and(isNotNull(demos.customerEmail), lt(demos.expiresAt, before(policy.invitationsMs))),
      );
    // Delivered, or given up (body erased, never sent).
    const outbox = await this.db
      .delete(emailOutbox)
      .where(
        or(
          lt(emailOutbox.sentAt, before(policy.outboxMs)),
          and(
            isNull(emailOutbox.sentAt),
            isNull(emailOutbox.body),
            lt(emailOutbox.createdAt, before(policy.outboxMs)),
          ),
        ),
      )
      .returning({ id: emailOutbox.id });
    const invitations = await this.db
      .delete(memberInvitations)
      .where(
        or(
          lt(memberInvitations.expiresAt, before(policy.invitationsMs)),
          lt(memberInvitations.acceptedAt, before(policy.invitationsMs)),
          lt(memberInvitations.revokedAt, before(policy.invitationsMs)),
        ),
      )
      .returning({ id: memberInvitations.id });
    const idempotency = await this.db
      .delete(idempotencyRecords)
      .where(lt(idempotencyRecords.createdAt, before(policy.idempotencyMs)))
      .returning({ key: idempotencyRecords.key });
    return {
      magicLinks: magicLinks.length,
      sessions: sessions.length + platform.length,
      pairings: pairings.length,
      outbox: outbox.length,
      invitations: invitations.length,
      idempotency: idempotency.length,
    };
  }

  async listLifecycleQueue(now: EpochMs, limit: number): Promise<readonly LifecycleQueueRow[]> {
    const warnFrom = toDate(now + EXPIRY_WARNING_MS);
    const showRows = await this.db
      .select(showColumns)
      .from(shows)
      .where(
        and(
          isNull(shows.eventId),
          or(
            isNotNull(shows.deletedAt),
            and(eq(shows.ownership, 'anonymous'), lte(shows.expiresAt, warnFrom)),
          ),
        ),
      )
      .orderBy(sql`${shows.deletedAt} desc nulls last`, shows.expiresAt)
      .limit(limit);
    const eventRows = await this.db
      .select(eventColumns)
      .from(events)
      .where(
        or(
          isNotNull(events.deletedAt),
          and(eq(events.ownership, 'anonymous'), sql`${events.createdAt} + ${TTL} <= ${warnFrom}`),
        ),
      )
      .orderBy(sql`${events.deletedAt} desc nulls last`, events.createdAt)
      .limit(limit);
    return [...eventRows.map(eventQueueRow), ...showRows.map(showQueueRow)];
  }

  async findLifecycleScope(
    kind: LifecycleScopeKind,
    id: string,
  ): Promise<LifecycleQueueRow | null> {
    if (!UUID.test(id)) return null;
    if (kind === 'show') {
      const [row] = await this.db
        .select(showColumns)
        .from(shows)
        .where(
          and(eq(shows.id, id), or(eq(shows.ownership, 'anonymous'), isNotNull(shows.deletedAt))),
        );
      return row ? showQueueRow(row) : null;
    }
    const [row] = await this.db
      .select(eventColumns)
      .from(events)
      .where(
        and(eq(events.id, id), or(eq(events.ownership, 'anonymous'), isNotNull(events.deletedAt))),
      );
    return row ? eventQueueRow(row) : null;
  }
}

/**
 * V1.1 slice 11c: restore a scope soft-deleted at exactly `deletedAt` (with an Account deletion);
 * a scope deleted at another moment (cleanup, staff) stays deleted. True when restored.
 */
export async function restoreScopeTx(
  tx: Tx,
  scope: { readonly kind: 'show' | 'event'; readonly id: string },
  now: EpochMs,
  deletedAt: EpochMs,
): Promise<boolean> {
  const when = toDate(deletedAt);
  const fresh = {
    deletedAt: null,
    lastActiveAt: toDate(now),
    expiresAt: sql`case when ${shows.ownership} = 'anonymous' then greatest(${shows.expiresAt}, ${toDate(now + ANONYMOUS_SHOW_TTL_MS)}) end`,
  };
  if (scope.kind === 'show') {
    const done = await tx
      .update(shows)
      .set(fresh)
      .where(and(eq(shows.id, scope.id), isNull(shows.eventId), eq(shows.deletedAt, when)))
      .returning({ id: shows.id });
    return done.length > 0;
  }
  await lockEvent(tx, scope.id);
  const done = await tx
    .update(events)
    .set({ deletedAt: null, lastActiveAt: toDate(now) })
    .where(and(eq(events.id, scope.id), eq(events.deletedAt, when)))
    .returning({ id: events.id });
  if (done.length === 0) return false;
  await tx
    .update(shows)
    .set(fresh)
    .where(and(eq(shows.eventId, scope.id), eq(shows.deletedAt, when)));
  return true;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function lockEvent(tx: Tx, eventId: string): Promise<void> {
  await tx.execute(sql`select id from ${events} where id = ${eventId} for update`);
  await tx.execute(sql`select id from ${shows} where event_id = ${eventId} for update`);
}

const showColumns = {
  id: shows.id,
  title: shows.title,
  ownership: shows.ownership,
  createdAt: shows.createdAt,
  lastActiveAt: shows.lastActiveAt,
  expiresAt: shows.expiresAt,
  deletedAt: shows.deletedAt,
};

const eventColumns = {
  id: events.id,
  title: events.name,
  ownership: events.ownership,
  createdAt: events.createdAt,
  lastActiveAt: events.lastActiveAt,
  deletedAt: events.deletedAt,
  shows: sql<number>`(select count(*)::int from ${shows} s where s.event_id = ${events.id})`,
};

const ownershipOf = (o: string) =>
  o === 'account' ? ('account' as const) : ('anonymous' as const);

function showQueueRow(r: {
  id: string;
  title: string;
  ownership: string;
  createdAt: Date;
  lastActiveAt: Date;
  expiresAt: Date | null;
  deletedAt: Date | null;
}): LifecycleQueueRow {
  return {
    kind: 'show',
    id: r.id,
    title: r.title,
    ownership: ownershipOf(r.ownership),
    createdAt: r.createdAt.getTime(),
    lastActiveAt: r.lastActiveAt.getTime(),
    expiresAt: r.ownership === 'anonymous' ? (r.expiresAt ?? r.createdAt).getTime() : null,
    deletedAt: r.deletedAt?.getTime() ?? null,
    shows: 1,
  };
}

function eventQueueRow(r: {
  id: string;
  title: string;
  ownership: string;
  createdAt: Date;
  lastActiveAt: Date;
  deletedAt: Date | null;
  shows: number;
}): LifecycleQueueRow {
  return {
    kind: 'event',
    id: r.id,
    title: r.title,
    ownership: ownershipOf(r.ownership),
    createdAt: r.createdAt.getTime(),
    lastActiveAt: r.lastActiveAt.getTime(),
    expiresAt: r.ownership === 'anonymous' ? r.createdAt.getTime() + ANONYMOUS_SHOW_TTL_MS : null,
    deletedAt: r.deletedAt?.getTime() ?? null,
    shows: r.shows,
  };
}
