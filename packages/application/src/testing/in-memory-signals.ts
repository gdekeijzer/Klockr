import { auditActorFamily, type AbuseKind, type EpochMs } from '@klockr/domain';
import type {
  AbuseAccountRow,
  AbuseClientDayRow,
  AbuseCounts,
  AbuseEmailRow,
  AbuseSignalRepository,
  AuditSearchQuery,
  AuditSearchRepository,
  AuditSearchRow,
} from '../ports';
import type { InMemoryStore } from './in-memory-store';

const DAY_MS = 24 * 60 * 60 * 1000;

/** V1.1 slice 11d: abuse counters and the audit search over an InMemoryStore (tests). */
export class InMemorySignals implements AbuseSignalRepository, AuditSearchRepository {
  readonly salts = new Map<string, string>();
  /** `day|hash|kind` → count */
  readonly counters = new Map<string, number>();
  #salt = 0;

  constructor(private readonly store: InMemoryStore) {}

  daySalt(day: string): Promise<string> {
    let salt = this.salts.get(day);
    if (!salt) {
      salt = `salt-${String(++this.#salt)}-${day}`;
      this.salts.set(day, salt);
    }
    return Promise.resolve(salt);
  }

  increment(day: string, clientHash: string, kind: AbuseKind): Promise<void> {
    const key = `${day}|${clientHash}|${kind}`;
    this.counters.set(key, (this.counters.get(key) ?? 0) + 1);
    return Promise.resolve();
  }

  #clientDays(fromDay: string): AbuseClientDayRow[] {
    const rows = new Map<
      string,
      { day: string; clientHash: string; counts: Record<string, number> }
    >();
    for (const [key, n] of this.counters) {
      const [day = '', clientHash = '', kind = ''] = key.split('|');
      if (day < fromDay) continue;
      const id = `${day}|${clientHash}`;
      const row = rows.get(id) ?? { day, clientHash, counts: {} };
      row.counts[kind] = n;
      rows.set(id, row);
    }
    return [...rows.values()];
  }

  dayTotals(fromDay: string): Promise<readonly { day: string; counts: AbuseCounts }[]> {
    const days = new Map<string, Record<string, number>>();
    for (const row of this.#clientDays(fromDay)) {
      const totals = days.get(row.day) ?? {};
      for (const [k, n] of Object.entries(row.counts)) totals[k] = (totals[k] ?? 0) + n;
      days.set(row.day, totals);
    }
    return Promise.resolve(
      [...days.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([day, counts]) => ({ day, counts })),
    );
  }

  busiestClientDays(fromDay: string, limit: number): Promise<readonly AbuseClientDayRow[]> {
    const total = (r: AbuseClientDayRow) =>
      Object.values(r.counts).reduce((a: number, b) => a + b, 0);
    return Promise.resolve(
      this.#clientDays(fromDay)
        .sort((a, b) => total(b) - total(a))
        .slice(0, limit),
    );
  }

  clientDaysReaching(
    fromDay: string,
    minimum: Readonly<Record<AbuseKind, number>>,
    limit: number,
  ): Promise<readonly AbuseClientDayRow[]> {
    return Promise.resolve(
      this.#clientDays(fromDay)
        .filter((r) =>
          (Object.keys(minimum) as AbuseKind[]).some((k) => (r.counts[k] ?? 0) >= minimum[k]),
        )
        .slice(0, limit),
    );
  }

  topAccountCreators(now: EpochMs, limit: number): Promise<readonly AbuseAccountRow[]> {
    const rows = new Map<string, AbuseAccountRow>();
    for (const { grant } of this.store.grants.values()) {
      if (grant.kind !== 'member' || grant.role !== 'owner' || !grant.accountId) continue;
      if (grant.createdAt < now - 7 * DAY_MS) continue;
      const account = this.store.accounts.get(grant.accountId);
      if (!account) continue;
      const prev = rows.get(account.id);
      const recent = grant.createdAt >= now - DAY_MS ? 1 : 0;
      rows.set(account.id, {
        accountId: account.id,
        email: account.email,
        blockedAt: account.blockedAt ?? null,
        last24h: (prev?.last24h ?? 0) + recent,
        last7d: (prev?.last7d ?? 0) + 1,
      });
    }
    return Promise.resolve([...rows.values()].sort((a, b) => b.last7d - a.last7d).slice(0, limit));
  }

  magicLinkRequests(since: EpochMs, limit: number): Promise<readonly AbuseEmailRow[]> {
    const counts = new Map<string, number>();
    for (const { challenge } of this.store.magicLinks.values()) {
      if (challenge.createdAt < since) continue;
      counts.set(challenge.email, (counts.get(challenge.email) ?? 0) + 1);
    }
    const accounts = [...this.store.accounts.values()];
    return Promise.resolve(
      [...counts.entries()]
        .sort(([, a], [, b]) => b - a)
        .slice(0, limit)
        .map(([email, requests]) => {
          const account = accounts.find((a) => a.email === email);
          return {
            email,
            requests,
            accountId: account?.id ?? null,
            blockedAt: account?.blockedAt ?? null,
          };
        }),
    );
  }

  purgeAbuse(countersFrom: string, saltsFrom: string): Promise<number> {
    let n = 0;
    for (const key of [...this.counters.keys()]) {
      if ((key.split('|')[0] ?? '') < countersFrom) {
        this.counters.delete(key);
        n += 1;
      }
    }
    for (const day of [...this.salts.keys()]) if (day < saltsFrom) this.salts.delete(day);
    return Promise.resolve(n);
  }

  searchAudit(
    q: AuditSearchQuery,
  ): Promise<{ readonly rows: readonly AuditSearchRow[]; readonly total: number }> {
    const email = (id: string | null | undefined) =>
      id ? (this.store.accounts.get(id)?.email ?? null) : null;
    const all: AuditSearchRow[] = [];
    if (q.source !== 'scope') {
      for (const e of this.store.platformAudit) {
        all.push({
          source: 'platform',
          id: e.id,
          at: e.at,
          actor: {
            family: auditActorFamily('platform', 'staff', e.adminEmail),
            kind: e.adminEmail.startsWith('system:') ? 'system' : 'staff',
            id: e.adminAccountId,
            label: e.adminEmail,
            impersonatedBy: null,
          },
          action: e.action,
          target: { ...e.target },
          scope: null,
          details: e.details,
        });
      }
    }
    if (q.source !== 'platform') {
      for (const e of this.store.audit) {
        // A Show placed in an Event records both ids: the Show is the more specific scope.
        const scope = e.showId
          ? {
              kind: 'show' as const,
              id: e.showId,
              title: this.store.shows.get(e.showId)?.title ?? null,
            }
          : e.eventId
            ? {
                kind: 'event' as const,
                id: e.eventId,
                title: this.store.events.get(e.eventId)?.event.name ?? null,
              }
            : null;
        const accountActor = e.actor.kind === 'user' || e.actor.kind === 'platform_admin';
        all.push({
          source: 'scope',
          id: e.id,
          at: e.at,
          actor: {
            family: auditActorFamily('scope', e.actor.kind, ''),
            kind: e.actor.kind,
            id: e.actor.id,
            label: accountActor ? email(e.actor.id) : null,
            impersonatedBy: email(e.actor.impersonatedBy),
          },
          action: e.action,
          target: { ...e.resource },
          scope,
          details: e.details,
        });
      }
    }
    const text = (r: AuditSearchRow) =>
      [r.actor.id, r.actor.label, r.target.id, r.scope?.id, r.scope?.title]
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.toLowerCase());
    const rows = all
      .filter((r) => q.actor === 'all' || r.actor.family === q.actor)
      .filter((r) => !q.action || r.action.startsWith(q.action))
      .filter((r) => q.from === null || r.at >= q.from)
      .filter((r) => q.to === null || r.at <= q.to)
      .filter((r) => !q.query || text(r).some((t) => t.includes(q.query)))
      .sort((a, b) => b.at - a.at);
    return Promise.resolve({ rows: rows.slice(q.offset, q.offset + q.limit), total: rows.length });
  }

  purgePlatformAuditBefore(before: EpochMs): Promise<number> {
    const keep = this.store.platformAudit.filter((e) => e.at >= before);
    const removed = this.store.platformAudit.length - keep.length;
    this.store.platformAudit.splice(0, this.store.platformAudit.length, ...keep);
    return Promise.resolve(removed);
  }
}
