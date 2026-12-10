import type { OutgoingEmail, PlatformStaffRepository, StaffRecord } from '@klockr/application';
import {
  AccountId,
  type Account,
  type EpochMs,
  type PlatformAuditRecord,
  type PlatformSession,
  type StaffRole,
  type StaffStatus,
} from '@klockr/domain';
import { and, asc, count, eq, isNotNull, isNull } from 'drizzle-orm';
import { accountFromRow, outboxRow, platformAuditRow } from './account-store';
import type { Database } from './client';
import {
  accountSessions,
  accounts,
  emailOutbox,
  platformAuditEvents,
  platformSessions,
  platformStaff,
} from './schema';

const toDate = (ms: EpochMs): Date => new Date(ms);
const toMsOrNull = (d: Date | null): EpochMs | null => (d === null ? null : d.getTime());

function staffFromRow(row: typeof platformStaff.$inferSelect, email: string): StaffRecord {
  return {
    accountId: AccountId(row.accountId),
    email,
    role: row.role as StaffRole,
    status: row.status as StaffStatus,
    totpEnrolledAt: toMsOrNull(row.totpEnrolledAt),
    addedBy: row.addedBy === null ? null : AccountId(row.addedBy),
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    lastSignInAt: toMsOrNull(row.lastSignInAt),
    totpSecret: row.totpSecret,
    totpPendingSecret: row.totpPendingSecret,
    totpLastStep: row.totpLastStep,
    recoveryCodeHashes: row.recoveryCodeHashes,
    codeFailures: row.codeFailures,
    codeLockedUntil: toMsOrNull(row.codeLockedUntil),
  };
}

function sessionFromRow(row: typeof platformSessions.$inferSelect): PlatformSession {
  return {
    id: row.id,
    accountId: AccountId(row.accountId),
    accountSessionId: row.accountSessionId,
    createdAt: row.createdAt.getTime(),
    lastUsedAt: row.lastUsedAt.getTime(),
    expiresAt: row.expiresAt.getTime(),
    stepUpAt: row.stepUpAt.getTime(),
    revokedAt: toMsOrNull(row.revokedAt),
  };
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

async function revokeAccess(tx: Tx | Database, accountId: AccountId, at: EpochMs) {
  await tx
    .update(platformSessions)
    .set({ revokedAt: toDate(at) })
    .where(and(eq(platformSessions.accountId, accountId), isNull(platformSessions.revokedAt)));
  await tx
    .update(accountSessions)
    .set({ revokedAt: toDate(at) })
    .where(and(eq(accountSessions.impersonatedBy, accountId), isNull(accountSessions.revokedAt)));
}

/** V1.1 (ADR-0014): platform staff and platform sessions on PostgreSQL. */
export class PgPlatformStaffStore implements PlatformStaffRepository {
  constructor(private readonly db: Database) {}

  async findStaff(accountId: AccountId): Promise<StaffRecord | null> {
    const [row] = await this.db
      .select({ staff: platformStaff, email: accounts.email })
      .from(platformStaff)
      .innerJoin(accounts, eq(accounts.id, platformStaff.accountId))
      .where(eq(platformStaff.accountId, accountId))
      .limit(1);
    return row ? staffFromRow(row.staff, row.email) : null;
  }

  async listStaff(): Promise<readonly StaffRecord[]> {
    const rows = await this.db
      .select({ staff: platformStaff, email: accounts.email })
      .from(platformStaff)
      .innerJoin(accounts, eq(accounts.id, platformStaff.accountId))
      .orderBy(asc(platformStaff.createdAt), asc(accounts.email));
    return rows.map((r) => staffFromRow(r.staff, r.email));
  }

  async countActiveOwners(): Promise<number> {
    const [row] = await this.db
      .select({ n: count() })
      .from(platformStaff)
      .where(
        and(
          eq(platformStaff.role, 'owner'),
          eq(platformStaff.status, 'active'),
          isNotNull(platformStaff.totpEnrolledAt),
        ),
      );
    return row?.n ?? 0;
  }

  async saveStaff(record: StaffRecord, audit: PlatformAuditRecord | null): Promise<void> {
    const values = {
      accountId: record.accountId,
      role: record.role,
      status: record.status,
      totpSecret: record.totpSecret,
      totpPendingSecret: record.totpPendingSecret,
      totpEnrolledAt: record.totpEnrolledAt === null ? null : toDate(record.totpEnrolledAt),
      totpLastStep: record.totpLastStep,
      recoveryCodeHashes: [...record.recoveryCodeHashes],
      codeFailures: record.codeFailures,
      codeLockedUntil: record.codeLockedUntil === null ? null : toDate(record.codeLockedUntil),
      addedBy: record.addedBy,
      createdAt: toDate(record.createdAt),
      updatedAt: toDate(record.updatedAt),
      lastSignInAt: record.lastSignInAt === null ? null : toDate(record.lastSignInAt),
    };
    const { accountId: _id, createdAt: _created, ...update } = values;
    await this.db.transaction(async (tx) => {
      await tx
        .insert(platformStaff)
        .values(values)
        .onConflictDoUpdate({ target: platformStaff.accountId, set: update });
      if (audit) await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
    });
  }

  async removeStaff(accountId: AccountId, at: EpochMs, audit: PlatformAuditRecord): Promise<void> {
    await this.db.transaction(async (tx) => {
      await revokeAccess(tx, accountId, at);
      await tx.delete(platformStaff).where(eq(platformStaff.accountId, accountId));
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
    });
  }

  async ensureAccount(candidate: Account): Promise<Account> {
    // One row per e-mail address, also under concurrent creation.
    await this.db
      .insert(accounts)
      .values({
        id: candidate.id,
        email: candidate.email,
        displayName: candidate.displayName,
        createdAt: toDate(candidate.createdAt),
        lastLoginAt: null,
      })
      .onConflictDoNothing({ target: accounts.email });
    const [row] = await this.db
      .select()
      .from(accounts)
      .where(eq(accounts.email, candidate.email))
      .limit(1);
    if (!row) throw new Error('account upsert returned nothing');
    return accountFromRow(row);
  }

  async enqueueEmail(email: OutgoingEmail): Promise<void> {
    await this.db.insert(emailOutbox).values(outboxRow(email));
  }

  async createPlatformSession(session: PlatformSession, tokenHash: string): Promise<void> {
    await this.db.insert(platformSessions).values({
      id: session.id,
      tokenHash,
      accountId: session.accountId,
      accountSessionId: session.accountSessionId,
      createdAt: toDate(session.createdAt),
      lastUsedAt: toDate(session.lastUsedAt),
      expiresAt: toDate(session.expiresAt),
      stepUpAt: toDate(session.stepUpAt),
      revokedAt: null,
    });
  }

  async findPlatformSessionByTokenHash(tokenHash: string): Promise<PlatformSession | null> {
    const [row] = await this.db
      .select()
      .from(platformSessions)
      .where(eq(platformSessions.tokenHash, tokenHash))
      .limit(1);
    return row ? sessionFromRow(row) : null;
  }

  async touchPlatformSession(
    id: string,
    patch: { readonly lastUsedAt?: EpochMs; readonly stepUpAt?: EpochMs },
  ): Promise<void> {
    await this.db
      .update(platformSessions)
      .set({
        ...(patch.lastUsedAt === undefined ? {} : { lastUsedAt: toDate(patch.lastUsedAt) }),
        ...(patch.stepUpAt === undefined ? {} : { stepUpAt: toDate(patch.stepUpAt) }),
      })
      .where(eq(platformSessions.id, id));
  }

  async revokePlatformSession(id: string, at: EpochMs): Promise<void> {
    await this.db
      .update(platformSessions)
      .set({ revokedAt: toDate(at) })
      .where(and(eq(platformSessions.id, id), isNull(platformSessions.revokedAt)));
  }

  async revokeStaffAccess(accountId: AccountId, at: EpochMs): Promise<void> {
    await this.db.transaction((tx) => revokeAccess(tx, accountId, at));
  }
}
