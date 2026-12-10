import type {
  AccountDeletion,
  AccountDeletionEffect,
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
  GrantId,
  ok,
  type Account,
  type EmailChangeRequest,
  type EpochMs,
  type PlatformAuditRecord,
  type Result,
} from '@klockr/domain';
import { alias } from 'drizzle-orm/pg-core';
import {
  and,
  count,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { accountFromRow, outboxRow, platformAuditRow } from './account-store';
import { grantOwnershipTx, softDeleteScopeTx } from './scope-admin-store';
import { restoreScopeTx } from './lifecycle-store';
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
    if (query.status === 'deleted') conditions.push(isNotNull(accounts.deletedAt));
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
          deletedAt: accounts.deletedAt,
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
        deletedAt: toMsOrNull(r.deletedAt),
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

  async deleteAccount(input: AccountDeletion): Promise<AccountDeletionEffect | null> {
    return this.db.transaction(async (tx) => {
      const at = toDate(input.at);
      const marked = await tx
        .update(accounts)
        .set({ deletedAt: at })
        .where(and(eq(accounts.id, input.accountId), isNull(accounts.deletedAt)))
        .returning({ id: accounts.id });
      if (marked.length === 0) return null;
      await endSessions(tx, input.accountId, input.at);
      await cancelEmailChanges(tx, input.accountId, input.at);
      // Every membership of the Account ends (owner grants included).
      const revoked = await tx
        .update(accessGrants)
        .set({ revokedAt: at })
        .where(and(eq(accessGrants.accountId, input.accountId), isNull(accessGrants.revokedAt)))
        .returning({
          id: accessGrants.id,
          showId: accessGrants.showId,
          eventId: accessGrants.eventId,
        });
      const transferred = new Set(input.transfers.map((t) => `${t.scope.kind}:${t.scope.id}`));
      const revokedIds = revoked.map((g) => GrantId(g.id));
      for (const t of input.transfers) {
        revokedIds.push(...(await grantOwnershipTx(tx, t.scope, t.to, t.grantId, input.at)));
      }
      const deleted = {
        showIds: [] as string[],
        eventIds: [] as string[],
        boardIds: [] as string[],
        deviceIds: [] as string[],
      };
      const deletedScopes: { kind: 'show' | 'event'; id: string }[] = [];
      for (const scope of input.deleteScopes) {
        const effect = await softDeleteScopeTx(tx, scope, input.at);
        if (!effect) continue;
        deletedScopes.push({ kind: scope.kind, id: scope.id });
        deleted.showIds.push(...effect.showIds);
        deleted.eventIds.push(...effect.eventIds);
        deleted.boardIds.push(...effect.boardIds);
        deleted.deviceIds.push(...effect.deviceIds);
      }
      // What a restore may undo: memberships not handed over, scopes deleted with the Account.
      await tx
        .update(accounts)
        .set({
          deletion: {
            grantIds: revoked
              .filter((g) => !transferred.has(g.showId ? `show:${g.showId}` : `event:${g.eventId}`))
              .map((g) => g.id),
            scopes: deletedScopes,
          },
        })
        .where(eq(accounts.id, input.accountId));
      if (input.emails.length > 0) await tx.insert(emailOutbox).values(input.emails.map(outboxRow));
      await tx.insert(platformAuditEvents).values(input.audit.map(platformAuditRow));
      return {
        revokedGrantIds: revokedIds,
        deleted,
        accountIds: [...new Set(input.transfers.map((t) => t.to))],
      };
    });
  }

  async restoreAccount(
    accountId: AccountId,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<{ readonly memberships: number; readonly scopes: number } | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ deletedAt: accounts.deletedAt, deletion: accounts.deletion })
        .from(accounts)
        .where(and(eq(accounts.id, accountId), isNotNull(accounts.deletedAt)))
        .for('update');
      if (!row?.deletedAt) return null;
      await tx
        .update(accounts)
        .set({ deletedAt: null, deletion: null })
        .where(eq(accounts.id, accountId));
      const grantIds = row.deletion?.grantIds ?? [];
      // Only grants still revoked by this deletion (same instant) come back.
      const memberships =
        grantIds.length > 0
          ? await tx
              .update(accessGrants)
              .set({ revokedAt: null })
              .where(
                and(inArray(accessGrants.id, grantIds), eq(accessGrants.revokedAt, row.deletedAt)),
              )
              .returning({ id: accessGrants.id })
          : [];
      let scopes = 0;
      for (const scope of row.deletion?.scopes ?? []) {
        if (await restoreScopeTx(tx, scope, at, row.deletedAt.getTime())) scopes += 1;
      }
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
      return { memberships: memberships.length, scopes };
    });
  }
}
