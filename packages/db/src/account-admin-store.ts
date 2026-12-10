import type {
  AccountAdminRepository,
  AccountListQuery,
  AccountSessionRow,
  AppError,
  OutgoingEmail,
  SupportAccountRow,
} from '@klockr/application';
import {
  AccountId,
  err,
  ok,
  type Account,
  type EmailChangeRequest,
  type EpochMs,
  type PlatformAuditRecord,
  type Result,
} from '@klockr/domain';
import { alias } from 'drizzle-orm/pg-core';
import { and, count, desc, eq, gt, ilike, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { accountFromRow, outboxRow, platformAuditRow } from './account-store';
import type { Database } from './client';
import {
  accessGrants,
  accountEmailChanges,
  accountSessions,
  accounts,
  emailOutbox,
  platformAuditEvents,
  platformSessions,
  platformStaff,
} from './schema';

const toDate = (ms: EpochMs): Date => new Date(ms);
const toMsOrNull = (d: Date | null): EpochMs | null => (d === null ? null : d.getTime());
/** Escape LIKE wildcards in user input. */
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

function emailChangeFromRow(row: typeof accountEmailChanges.$inferSelect): EmailChangeRequest {
  return {
    id: row.id,
    accountId: AccountId(row.accountId),
    newEmail: row.newEmail,
    requestedBy: row.requestedBy === null ? null : AccountId(row.requestedBy),
    createdAt: row.createdAt.getTime(),
    expiresAt: row.expiresAt.getTime(),
    confirmedAt: toMsOrNull(row.confirmedAt),
    cancelledAt: toMsOrNull(row.cancelledAt),
  };
}

function auditFromRow(row: typeof platformAuditEvents.$inferSelect): PlatformAuditRecord {
  return {
    id: row.id,
    at: row.at.getTime(),
    adminAccountId: row.adminAccountId === null ? null : AccountId(row.adminAccountId),
    adminEmail: row.adminEmail,
    action: row.action,
    target: { kind: row.targetKind, id: row.targetId },
    details: row.details,
  };
}

/**
 * End every Account session of the Account (impersonations of it included), its platform
 * sessions and the impersonations it started. Returns the number of Account sessions ended.
 */
async function endSessions(tx: Tx, accountId: AccountId, at: EpochMs): Promise<number> {
  const ended = await tx
    .update(accountSessions)
    .set({ revokedAt: toDate(at) })
    .where(
      and(
        eq(accountSessions.accountId, accountId),
        isNull(accountSessions.revokedAt),
        gt(accountSessions.expiresAt, toDate(at)),
      ),
    )
    .returning({ id: accountSessions.id });
  await tx
    .update(platformSessions)
    .set({ revokedAt: toDate(at) })
    .where(and(eq(platformSessions.accountId, accountId), isNull(platformSessions.revokedAt)));
  await tx
    .update(accountSessions)
    .set({ revokedAt: toDate(at) })
    .where(and(eq(accountSessions.impersonatedBy, accountId), isNull(accountSessions.revokedAt)));
  return ended.length;
}

async function cancelEmailChanges(tx: Tx, accountId: AccountId, at: EpochMs): Promise<void> {
  await tx
    .update(accountEmailChanges)
    .set({ cancelledAt: toDate(at) })
    .where(
      and(
        eq(accountEmailChanges.accountId, accountId),
        isNull(accountEmailChanges.confirmedAt),
        isNull(accountEmailChanges.cancelledAt),
      ),
    );
}

/** V1.1 slice 11b: account administration by platform staff on PostgreSQL. */
export class PgAccountAdminStore implements AccountAdminRepository {
  constructor(private readonly db: Database) {}

  async listAccounts(
    query: AccountListQuery,
  ): Promise<{ readonly rows: readonly SupportAccountRow[]; readonly total: number }> {
    const conditions: SQL[] = [];
    if (query.query) {
      const byEmail = ilike(accounts.email, like(query.query));
      conditions.push(
        UUID.test(query.query) ? (or(byEmail, eq(accounts.id, query.query)) as SQL) : byEmail,
      );
    }
    if (query.status === 'blocked') conditions.push(isNotNull(accounts.blockedAt));
    if (query.status === 'staff') {
      conditions.push(
        sql`exists (select 1 from ${platformStaff} where ${platformStaff.accountId} = ${accounts.id})`,
      );
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const scopes = this.db
      .select({ accountId: accessGrants.accountId, n: count().as('n') })
      .from(accessGrants)
      .where(and(eq(accessGrants.kind, 'member'), isNull(accessGrants.revokedAt)))
      .groupBy(accessGrants.accountId)
      .as('scopes');
    const [rows, [total]] = await Promise.all([
      this.db
        .select({
          id: accounts.id,
          email: accounts.email,
          createdAt: accounts.createdAt,
          lastLoginAt: accounts.lastLoginAt,
          blockedAt: accounts.blockedAt,
          scopes: sql<number>`coalesce(${scopes.n}, 0)::int`,
        })
        .from(accounts)
        .leftJoin(scopes, eq(scopes.accountId, accounts.id))
        .where(where)
        .orderBy(desc(accounts.createdAt), accounts.id)
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ n: count() }).from(accounts).where(where),
    ]);
    return {
      total: total?.n ?? 0,
      rows: rows.map((r) => ({
        id: r.id,
        email: r.email,
        createdAt: r.createdAt.getTime(),
        lastLoginAt: toMsOrNull(r.lastLoginAt),
        blockedAt: toMsOrNull(r.blockedAt),
        scopes: r.scopes,
      })),
    };
  }

  async listActiveSessions(
    accountId: AccountId,
    now: EpochMs,
  ): Promise<readonly AccountSessionRow[]> {
    const staff = alias(accounts, 'impersonator');
    const rows = await this.db
      .select({
        id: accountSessions.id,
        createdAt: accountSessions.createdAt,
        expiresAt: accountSessions.expiresAt,
        impersonatedByEmail: staff.email,
      })
      .from(accountSessions)
      .leftJoin(staff, eq(staff.id, accountSessions.impersonatedBy))
      .where(
        and(
          eq(accountSessions.accountId, accountId),
          isNull(accountSessions.revokedAt),
          gt(accountSessions.expiresAt, toDate(now)),
        ),
      )
      .orderBy(desc(accountSessions.createdAt));
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.getTime(),
      expiresAt: r.expiresAt.getTime(),
      impersonatedByEmail: r.impersonatedByEmail,
    }));
  }

  async endAllSessions(
    accountId: AccountId,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<number> {
    return this.db.transaction(async (tx) => {
      const n = await endSessions(tx, accountId, at);
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
      return n;
    });
  }

  async setBlocked(
    accountId: AccountId,
    block: { readonly at: EpochMs; readonly reason: string } | null,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(accounts)
        .set({
          blockedAt: block ? toDate(block.at) : null,
          blockedReason: block?.reason ?? null,
        })
        .where(eq(accounts.id, accountId));
      if (block) {
        await endSessions(tx, accountId, block.at);
        await cancelEmailChanges(tx, accountId, block.at);
      }
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
    });
  }

  async listPlatformAuditFor(
    target: { readonly kind: string; readonly id: string },
    limit: number,
  ): Promise<readonly PlatformAuditRecord[]> {
    const rows = await this.db
      .select()
      .from(platformAuditEvents)
      .where(
        and(
          eq(platformAuditEvents.targetKind, target.kind),
          eq(platformAuditEvents.targetId, target.id),
        ),
      )
      .orderBy(desc(platformAuditEvents.seq))
      .limit(limit);
    return rows.map(auditFromRow);
  }

  async createEmailChange(
    request: EmailChangeRequest,
    tokenHash: string,
    email: OutgoingEmail,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await cancelEmailChanges(tx, request.accountId, request.createdAt);
      await tx.insert(accountEmailChanges).values({
        id: request.id,
        accountId: request.accountId,
        newEmail: request.newEmail,
        tokenHash,
        requestedBy: request.requestedBy,
        createdAt: toDate(request.createdAt),
        expiresAt: toDate(request.expiresAt),
      });
      await tx.insert(emailOutbox).values(outboxRow(email));
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
    });
  }

  async findEmailChangeByTokenHash(tokenHash: string): Promise<EmailChangeRequest | null> {
    const [row] = await this.db
      .select()
      .from(accountEmailChanges)
      .where(eq(accountEmailChanges.tokenHash, tokenHash))
      .limit(1);
    return row ? emailChangeFromRow(row) : null;
  }

  async findPendingEmailChange(
    accountId: AccountId,
    now: EpochMs,
  ): Promise<EmailChangeRequest | null> {
    const [row] = await this.db
      .select()
      .from(accountEmailChanges)
      .where(
        and(
          eq(accountEmailChanges.accountId, accountId),
          isNull(accountEmailChanges.confirmedAt),
          isNull(accountEmailChanges.cancelledAt),
          gt(accountEmailChanges.expiresAt, toDate(now)),
        ),
      )
      .orderBy(desc(accountEmailChanges.createdAt))
      .limit(1);
    return row ? emailChangeFromRow(row) : null;
  }

  async completeEmailChange(
    confirmed: EmailChangeRequest,
    notice: OutgoingEmail,
    audit: PlatformAuditRecord,
  ): Promise<Result<Account, AppError>> {
    const taken: AppError = {
      code: 'validation_failed',
      message: 'Another account already uses this address',
    };
    try {
      return await this.db.transaction(async (tx) => {
        const claimed = await tx
          .update(accountEmailChanges)
          .set({ confirmedAt: toDate(confirmed.confirmedAt ?? Date.now()) })
          .where(
            and(
              eq(accountEmailChanges.id, confirmed.id),
              isNull(accountEmailChanges.confirmedAt),
              isNull(accountEmailChanges.cancelledAt),
            ),
          )
          .returning({ id: accountEmailChanges.id });
        if (claimed.length === 0) {
          return err({
            code: 'revision_conflict',
            message: 'This confirmation link was already used',
          } satisfies AppError);
        }
        const [updated] = await tx
          .update(accounts)
          .set({ email: confirmed.newEmail })
          .where(eq(accounts.id, confirmed.accountId))
          .returning();
        if (!updated) return err(taken);
        await tx.insert(emailOutbox).values(outboxRow(notice));
        await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
        return ok(accountFromRow(updated));
      });
    } catch (error) {
      // The new address was taken between the request and its confirmation (unique e-mail).
      if ((error as { code?: string }).code === '23505') return err(taken);
      throw error;
    }
  }
}
