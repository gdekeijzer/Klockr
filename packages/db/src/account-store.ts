import {
  appError,
  type AccountRepository,
  type AccountScopeRow,
  type AppError,
  type AuditRecord,
  type ClaimRepository,
  type EmailOutbox,
  type InvitationRepository,
  type OutgoingEmail,
  type OwnerScope,
} from '@klockr/application';
import {
  AccountId,
  isGrantActive,
  ok,
  type AccessGrant,
  type Account,
  type AccountSession,
  type PlatformAuditRecord,
  type EpochMs,
  type MagicLinkChallenge,
  type MemberInvitation,
  type Result,
  type RoleKey,
  ShowId,
  EventId,
} from '@klockr/domain';
import { and, asc, count, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Database } from './client';
import { auditRows, grantColumns, grantFromRow } from './repositories';
import {
  accessGrants,
  accountSessions,
  accounts,
  auditEvents,
  platformAuditEvents,
  emailOutbox,
  events,
  magicLinkChallenges,
  memberInvitations,
  shows,
} from './schema';

const toDate = (ms: EpochMs): Date => new Date(ms);
const toMs = (d: Date): EpochMs => d.getTime();
const toMsOrNull = (d: Date | null): EpochMs | null => (d === null ? null : d.getTime());

/** Retry schedule of a failed e-mail: 1, 5, 25, 125 minutes; then give up. */
/** Delivery attempts before a message is given up (and its body erased). */
export const MAX_EMAIL_ATTEMPTS = 5;
const MAX_ATTEMPTS = MAX_EMAIL_ATTEMPTS;
const retryDelayMs = (attempts: number): number => 60_000 * 5 ** Math.max(0, attempts - 1);

class Conflict extends Error {}

export function outboxRow(email: OutgoingEmail) {
  return {
    id: email.id,
    recipient: email.to,
    subject: email.subject,
    body: email.text,
    createdAt: toDate(email.createdAt),
    nextAttemptAt: toDate(email.createdAt),
  };
}

function invitationFromRow(row: typeof memberInvitations.$inferSelect): MemberInvitation {
  return {
    id: row.id,
    showId: row.showId === null ? null : ShowId(row.showId),
    eventId: row.eventId === null ? null : EventId(row.eventId),
    email: row.email,
    role: row.role as RoleKey,
    invitedBy: AccountId(row.invitedBy),
    createdAt: toMs(row.createdAt),
    expiresAt: toMs(row.expiresAt),
    acceptedAt: toMsOrNull(row.acceptedAt),
    revokedAt: toMsOrNull(row.revokedAt),
  };
}

export function accountFromRow(row: typeof accounts.$inferSelect): Account {
  return {
    id: AccountId(row.id),
    email: row.email,
    displayName: row.displayName,
    createdAt: toMs(row.createdAt),
    lastLoginAt: toMsOrNull(row.lastLoginAt),
    blockedAt: toMsOrNull(row.blockedAt),
    blockedReason: row.blockedReason,
    deletedAt: row.deletedAt?.getTime() ?? null,
  };
}

function sessionFromRow(row: typeof accountSessions.$inferSelect): AccountSession {
  return {
    id: row.id,
    accountId: AccountId(row.accountId),
    createdAt: toMs(row.createdAt),
    expiresAt: toMs(row.expiresAt),
    revokedAt: toMsOrNull(row.revokedAt),
    ...(row.impersonatedBy !== null ? { impersonatedBy: AccountId(row.impersonatedBy) } : {}),
  };
}

export function platformAuditRow(record: PlatformAuditRecord) {
  return {
    id: record.id,
    at: toDate(record.at),
    adminAccountId: record.adminAccountId,
    adminEmail: record.adminEmail,
    action: record.action,
    targetKind: record.target.kind,
    targetId: record.target.id,
    details: { ...record.details },
  };
}

function challengeFromRow(row: typeof magicLinkChallenges.$inferSelect): MagicLinkChallenge {
  return {
    id: row.id,
    email: row.email,
    returnTo: row.returnTo,
    createdAt: toMs(row.createdAt),
    expiresAt: toMs(row.expiresAt),
    consumedAt: toMsOrNull(row.consumedAt),
  };
}

/**
 * M6 (ADR-0012): Accounts, magic link challenges, sessions, claiming and the e-mail outbox.
 * Only hashes of secrets are stored; the outbox body is erased once delivered.
 */
export class PgAccountStore
  implements AccountRepository, ClaimRepository, EmailOutbox, InvitationRepository
{
  constructor(private readonly db: Database) {}

  async findAccountById(id: AccountId): Promise<Account | null> {
    const [row] = await this.db.select().from(accounts).where(eq(accounts.id, id)).limit(1);
    return row ? accountFromRow(row) : null;
  }

  async findAccountByEmail(email: string): Promise<Account | null> {
    const [row] = await this.db.select().from(accounts).where(eq(accounts.email, email)).limit(1);
    return row ? accountFromRow(row) : null;
  }

  async countMagicLinksSince(email: string, since: EpochMs): Promise<number> {
    const [row] = await this.db
      .select({ n: count() })
      .from(magicLinkChallenges)
      .where(
        and(
          eq(magicLinkChallenges.email, email),
          gte(magicLinkChallenges.createdAt, toDate(since)),
        ),
      );
    return row?.n ?? 0;
  }

  async createMagicLink(
    challenge: MagicLinkChallenge,
    tokenHash: string,
    email: OutgoingEmail,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(magicLinkChallenges).values({
        id: challenge.id,
        email: challenge.email,
        tokenHash,
        returnTo: challenge.returnTo,
        createdAt: toDate(challenge.createdAt),
        expiresAt: toDate(challenge.expiresAt),
      });
      await tx.insert(emailOutbox).values(outboxRow(email));
    });
  }

  async findMagicLinkByTokenHash(tokenHash: string): Promise<MagicLinkChallenge | null> {
    const [row] = await this.db
      .select()
      .from(magicLinkChallenges)
      .where(eq(magicLinkChallenges.tokenHash, tokenHash))
      .limit(1);
    return row ? challengeFromRow(row) : null;
  }

  async completeLogin(
    consumed: MagicLinkChallenge,
    candidate: Account,
    session: Omit<AccountSession, 'accountId'>,
    sessionTokenHash: string,
  ): Promise<Result<{ account: Account; session: AccountSession }, AppError>> {
    try {
      return ok(
        await this.db.transaction(async (tx) => {
          const used = await tx
            .update(magicLinkChallenges)
            .set({ consumedAt: toDate(consumed.consumedAt ?? candidate.createdAt) })
            .where(
              and(eq(magicLinkChallenges.id, consumed.id), isNull(magicLinkChallenges.consumedAt)),
            )
            .returning({ id: magicLinkChallenges.id });
          if (used.length === 0) throw new Conflict();
          const loginAt = toDate(candidate.lastLoginAt ?? candidate.createdAt);
          // One row per e-mail address, also under concurrent first logins.
          const [row] = await tx
            .insert(accounts)
            .values({
              id: candidate.id,
              email: consumed.email,
              displayName: candidate.displayName,
              createdAt: toDate(candidate.createdAt),
              lastLoginAt: loginAt,
            })
            .onConflictDoUpdate({ target: accounts.email, set: { lastLoginAt: loginAt } })
            .returning();
          if (!row) throw new Error('account upsert returned nothing');
          const account = accountFromRow(row);
          const full: AccountSession = { ...session, accountId: account.id };
          await tx.insert(accountSessions).values({
            id: full.id,
            accountId: full.accountId,
            tokenHash: sessionTokenHash,
            createdAt: toDate(full.createdAt),
            expiresAt: toDate(full.expiresAt),
          });
          return { account, session: full };
        }),
      );
    } catch (error) {
      if (error instanceof Conflict)
        return appError('revision_conflict', 'Login link already used');
      throw error;
    }
  }

  async findSessionByTokenHash(tokenHash: string): Promise<AccountSession | null> {
    const [row] = await this.db
      .select()
      .from(accountSessions)
      .where(eq(accountSessions.tokenHash, tokenHash))
      .limit(1);
    return row ? sessionFromRow(row) : null;
  }

  async createImpersonationSession(
    session: AccountSession,
    tokenHash: string,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(accountSessions).values({
        id: session.id,
        accountId: session.accountId,
        tokenHash,
        createdAt: toDate(session.createdAt),
        expiresAt: toDate(session.expiresAt),
        revokedAt: null,
        impersonatedBy: session.impersonatedBy ?? null,
      });
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
    });
  }

  async endImpersonationSession(
    id: string,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(accountSessions)
        .set({ revokedAt: toDate(at) })
        .where(and(eq(accountSessions.id, id), isNull(accountSessions.revokedAt)));
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
    });
  }

  async revokeSession(id: string, at: EpochMs): Promise<void> {
    await this.db
      .update(accountSessions)
      .set({ revokedAt: toDate(at) })
      .where(and(eq(accountSessions.id, id), isNull(accountSessions.revokedAt)));
  }

  async listAccountScopes(accountId: AccountId, now: EpochMs): Promise<readonly AccountScopeRow[]> {
    const grantRows = await this.db
      .select()
      .from(accessGrants)
      .where(and(eq(accessGrants.accountId, accountId), isNull(accessGrants.revokedAt)))
      .orderBy(asc(accessGrants.createdAt));
    const grants = grantRows.map(grantFromRow).filter((g) => isGrantActive(g, now));
    const showIds = grants.flatMap((g) => (g.showId ? [g.showId] : []));
    const showRows =
      showIds.length > 0
        ? await this.db
            .select({ id: shows.id, title: shows.title, eventId: shows.eventId })
            .from(shows)
            // V1.1 slice 11c: a soft-deleted scope is not listed (restorable by staff only).
            .where(and(inArray(shows.id, showIds), isNull(shows.deletedAt)))
        : [];
    const eventIds = [
      ...grants.flatMap((g) => (g.eventId ? [g.eventId] : [])),
      ...showRows.flatMap((s) => (s.eventId ? [s.eventId] : [])),
    ];
    const eventRows =
      eventIds.length > 0
        ? await this.db
            .select({ id: events.id, name: events.name })
            .from(events)
            .where(and(inArray(events.id, eventIds), isNull(events.deletedAt)))
        : [];
    const showById = new Map(showRows.map((s) => [s.id, s]));
    const eventById = new Map(eventRows.map((e) => [e.id, e]));
    const rows: AccountScopeRow[] = [];
    for (const grant of grants) {
      if (grant.showId) {
        const show = showById.get(grant.showId);
        if (!show) continue;
        const event = show.eventId ? eventById.get(show.eventId) : undefined;
        rows.push({
          grant,
          kind: 'show',
          id: show.id,
          title: show.title,
          event: event ? { id: event.id, name: event.name } : null,
        });
      } else if (grant.eventId) {
        const event = eventById.get(grant.eventId);
        if (event)
          rows.push({ grant, kind: 'event', id: event.id, title: event.name, event: null });
      }
    }
    return rows.reverse();
  }

  // --- Member invitations ---------------------------------------------------------------------

  async createInvitation(
    invitation: MemberInvitation,
    tokenHash: string,
    email: OutgoingEmail,
    audit: readonly AuditRecord[],
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(memberInvitations).values({
        id: invitation.id,
        showId: invitation.showId,
        eventId: invitation.eventId,
        email: invitation.email,
        role: invitation.role,
        tokenHash,
        invitedBy: invitation.invitedBy,
        createdAt: toDate(invitation.createdAt),
        expiresAt: toDate(invitation.expiresAt),
      });
      await tx.insert(emailOutbox).values(outboxRow(email));
      if (audit.length > 0) await tx.insert(auditEvents).values(auditRows(audit));
    });
  }

  async findInvitation(id: string): Promise<MemberInvitation | null> {
    const [row] = await this.db
      .select()
      .from(memberInvitations)
      .where(eq(memberInvitations.id, id))
      .limit(1);
    return row ? invitationFromRow(row) : null;
  }

  async findInvitationByTokenHash(tokenHash: string): Promise<MemberInvitation | null> {
    const [row] = await this.db
      .select()
      .from(memberInvitations)
      .where(eq(memberInvitations.tokenHash, tokenHash))
      .limit(1);
    return row ? invitationFromRow(row) : null;
  }

  async listInvitations(scope: OwnerScope): Promise<readonly MemberInvitation[]> {
    const rows = await this.db
      .select()
      .from(memberInvitations)
      .where(
        scope.showId !== null
          ? eq(memberInvitations.showId, scope.showId)
          : eq(memberInvitations.eventId, scope.eventId ?? ''),
      )
      .orderBy(asc(memberInvitations.createdAt));
    return rows.map(invitationFromRow);
  }

  async revokeInvitation(id: string, at: EpochMs, audit: readonly AuditRecord[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(memberInvitations)
        .set({ revokedAt: toDate(at) })
        .where(and(eq(memberInvitations.id, id), isNull(memberInvitations.revokedAt)));
      if (audit.length > 0) await tx.insert(auditEvents).values(auditRows(audit));
    });
  }

  async completeInvitation(
    accepted: MemberInvitation,
    candidate: Account,
    session: Omit<AccountSession, 'accountId'>,
    sessionTokenHash: string,
    build: (account: Account) => {
      readonly grant: AccessGrant;
      readonly audit: readonly AuditRecord[];
    },
  ): Promise<Result<{ account: Account; session: AccountSession; joined: boolean }, AppError>> {
    try {
      return ok(
        await this.db.transaction(async (tx) => {
          const used = await tx
            .update(memberInvitations)
            .set({ acceptedAt: toDate(accepted.acceptedAt ?? candidate.createdAt) })
            .where(
              and(
                eq(memberInvitations.id, accepted.id),
                isNull(memberInvitations.acceptedAt),
                isNull(memberInvitations.revokedAt),
              ),
            )
            .returning({ id: memberInvitations.id });
          if (used.length === 0) throw new Conflict();
          const loginAt = toDate(candidate.lastLoginAt ?? candidate.createdAt);
          const [row] = await tx
            .insert(accounts)
            .values({
              id: candidate.id,
              email: accepted.email,
              displayName: candidate.displayName,
              createdAt: toDate(candidate.createdAt),
              lastLoginAt: loginAt,
            })
            .onConflictDoUpdate({ target: accounts.email, set: { lastLoginAt: loginAt } })
            .returning();
          if (!row) throw new Error('account upsert returned nothing');
          const account = accountFromRow(row);
          const full: AccountSession = { ...session, accountId: account.id };
          await tx.insert(accountSessions).values({
            id: full.id,
            accountId: full.accountId,
            tokenHash: sessionTokenHash,
            createdAt: toDate(full.createdAt),
            expiresAt: toDate(full.expiresAt),
          });
          const existing = await tx
            .select({ id: accessGrants.id })
            .from(accessGrants)
            .where(
              and(
                eq(accessGrants.kind, 'member'),
                eq(accessGrants.accountId, account.id),
                isNull(accessGrants.revokedAt),
                accepted.showId !== null
                  ? eq(accessGrants.showId, accepted.showId)
                  : eq(accessGrants.eventId, accepted.eventId ?? ''),
              ),
            )
            .limit(1);
          if (existing.length > 0) return { account, session: full, joined: false };
          const built = build(account);
          await tx
            .insert(accessGrants)
            .values(grantColumns({ grant: built.grant, tokenHash: null }));
          if (built.audit.length > 0) await tx.insert(auditEvents).values(auditRows(built.audit));
          return { account, session: full, joined: true };
        }),
      );
    } catch (error) {
      if (error instanceof Conflict) {
        return appError('revision_conflict', 'Invitation already accepted or withdrawn');
      }
      throw error;
    }
  }

  // --- Claiming -------------------------------------------------------------------------------

  async claimShow(
    showId: ShowId,
    claimedAt: EpochMs,
    ownerGrant: AccessGrant,
    audit: readonly AuditRecord[],
  ): Promise<Result<void, AppError>> {
    try {
      await this.db.transaction(async (tx) => {
        const claimed = await tx
          .update(shows)
          .set({ ownership: 'account', claimedAt: toDate(claimedAt), expiresAt: null })
          .where(and(eq(shows.id, showId), eq(shows.ownership, 'anonymous')))
          .returning({ id: shows.id });
        if (claimed.length === 0) throw new Conflict();
        await tx.insert(accessGrants).values(grantColumns({ grant: ownerGrant, tokenHash: null }));
        if (audit.length > 0) await tx.insert(auditEvents).values(auditRows(audit));
      });
      return ok(undefined);
    } catch (error) {
      if (error instanceof Conflict)
        return appError('invalid_transition', 'This Show was already claimed');
      throw error;
    }
  }

  async claimEvent(
    eventId: EventId,
    claimedAt: EpochMs,
    grants: readonly AccessGrant[],
    showIds: readonly ShowId[],
    audit: readonly AuditRecord[],
  ): Promise<Result<void, AppError>> {
    try {
      await this.db.transaction(async (tx) => {
        const claimed = await tx
          .update(events)
          .set({ ownership: 'account', claimedAt: toDate(claimedAt) })
          .where(and(eq(events.id, eventId), eq(events.ownership, 'anonymous')))
          .returning({ id: events.id });
        if (claimed.length === 0) throw new Conflict();
        if (showIds.length > 0) {
          await tx
            .update(shows)
            .set({ ownership: 'account', claimedAt: toDate(claimedAt), expiresAt: null })
            .where(and(inArray(shows.id, [...showIds]), eq(shows.ownership, 'anonymous')));
        }
        if (grants.length > 0) {
          await tx
            .insert(accessGrants)
            .values(grants.map((grant) => grantColumns({ grant, tokenHash: null })));
        }
        if (audit.length > 0) await tx.insert(auditEvents).values(auditRows(audit));
      });
      return ok(undefined);
    } catch (error) {
      if (error instanceof Conflict)
        return appError('invalid_transition', 'This Event was already claimed');
      throw error;
    }
  }

  // --- E-mail outbox (worker) -------------------------------------------------------------------

  async takePending(limit: number, now: EpochMs): Promise<readonly OutgoingEmail[]> {
    // Lease the rows: push their next attempt out so a parallel worker skips them, and count
    // the attempt now (a crash mid-send then still counts towards the retry limit).
    const rows = await this.db.transaction(async (tx) => {
      const due = await tx
        .select({ id: emailOutbox.id })
        .from(emailOutbox)
        .where(
          and(
            isNull(emailOutbox.sentAt),
            lte(emailOutbox.nextAttemptAt, toDate(now)),
            sql`${emailOutbox.attempts} < ${MAX_ATTEMPTS}`,
          ),
        )
        .orderBy(asc(emailOutbox.createdAt))
        .limit(limit)
        .for('update', { skipLocked: true });
      if (due.length === 0) return [];
      return tx
        .update(emailOutbox)
        .set({
          attempts: sql`${emailOutbox.attempts} + 1`,
          nextAttemptAt: sql`${toDate(now)}::timestamptz + (interval '1 minute' * power(5, ${emailOutbox.attempts}))`,
        })
        .where(
          inArray(
            emailOutbox.id,
            due.map((d) => d.id),
          ),
        )
        .returning();
    });
    return rows.flatMap((r) =>
      r.body === null
        ? []
        : [
            {
              id: r.id,
              to: r.recipient,
              subject: r.subject,
              text: r.body,
              createdAt: toMs(r.createdAt),
            },
          ],
    );
  }

  async markSent(id: string, at: EpochMs): Promise<void> {
    await this.db
      .update(emailOutbox)
      .set({ sentAt: toDate(at), body: null, lastError: null })
      .where(eq(emailOutbox.id, id));
  }

  async markFailed(id: string, at: EpochMs, reason: string): Promise<void> {
    const [row] = await this.db
      .select({ attempts: emailOutbox.attempts })
      .from(emailOutbox)
      .where(eq(emailOutbox.id, id));
    const attempts = row?.attempts ?? MAX_ATTEMPTS;
    await this.db
      .update(emailOutbox)
      .set({
        lastError: reason.slice(0, 500),
        nextAttemptAt: toDate(at + retryDelayMs(attempts)),
        // A message that will never be sent must not keep a login secret around.
        ...(attempts >= MAX_ATTEMPTS ? { body: null } : {}),
      })
      .where(eq(emailOutbox.id, id));
  }
}
