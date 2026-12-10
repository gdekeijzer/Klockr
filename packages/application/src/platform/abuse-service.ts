import type {
  AuditSearchRowDto,
  PlatformAbuseResponse,
  PlatformAuditSearchQuery,
  PlatformAuditSearchResponse,
} from '@klockr/contracts';
import {
  ABUSE_THRESHOLDS,
  abuseDay,
  abuseFlags,
  abuseRetentionStart,
  ACCOUNT_CREATION_THRESHOLD,
  MAGIC_LINK_FLOOD_THRESHOLD,
  ok,
  PLATFORM_AUDIT_RETENTION_MS,
  type AbuseKind,
  type Clock,
  type EpochMs,
} from '@klockr/domain';
import { appError, type CommandResult } from '../errors';
import type {
  AbuseClientDayRow,
  AbuseSignalRepository,
  AuditSearchQuery,
  AuditSearchRepository,
  AuditSearchRow,
  PlatformSupportRepository,
  TokenService,
} from '../ports';
import { platformAuditRecord } from './platform-audit';
import { requirePlatform, type StaffContext, type StaffDeps } from './staff-service';

/**
 * V1.1 slice 11d (docs/V1_1_PLATFORM_ADMIN.md §5.6–5.7, decisions D7/D8): abuse signals and the
 * audit search. Recording a signal never blocks or fails the request that caused it; showing
 * signals is `platform.read` and changes nothing — staff act from the account page.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

// --- recording -----------------------------------------------------------------------------------

export interface AbuseRecorderDeps {
  readonly abuse: AbuseSignalRepository;
  readonly tokens: Pick<TokenService, 'hash'>;
  readonly clock: Clock;
}

export interface AbuseRecorder {
  /** Count one event for the client address; never throws. */
  record(kind: AbuseKind, clientAddress: string): Promise<void>;
}

/**
 * Counts per client per UTC day under `hash(daySalt:address)`. The salt is cached for the day;
 * failures are reported to `onError` and swallowed (a signal is never worth a failed request).
 */
export function createAbuseRecorder(
  deps: AbuseRecorderDeps,
  onError: (error: unknown) => void = () => undefined,
): AbuseRecorder {
  let cached: { readonly day: string; readonly salt: Promise<string> } | null = null;
  const saltOf = (day: string): Promise<string> => {
    if (cached?.day !== day) {
      const salt = deps.abuse.daySalt(day);
      cached = { day, salt };
      // A failed lookup must not stick for the rest of the day.
      salt.catch(() => {
        if (cached?.salt === salt) cached = null;
      });
    }
    return cached.salt;
  };
  return {
    async record(kind, clientAddress) {
      try {
        const day = abuseDay(deps.clock.now());
        const salt = await saltOf(day);
        await deps.abuse.increment(day, deps.tokens.hash(`${salt}:${clientAddress}`), kind);
      } catch (error) {
        onError(error);
      }
    },
  };
}

// --- reading ---------------------------------------------------------------------------------------

export interface AbuseSignalDeps extends StaffDeps {
  readonly abuse: AbuseSignalRepository;
}

const CLIENT_ROWS = 50;

/** Hashes are long and meaningless; a short form is enough to tell client-days apart. */
const shortClient = (hash: string): string => hash.slice(0, 12);

export async function getAbuseSignals(
  ctx: StaffContext,
  deps: AbuseSignalDeps,
): Promise<CommandResult<PlatformAbuseResponse>> {
  const refused = requirePlatform(ctx, 'platform.read', deps);
  if (refused) return appError(refused.code, refused.message);
  const now = deps.clock.now();
  const fromDay = abuseRetentionStart(now);
  const [days, flagged, busiest, accounts, emails] = await Promise.all([
    deps.abuse.dayTotals(fromDay),
    deps.abuse.clientDaysReaching(fromDay, ABUSE_THRESHOLDS, CLIENT_ROWS),
    deps.abuse.busiestClientDays(fromDay, CLIENT_ROWS),
    deps.abuse.topAccountCreators(now, 20),
    deps.abuse.magicLinkRequests(now - DAY_MS, 20),
  ]);
  const seen = new Set<string>();
  const clients: AbuseClientDayRow[] = [];
  for (const row of [...flagged, ...busiest]) {
    const key = `${row.day}:${row.clientHash}`;
    if (seen.has(key)) continue;
    seen.add(key);
    clients.push(row);
  }
  return ok({
    thresholds: {
      perClientDay: { ...ABUSE_THRESHOLDS },
      magicLinksPerEmail24h: MAGIC_LINK_FLOOD_THRESHOLD,
      accountCreations7d: ACCOUNT_CREATION_THRESHOLD,
    },
    days: days.map((d) => ({ day: d.day, counts: { ...d.counts } })),
    clients: clients.slice(0, CLIENT_ROWS).map((c) => ({
      day: c.day,
      client: shortClient(c.clientHash),
      counts: { ...c.counts },
      flags: abuseFlags(c.counts),
    })),
    accounts: accounts.map((a) => ({ ...a, flagged: a.last7d >= ACCOUNT_CREATION_THRESHOLD })),
    emails: emails.map((e) => ({ ...e, flagged: e.requests >= MAGIC_LINK_FLOOD_THRESHOLD })),
  });
}

/** Number of flagged client-days today and yesterday (dashboard "needs attention"). */
export async function countRecentAbuseFlags(
  deps: Pick<AbuseSignalDeps, 'abuse' | 'clock'>,
): Promise<number> {
  const rows = await deps.abuse.clientDaysReaching(
    abuseDay(deps.clock.now() - DAY_MS),
    ABUSE_THRESHOLDS,
    CLIENT_ROWS,
  );
  return rows.length;
}

// --- audit search ----------------------------------------------------------------------------------

export interface AuditSearchDeps extends StaffDeps {
  readonly auditSearch: AuditSearchRepository;
  readonly platform: PlatformSupportRepository;
}

export const AUDIT_PAGE_SIZE = 50;
/** One export holds at most this many records; narrow the filter for more. */
export const AUDIT_EXPORT_LIMIT = 10_000;

function toQuery(q: PlatformAuditSearchQuery, limit: number, offset: number): AuditSearchQuery {
  return {
    source: q.source,
    actor: q.actor,
    query: q.query.toLowerCase(),
    action: q.action,
    from: q.from ?? null,
    to: q.to ?? null,
    limit,
    offset,
  };
}

const toDto = (r: AuditSearchRow): AuditSearchRowDto => ({
  ...r,
  actor: { ...r.actor },
  target: { ...r.target },
  scope: r.scope ? { ...r.scope } : null,
  details: { ...r.details },
});

export async function searchAudit(
  ctx: StaffContext,
  query: PlatformAuditSearchQuery,
  deps: AuditSearchDeps,
): Promise<CommandResult<PlatformAuditSearchResponse>> {
  const refused = requirePlatform(ctx, 'platform.read', deps);
  if (refused) return appError(refused.code, refused.message);
  const result = await deps.auditSearch.searchAudit(toQuery(query, AUDIT_PAGE_SIZE, query.offset));
  return ok({ rows: result.rows.map(toDto), total: result.total });
}

const CSV_COLUMNS = [
  'at',
  'source',
  'actor_family',
  'actor_kind',
  'actor_id',
  'actor',
  'impersonated_by',
  'action',
  'target_kind',
  'target_id',
  'scope_kind',
  'scope_id',
  'scope_title',
  'details',
] as const;

/**
 * One CSV cell: quoted when needed, and prefixed with `'` when it would start a spreadsheet
 * formula (CSV injection: `=`, `+`, `-`, `@`, tab, carriage return).
 */
export function csvCell(value: string | number | null): string {
  let text = value === null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function auditCsv(rows: readonly AuditSearchRow[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) {
    lines.push(
      [
        new Date(r.at).toISOString(),
        r.source,
        r.actor.family,
        r.actor.kind,
        r.actor.id,
        r.actor.label,
        r.actor.impersonatedBy,
        r.action,
        r.target.kind,
        r.target.id,
        r.scope?.kind ?? null,
        r.scope?.id ?? null,
        r.scope?.title ?? null,
        JSON.stringify(r.details),
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** CSV of the filtered audit (newest first, at most AUDIT_EXPORT_LIMIT rows); the export is audited. */
export async function exportAudit(
  ctx: StaffContext,
  query: PlatformAuditSearchQuery,
  deps: AuditSearchDeps,
): Promise<CommandResult<{ readonly csv: string; readonly rows: number; readonly total: number }>> {
  const refused = requirePlatform(ctx, 'platform.read', deps);
  if (refused) return appError(refused.code, refused.message);
  const result = await deps.auditSearch.searchAudit(toQuery(query, AUDIT_EXPORT_LIMIT, 0));
  await deps.platform.appendPlatformAudit(
    platformAuditRecord(
      deps,
      { id: ctx.account.id, email: ctx.account.email },
      'support.audit.export',
      { kind: 'audit', id: 'search' },
      {
        filters: {
          source: query.source,
          actor: query.actor,
          query: query.query,
          action: query.action,
          from: query.from ?? null,
          to: query.to ?? null,
        },
        rows: result.rows.length,
        total: result.total,
      },
    ),
  );
  return ok({ csv: auditCsv(result.rows), rows: result.rows.length, total: result.total });
}

// --- retention (worker) ----------------------------------------------------------------------------

export interface SignalRetentionDeps {
  readonly abuse: AbuseSignalRepository;
  readonly auditSearch: AuditSearchRepository;
  readonly clock: Clock;
}

/**
 * Abuse counters older than 14 days, day salts older than yesterday (after which that day's
 * hashes cannot be matched to an address any more) and platform audit older than two years (D8).
 * Scoped audit lives and is purged with its Show/Event.
 */
export async function runSignalRetention(
  deps: SignalRetentionDeps,
): Promise<{ readonly abuse: number; readonly platformAudit: number }> {
  const now: EpochMs = deps.clock.now();
  const abuse = await deps.abuse.purgeAbuse(abuseRetentionStart(now), abuseDay(now - DAY_MS));
  const platformAudit = await deps.auditSearch.purgePlatformAuditBefore(
    now - PLATFORM_AUDIT_RETENTION_MS,
  );
  return { abuse, platformAudit };
}
