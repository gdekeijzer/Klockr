import {
  err,
  isAccountBlocked,
  isEmailChangePending,
  isGrantActive,
  isSessionActive,
  ok,
  type EmailChangeRequest,
  type AccessGrant,
  type Account,
  type AccountId,
  type AccountSession,
  type MagicLinkChallenge,
  type MemberInvitation,
  type RoleKey,
  type Board,
  type BoardId,
  type Device,
  type DeviceId,
  type EpochMs,
  type EventAggregate,
  type EventId,
  type GrantId,
  type PairingSession,
  type PlatformAuditRecord,
  type PlatformSession,
  queueView,
  type QueueAggregate,
  type QueueId,
  type QueueState,
  type ShowAggregate,
  type QueueItemId,
  type QuickTimerShow,
  type Result,
  type Show,
  type ShowId,
  type TimerState,
} from '@klockr/domain';
import { appError, type AppError } from '../errors';
import type {
  AccessListQuery,
  AccessRow,
  AccountDeletion,
  AccountDeletionEffect,
  DeletedScopesEffect,
  RevokedAccess,
  ScopeAdminRepository,
  ScopeDetailRow,
  ScopeDeviceRow,
  ScopeListQuery,
  ScopeOwnerRow,
  ScopeRefRow,
  ScopeRow,
  AccountAdminRepository,
  AccountListQuery,
  AccountRepository,
  AccountScopeRow,
  AccountSessionRow,
  ClaimRepository,
  EmailOutbox,
  InvitationRepository,
  OutgoingEmail,
  AuditRecord,
  AuditRepository,
  DeviceRepository,
  EventRepository,
  GrantRepository,
  OwnerScope,
  IdGenerator,
  NewGrantRecord,
  PlatformOverview,
  PlatformSupportRepository,
  ShowRepository,
  SupportAccountRow,
  SupportGrantRow,
  SupportShowRow,
  ShowStateRepository,
  TimerRepository,
  TokenKind,
  TokenService,
  WorkerHeartbeat,
  PlatformStaffRepository,
  StaffRecord,
} from '../ports';
import { changedTimers } from '../queue';

/**
 * In-memory implementation of every persistence port, sharing one store so Shows, Queues,
 * timers and grants stay consistent. For tests and for running the server without PostgreSQL.
 * Like the PostgreSQL adapter it keeps only pending suggestions and uncleared messages.
 */
export class InMemoryStore
  implements
    ShowRepository,
    ShowStateRepository,
    TimerRepository,
    GrantRepository,
    AuditRepository,
    EventRepository,
    DeviceRepository,
    AccountRepository,
    ClaimRepository,
    EmailOutbox,
    InvitationRepository,
    PlatformSupportRepository,
    PlatformStaffRepository,
    AccountAdminRepository,
    ScopeAdminRepository
{
  readonly shows = new Map<string, Show>();
  readonly events = new Map<string, EventAggregate>();
  readonly devices = new Map<string, { device: Device; credentialHash: string | null }>();
  readonly pairings = new Map<string, PairingSession>();
  readonly aggregates = new Map<string, ShowAggregate>();
  readonly grants = new Map<string, { grant: AccessGrant; tokenHash: string | null }>();
  readonly accounts = new Map<string, Account>();
  readonly sessions = new Map<string, { session: AccountSession; tokenHash: string }>();
  readonly platformAudit: PlatformAuditRecord[] = [];
  /** V1.1 platform staff and platform sessions. */
  readonly staff = new Map<string, StaffRecord>();
  readonly platformSessions = new Map<string, { session: PlatformSession; tokenHash: string }>();
  readonly magicLinks = new Map<string, { challenge: MagicLinkChallenge; tokenHash: string }>();
  readonly outbox: { email: OutgoingEmail; sentAt: EpochMs | null; attempts: number }[] = [];
  readonly audit: AuditRecord[] = [];
  readonly invitations = new Map<string, { invitation: MemberInvitation; tokenHash: string }>();

  /** All Queues of all Shows (compatibility view for tests). */
  get queues(): Map<string, QueueState> {
    return new Map(
      [...this.aggregates.values()].flatMap((a) => a.queues.map((q) => [q.queue.id, q] as const)),
    );
  }

  /** All Boards of all Shows (compatibility view for tests). */
  get boards(): Map<string, Board> {
    return new Map(
      [...this.aggregates.values()].flatMap((a) => a.boards.map((b) => [b.id, b] as const)),
    );
  }

  listAudit(showId: ShowId, limit: number): Promise<readonly AuditRecord[]> {
    return Promise.resolve(
      this.audit
        .filter((a) => a.showId === showId)
        .slice()
        .reverse()
        .slice(0, limit),
    );
  }

  createQuickTimerShow(bundle: QuickTimerShow, grants: readonly NewGrantRecord[]): Promise<void> {
    const { show, queue, item, board } = bundle;
    this.shows.set(show.id, show);
    this.aggregates.set(show.id, {
      showId: show.id,
      title: show.title,
      revision: 0,
      primaryQueueId: show.primaryQueueId,
      showWarning: show.warning,
      showSchedule: show.schedule,
      queues: [{ queue, groups: [], items: [item] }],
      locks: [],
      unlockRequests: [],
      relations: [],
      suggestions: [],
      boards: [board],
      messages: [],
    });
    for (const record of grants) this.grants.set(record.grant.id, record);
    return Promise.resolve();
  }

  createShow(
    show: Show,
    aggregate: ShowAggregate,
    grants: readonly NewGrantRecord[],
    audit: readonly AuditRecord[] = [],
  ): Promise<void> {
    this.shows.set(show.id, show);
    this.aggregates.set(show.id, aggregate);
    for (const record of grants) this.grants.set(record.grant.id, record);
    this.audit.push(...audit);
    return Promise.resolve();
  }

  getShow(showId: ShowId): Promise<Show | null> {
    // V1.1 slice 11c: a soft-deleted Show (or one in a deleted Event) is unreachable.
    if (this.#isDeleted('show', showId)) return Promise.resolve(null);
    return Promise.resolve(this.shows.get(showId) ?? null);
  }

  touch(showId: ShowId, at: EpochMs): Promise<void> {
    const show = this.shows.get(showId);
    if (show) this.shows.set(showId, { ...show, lastActiveAt: at });
    return Promise.resolve();
  }

  // --- Show aggregate -------------------------------------------------------------------------

  loadShowAggregate(showId: ShowId): Promise<ShowAggregate | null> {
    return Promise.resolve(this.aggregates.get(showId) ?? null);
  }

  /** Convenience for tests: the single-Queue view of any Queue. */
  loadQueue(queueId: QueueId | string): Promise<QueueAggregate | null> {
    for (const show of this.aggregates.values()) {
      const view = queueView(show, queueId);
      if (view) return Promise.resolve(view);
    }
    return Promise.resolve(null);
  }

  saveShowAggregate(
    prev: ShowAggregate,
    next: ShowAggregate,
    audit: readonly AuditRecord[] = [],
  ): Promise<Result<void, AppError>> {
    const stored = this.aggregates.get(prev.showId);
    if (stored?.revision !== prev.revision) {
      return Promise.resolve(appError('revision_conflict', 'Show was modified concurrently'));
    }
    const storedTimers = new Map(
      stored.queues.flatMap((q) => q.items.map((i) => [i.id, i.timer] as const)),
    );
    const changes = changedTimers(prev, next);
    for (const change of changes) {
      const current = storedTimers.get(change.id) ?? null;
      if ((current?.revision ?? null) !== (change.before?.revision ?? null)) {
        return Promise.resolve(appError('revision_conflict', 'Timer was modified concurrently'));
      }
    }
    this.aggregates.set(next.showId, {
      ...next,
      suggestions: next.suggestions.filter((x) => x.status === 'pending'),
      messages: next.messages.filter((m) => m.clearedAt === null),
    });
    this.audit.push(...audit);
    const show = this.shows.get(next.showId);
    if (show) {
      this.shows.set(show.id, {
        ...show,
        warning: next.showWarning,
        schedule: next.showSchedule,
        primaryQueueId: next.primaryQueueId,
      });
    }
    return Promise.resolve(ok(undefined));
  }

  // --- Locator / timers (M0 timer kernel port) ------------------------------------------------

  #find(queueItemId: string) {
    for (const show of this.aggregates.values()) {
      for (const q of show.queues) {
        const item = q.items.find((i) => i.id === queueItemId);
        if (item) return { show, item };
      }
    }
    return null;
  }

  showIdOfItem(queueItemId: QueueItemId): Promise<ShowId | null> {
    return Promise.resolve(this.#find(queueItemId)?.show.showId ?? null);
  }

  showIdOfBoard(boardId: BoardId): Promise<ShowId | null> {
    for (const show of this.aggregates.values()) {
      if (show.boards.some((b) => b.id === boardId)) return Promise.resolve(show.showId);
    }
    return Promise.resolve(null);
  }

  eventIdOfShow(showId: ShowId): Promise<EventId | null> {
    return Promise.resolve(this.shows.get(showId)?.eventId ?? null);
  }

  async scopeOfBoard(boardId: BoardId): Promise<OwnerScope | null> {
    const showId = await this.showIdOfBoard(boardId);
    if (showId) return { showId, eventId: await this.eventIdOfShow(showId) };
    for (const e of this.events.values()) {
      if (e.boards.some((b) => b.id === boardId)) return { showId: null, eventId: e.event.id };
    }
    return null;
  }

  async scopeOfDevice(deviceId: DeviceId): Promise<OwnerScope | null> {
    const device = this.devices.get(deviceId)?.device;
    if (!device) return null;
    if (device.scope.showId) {
      return {
        showId: device.scope.showId,
        eventId: await this.eventIdOfShow(device.scope.showId),
      };
    }
    return { showId: null, eventId: device.scope.eventId };
  }

  get(queueItemId: QueueItemId): Promise<TimerState | null> {
    return Promise.resolve(this.#find(queueItemId)?.item.timer ?? null);
  }

  save(
    queueItemId: QueueItemId,
    next: TimerState,
    previousRevision: number,
  ): Promise<Result<void, AppError>> {
    const found = this.#find(queueItemId);
    if (found?.item.timer?.revision !== previousRevision) {
      return Promise.resolve(appError('revision_conflict', 'Timer was modified concurrently'));
    }
    const { show } = found;
    this.aggregates.set(show.showId, {
      ...show,
      revision: show.revision + 1,
      queues: show.queues.map((q) => ({
        ...q,
        items: q.items.map((i) => (i.id === queueItemId ? { ...i, timer: next } : i)),
      })),
    });
    return Promise.resolve(ok(undefined));
  }

  // --- Grants ---------------------------------------------------------------------------------

  create(record: NewGrantRecord): Promise<void> {
    this.grants.set(record.grant.id, record);
    return Promise.resolve();
  }

  findById(id: GrantId): Promise<AccessGrant | null> {
    return Promise.resolve(this.grants.get(id)?.grant ?? null);
  }

  findByTokenHash(tokenHash: string): Promise<AccessGrant | null> {
    const found = [...this.grants.values()].find(
      (g) => g.tokenHash !== null && g.tokenHash === tokenHash,
    );
    return Promise.resolve(found?.grant ?? null);
  }

  revoke(id: GrantId, at: EpochMs): void {
    const record = this.grants.get(id);
    if (record) this.grants.set(id, { ...record, grant: { ...record.grant, revokedAt: at } });
  }

  listBoardShares(scope: OwnerScope): Promise<readonly AccessGrant[]> {
    return Promise.resolve(
      [...this.grants.values()]
        .map((r) => r.grant)
        .filter(
          (g) =>
            g.kind === 'board_share' &&
            (scope.showId !== null ? g.showId === scope.showId : g.eventId === scope.eventId),
        )
        .sort((a, b) => a.createdAt - b.createdAt),
    );
  }

  revokeGrant(id: GrantId, at: EpochMs, audit: readonly AuditRecord[] = []): Promise<void> {
    this.revoke(id, at);
    this.audit.push(...audit);
    return Promise.resolve();
  }

  createWithAudit(record: NewGrantRecord, audit: readonly AuditRecord[]): Promise<void> {
    this.grants.set(record.grant.id, record);
    this.audit.push(...audit);
    return Promise.resolve();
  }

  listGrantsForAccount(accountId: AccountId): Promise<readonly AccessGrant[]> {
    return Promise.resolve(
      [...this.grants.values()].map((r) => r.grant).filter((g) => g.accountId === accountId),
    );
  }

  listMemberGrants(scope: OwnerScope): Promise<readonly AccessGrant[]> {
    return Promise.resolve(
      [...this.grants.values()]
        .map((r) => r.grant)
        .filter(
          (g) =>
            g.kind === 'member' &&
            (scope.showId !== null ? g.showId === scope.showId : g.eventId === scope.eventId),
        )
        .sort((a, b) => a.createdAt - b.createdAt),
    );
  }

  listApiCredentials(scope: OwnerScope): Promise<readonly AccessGrant[]> {
    return Promise.resolve(
      [...this.grants.values()]
        .map((r) => r.grant)
        .filter(
          (g) =>
            g.kind === 'api_credential' &&
            (scope.showId !== null ? g.showId === scope.showId : g.eventId === scope.eventId),
        ),
    );
  }

  listRoleLinks(scope: OwnerScope): Promise<readonly AccessGrant[]> {
    return Promise.resolve(
      [...this.grants.values()]
        .map((r) => r.grant)
        .filter(
          (g) =>
            g.kind === 'role_link' &&
            (scope.showId !== null ? g.showId === scope.showId : g.eventId === scope.eventId),
        )
        .sort((a, b) => a.createdAt - b.createdAt),
    );
  }

  updateMemberRole(id: GrantId, role: RoleKey, audit: readonly AuditRecord[]): Promise<void> {
    const found = this.grants.get(id);
    if (found) this.grants.set(id, { ...found, grant: { ...found.grant, role } });
    this.audit.push(...audit);
    return Promise.resolve();
  }

  // --- Invitations (M6) -------------------------------------------------------------------------

  createInvitation(
    invitation: MemberInvitation,
    tokenHash: string,
    email: OutgoingEmail,
    audit: readonly AuditRecord[],
  ): Promise<void> {
    this.invitations.set(invitation.id, { invitation, tokenHash });
    this.outbox.push({ email, sentAt: null, attempts: 0 });
    this.audit.push(...audit);
    return Promise.resolve();
  }

  findInvitation(id: string): Promise<MemberInvitation | null> {
    return Promise.resolve(this.invitations.get(id)?.invitation ?? null);
  }

  findInvitationByTokenHash(tokenHash: string): Promise<MemberInvitation | null> {
    const found = [...this.invitations.values()].find((i) => i.tokenHash === tokenHash);
    return Promise.resolve(found?.invitation ?? null);
  }

  listInvitations(scope: OwnerScope): Promise<readonly MemberInvitation[]> {
    return Promise.resolve(
      [...this.invitations.values()]
        .map((i) => i.invitation)
        .filter((i) =>
          scope.showId !== null ? i.showId === scope.showId : i.eventId === scope.eventId,
        )
        .sort((a, b) => a.createdAt - b.createdAt),
    );
  }

  revokeInvitation(id: string, at: EpochMs, audit: readonly AuditRecord[]): Promise<void> {
    const found = this.invitations.get(id);
    if (found) {
      this.invitations.set(id, { ...found, invitation: { ...found.invitation, revokedAt: at } });
    }
    this.audit.push(...audit);
    return Promise.resolve();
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
    const stored = this.invitations.get(accepted.id);
    if (!stored || stored.invitation.acceptedAt !== null || stored.invitation.revokedAt !== null) {
      return appError('revision_conflict', 'Invitation already used');
    }
    this.invitations.set(accepted.id, { ...stored, invitation: accepted });
    const existing = await this.findAccountByEmail(accepted.email);
    const account: Account = existing
      ? { ...existing, lastLoginAt: candidate.lastLoginAt }
      : candidate;
    this.accounts.set(account.id, account);
    const full: AccountSession = { ...session, accountId: account.id };
    this.sessions.set(full.id, { session: full, tokenHash: sessionTokenHash });
    const already = [...this.grants.values()].some(
      ({ grant: g }) =>
        g.kind === 'member' &&
        g.accountId === account.id &&
        g.revokedAt === null &&
        g.showId === accepted.showId &&
        g.eventId === accepted.eventId,
    );
    if (!already) {
      const built = build(account);
      this.grants.set(built.grant.id, { grant: built.grant, tokenHash: null });
      this.audit.push(...built.audit);
    }
    return ok({ account, session: full, joined: !already });
  }

  // --- Accounts (M6) ----------------------------------------------------------------------------

  findAccountById(id: AccountId): Promise<Account | null> {
    return Promise.resolve(this.accounts.get(id) ?? null);
  }

  findAccountByEmail(email: string): Promise<Account | null> {
    return Promise.resolve([...this.accounts.values()].find((a) => a.email === email) ?? null);
  }

  countMagicLinksSince(email: string, since: EpochMs): Promise<number> {
    return Promise.resolve(
      [...this.magicLinks.values()].filter(
        (m) => m.challenge.email === email && m.challenge.createdAt >= since,
      ).length,
    );
  }

  createMagicLink(
    challenge: MagicLinkChallenge,
    tokenHash: string,
    email: OutgoingEmail,
  ): Promise<void> {
    this.magicLinks.set(challenge.id, { challenge, tokenHash });
    this.outbox.push({ email, sentAt: null, attempts: 0 });
    return Promise.resolve();
  }

  findMagicLinkByTokenHash(tokenHash: string): Promise<MagicLinkChallenge | null> {
    const found = [...this.magicLinks.values()].find((m) => m.tokenHash === tokenHash);
    return Promise.resolve(found?.challenge ?? null);
  }

  async completeLogin(
    consumed: MagicLinkChallenge,
    candidate: Account,
    session: Omit<AccountSession, 'accountId'>,
    sessionTokenHash: string,
  ): Promise<Result<{ account: Account; session: AccountSession }, AppError>> {
    const stored = this.magicLinks.get(consumed.id);
    if (!stored || stored.challenge.consumedAt !== null) {
      return appError('revision_conflict', 'Login link already used');
    }
    this.magicLinks.set(consumed.id, { ...stored, challenge: consumed });
    const existing = await this.findAccountByEmail(consumed.email);
    const account: Account = existing
      ? { ...existing, lastLoginAt: candidate.lastLoginAt }
      : candidate;
    this.accounts.set(account.id, account);
    const full: AccountSession = { ...session, accountId: account.id };
    this.sessions.set(full.id, { session: full, tokenHash: sessionTokenHash });
    return ok({ account, session: full });
  }

  findSessionByTokenHash(tokenHash: string): Promise<AccountSession | null> {
    const found = [...this.sessions.values()].find((s) => s.tokenHash === tokenHash);
    return Promise.resolve(found?.session ?? null);
  }

  createImpersonationSession(
    session: AccountSession,
    tokenHash: string,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    this.sessions.set(session.id, { session, tokenHash });
    this.platformAudit.push(audit);
    return Promise.resolve();
  }

  async endImpersonationSession(
    id: string,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    await this.revokeSession(id, at);
    this.platformAudit.push(audit);
  }

  // --- V1.1 platform staff ---

  findStaff(accountId: AccountId): Promise<StaffRecord | null> {
    return Promise.resolve(this.staff.get(accountId) ?? null);
  }

  listStaff(): Promise<readonly StaffRecord[]> {
    return Promise.resolve([...this.staff.values()].sort((a, b) => a.createdAt - b.createdAt));
  }

  countActiveOwners(): Promise<number> {
    return Promise.resolve(
      [...this.staff.values()].filter(
        (s) => s.role === 'owner' && s.status === 'active' && s.totpEnrolledAt !== null,
      ).length,
    );
  }

  saveStaff(record: StaffRecord, audit: PlatformAuditRecord | null): Promise<void> {
    this.staff.set(record.accountId, record);
    if (audit) this.platformAudit.push(audit);
    return Promise.resolve();
  }

  async removeStaff(accountId: AccountId, at: EpochMs, audit: PlatformAuditRecord): Promise<void> {
    this.staff.delete(accountId);
    await this.revokeStaffAccess(accountId, at);
    this.platformAudit.push(audit);
  }

  ensureAccount(candidate: Account): Promise<Account> {
    const existing = [...this.accounts.values()].find((a) => a.email === candidate.email);
    if (existing) return Promise.resolve(existing);
    this.accounts.set(candidate.id, candidate);
    return Promise.resolve(candidate);
  }

  enqueueEmail(email: OutgoingEmail): Promise<void> {
    this.outbox.push({ email, sentAt: null, attempts: 0 });
    return Promise.resolve();
  }

  createPlatformSession(session: PlatformSession, tokenHash: string): Promise<void> {
    this.platformSessions.set(session.id, { session, tokenHash });
    return Promise.resolve();
  }

  findPlatformSessionByTokenHash(tokenHash: string): Promise<PlatformSession | null> {
    const found = [...this.platformSessions.values()].find((s) => s.tokenHash === tokenHash);
    return Promise.resolve(found?.session ?? null);
  }

  touchPlatformSession(
    id: string,
    patch: { readonly lastUsedAt?: EpochMs; readonly stepUpAt?: EpochMs },
  ): Promise<void> {
    const found = this.platformSessions.get(id);
    if (found) this.platformSessions.set(id, { ...found, session: { ...found.session, ...patch } });
    return Promise.resolve();
  }

  revokePlatformSession(id: string, at: EpochMs): Promise<void> {
    const found = this.platformSessions.get(id);
    if (found && found.session.revokedAt === null) {
      this.platformSessions.set(id, { ...found, session: { ...found.session, revokedAt: at } });
    }
    return Promise.resolve();
  }

  async revokeStaffAccess(accountId: AccountId, at: EpochMs): Promise<void> {
    for (const { session } of this.platformSessions.values()) {
      if (session.accountId === accountId) await this.revokePlatformSession(session.id, at);
    }
    for (const { session } of this.sessions.values()) {
      if (session.impersonatedBy === accountId && session.revokedAt === null) {
        await this.revokeSession(session.id, at);
      }
    }
  }

  // --- Platform support read models ---

  platformOverview(now: EpochMs): Promise<PlatformOverview> {
    const count = <T>(items: Iterable<T>, f: (t: T) => boolean) => [...items].filter(f).length;
    const activeGrants: Record<string, number> = {};
    for (const { grant } of this.grants.values()) {
      if (isGrantActive(grant, now)) activeGrants[grant.kind] = (activeGrants[grant.kind] ?? 0) + 1;
    }
    const events = [...this.events.values()].map((e) => e.event);
    return Promise.resolve({
      accounts: this.accounts.size,
      shows: {
        anonymous: count(this.shows.values(), (s) => s.ownership === 'anonymous'),
        account: count(this.shows.values(), (s) => s.ownership === 'account'),
      },
      events: {
        anonymous: count(events, (e) => e.ownership === 'anonymous'),
        account: count(events, (e) => e.ownership === 'account'),
      },
      devices: count(this.devices.values(), (d) => d.device.revokedAt === null),
      activeGrants,
    });
  }

  // --- V1.1 slice 11b: account administration ---

  readonly emailChanges = new Map<string, { request: EmailChangeRequest; tokenHash: string }>();

  listAccounts(
    query: AccountListQuery,
  ): Promise<{ readonly rows: readonly SupportAccountRow[]; readonly total: number }> {
    const matching = [...this.accounts.values()]
      .filter((a) => query.query === '' || a.id === query.query || a.email.includes(query.query))
      .filter((a) =>
        query.status === 'blocked'
          ? isAccountBlocked(a)
          : query.status === 'deleted'
            ? a.deletedAt != null
            : query.status === 'staff'
              ? this.staff.has(a.id)
              : true,
      )
      .sort((a, b) => b.createdAt - a.createdAt);
    return Promise.resolve({
      total: matching.length,
      rows: matching.slice(query.offset, query.offset + query.limit).map((a) => ({
        id: a.id,
        email: a.email,
        createdAt: a.createdAt,
        lastLoginAt: a.lastLoginAt,
        blockedAt: a.blockedAt ?? null,
        deletedAt: a.deletedAt ?? null,
        scopes: [...this.grants.values()].filter(
          (g) => g.grant.accountId === a.id && g.grant.revokedAt === null,
        ).length,
      })),
    });
  }

  listActiveSessions(accountId: AccountId, now: EpochMs): Promise<readonly AccountSessionRow[]> {
    return Promise.resolve(
      [...this.sessions.values()]
        .map((s) => s.session)
        .filter((s) => s.accountId === accountId && isSessionActive(s, now))
        .map((s) => ({
          id: s.id,
          createdAt: s.createdAt,
          expiresAt: s.expiresAt,
          impersonatedByEmail: s.impersonatedBy
            ? (this.accounts.get(s.impersonatedBy)?.email ?? null)
            : null,
        })),
    );
  }

  async endAllSessions(
    accountId: AccountId,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<number> {
    const n = await this.#endAllSessions(accountId, at);
    this.platformAudit.push(audit);
    return n;
  }

  async #endAllSessions(accountId: AccountId, at: EpochMs): Promise<number> {
    let n = 0;
    for (const { session } of this.sessions.values()) {
      if (session.accountId === accountId && isSessionActive(session, at)) {
        await this.revokeSession(session.id, at);
        n++;
      }
    }
    await this.revokeStaffAccess(accountId, at);
    return n;
  }

  async setBlocked(
    accountId: AccountId,
    block: { readonly at: EpochMs; readonly reason: string } | null,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    const account = this.accounts.get(accountId);
    if (!account) return;
    this.accounts.set(accountId, {
      ...account,
      blockedAt: block?.at ?? null,
      blockedReason: block?.reason ?? null,
    });
    if (block) {
      await this.#endAllSessions(accountId, block.at);
      this.#cancelEmailChanges(accountId, block.at);
    }
    this.platformAudit.push(audit);
  }

  #cancelEmailChanges(accountId: AccountId, at: EpochMs): void {
    for (const [id, entry] of this.emailChanges) {
      const r = entry.request;
      if (r.accountId === accountId && r.confirmedAt === null && r.cancelledAt === null) {
        this.emailChanges.set(id, { ...entry, request: { ...r, cancelledAt: at } });
      }
    }
  }

  listPlatformAuditFor(
    target: { readonly kind: string; readonly id: string },
    limit: number,
  ): Promise<readonly PlatformAuditRecord[]> {
    return Promise.resolve(
      [...this.platformAudit]
        .filter((e) => e.target.kind === target.kind && e.target.id === target.id)
        .reverse()
        .slice(0, limit),
    );
  }

  createEmailChange(
    request: EmailChangeRequest,
    tokenHash: string,
    email: OutgoingEmail,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    this.#cancelEmailChanges(request.accountId, request.createdAt);
    this.emailChanges.set(request.id, { request, tokenHash });
    this.outbox.push({ email, sentAt: null, attempts: 0 });
    this.platformAudit.push(audit);
    return Promise.resolve();
  }

  findEmailChangeByTokenHash(tokenHash: string): Promise<EmailChangeRequest | null> {
    return Promise.resolve(
      [...this.emailChanges.values()].find((e) => e.tokenHash === tokenHash)?.request ?? null,
    );
  }

  findPendingEmailChange(accountId: AccountId, now: EpochMs): Promise<EmailChangeRequest | null> {
    return Promise.resolve(
      [...this.emailChanges.values()]
        .map((e) => e.request)
        .find((r) => r.accountId === accountId && isEmailChangePending(r, now)) ?? null,
    );
  }

  completeEmailChange(
    confirmed: EmailChangeRequest,
    notice: OutgoingEmail,
    audit: PlatformAuditRecord,
  ): Promise<Result<Account, AppError>> {
    const entry = this.emailChanges.get(confirmed.id);
    if (!entry || entry.request.confirmedAt !== null || entry.request.cancelledAt !== null) {
      return Promise.resolve(
        err({ code: 'revision_conflict', message: 'This confirmation link was already used' }),
      );
    }
    const taken = [...this.accounts.values()].some((a) => a.email === confirmed.newEmail);
    const account = this.accounts.get(confirmed.accountId);
    if (taken || !account) {
      return Promise.resolve(
        err({ code: 'validation_failed', message: 'Another account already uses this address' }),
      );
    }
    const updated = { ...account, email: confirmed.newEmail };
    this.accounts.set(account.id, updated);
    this.emailChanges.set(confirmed.id, { ...entry, request: confirmed });
    this.outbox.push({ email: notice, sentAt: null, attempts: 0 });
    this.platformAudit.push(audit);
    return Promise.resolve(ok(updated));
  }

  allOwnersBlocked(scope: OwnerScope): Promise<boolean> {
    const owners = [...this.grants.values()]
      .map((g) => g.grant)
      .filter(
        (g) =>
          g.kind === 'member' &&
          g.role === 'owner' &&
          g.revokedAt === null &&
          ((scope.showId !== null && g.showId === scope.showId) ||
            (scope.eventId !== null && g.eventId === scope.eventId)),
      );
    return Promise.resolve(
      owners.length > 0 &&
        owners.every((g) => {
          const account = g.accountId ? this.accounts.get(g.accountId) : undefined;
          return account !== undefined && isAccountBlocked(account);
        }),
    );
  }

  #supportShow(s: Show): SupportShowRow {
    return {
      id: s.id,
      title: s.title,
      ownership: s.ownership,
      eventId: s.eventId,
      createdAt: s.createdAt,
      lastActiveAt: s.lastActiveAt,
      expiresAt: s.expiresAt,
      deletedAt: null,
    };
  }

  workerHeartbeat: WorkerHeartbeat | null = null;

  latestWorkerHeartbeat(): Promise<WorkerHeartbeat | null> {
    return Promise.resolve(this.workerHeartbeat);
  }

  searchShows(query: string, limit: number): Promise<readonly SupportShowRow[]> {
    const q = query.toLowerCase();
    return Promise.resolve(
      [...this.shows.values()]
        .filter((s) => s.id === query || s.title.toLowerCase().includes(q))
        .slice(0, limit)
        .map((s) => this.#supportShow(s)),
    );
  }

  findSupportShow(showId: string): Promise<SupportShowRow | null> {
    const show = this.shows.get(showId);
    return Promise.resolve(show ? this.#supportShow(show) : null);
  }

  listSupportGrants(show: SupportShowRow): Promise<readonly SupportGrantRow[]> {
    return Promise.resolve(
      [...this.grants.values()]
        .map((r) => r.grant)
        .filter(
          (g) => g.showId === show.id || (show.eventId !== null && g.eventId === show.eventId),
        )
        .map((grant) => ({
          grant,
          accountEmail:
            grant.accountId !== null ? (this.accounts.get(grant.accountId)?.email ?? null) : null,
        })),
    );
  }

  async revokeGrantAsSupport(
    id: GrantId,
    at: EpochMs,
    audit: readonly AuditRecord[],
    platform: PlatformAuditRecord,
  ): Promise<void> {
    await this.revokeGrant(id, at, audit);
    this.platformAudit.push(platform);
  }

  appendPlatformAudit(record: PlatformAuditRecord): Promise<void> {
    this.platformAudit.push(record);
    return Promise.resolve();
  }

  listPlatformAudit(limit: number): Promise<readonly PlatformAuditRecord[]> {
    return Promise.resolve([...this.platformAudit].reverse().slice(0, limit));
  }

  revokeSession(id: string, at: EpochMs): Promise<void> {
    const found = this.sessions.get(id);
    if (found) this.sessions.set(id, { ...found, session: { ...found.session, revokedAt: at } });
    return Promise.resolve();
  }

  listAccountScopes(accountId: AccountId, now: EpochMs): Promise<readonly AccountScopeRow[]> {
    const rows: AccountScopeRow[] = [];
    for (const { grant } of this.grants.values()) {
      if (grant.accountId !== accountId || !isGrantActive(grant, now)) continue;
      if (this.#isDeleted(grant.showId ? 'show' : 'event', grant.showId ?? grant.eventId ?? ''))
        continue;
      if (grant.showId) {
        const show = this.shows.get(grant.showId);
        const event = show?.eventId ? this.events.get(show.eventId)?.event : undefined;
        if (show)
          rows.push({
            grant,
            kind: 'show',
            id: show.id,
            title: show.title,
            event: event ? { id: event.id, name: event.name } : null,
          });
      } else if (grant.eventId) {
        const event = this.events.get(grant.eventId)?.event;
        if (event)
          rows.push({ grant, kind: 'event', id: event.id, title: event.name, event: null });
      }
    }
    return Promise.resolve(rows.sort((a, b) => b.grant.createdAt - a.grant.createdAt));
  }

  // --- Claiming (M6) ----------------------------------------------------------------------------

  claimShow(
    showId: ShowId,
    claimedAt: EpochMs,
    ownerGrant: AccessGrant,
    audit: readonly AuditRecord[],
  ): Promise<Result<void, AppError>> {
    const show = this.shows.get(showId);
    if (show?.ownership !== 'anonymous') {
      return Promise.resolve(appError('invalid_transition', 'Show was already claimed'));
    }
    this.shows.set(showId, { ...show, ownership: 'account', claimedAt, expiresAt: null });
    this.grants.set(ownerGrant.id, { grant: ownerGrant, tokenHash: null });
    this.audit.push(...audit);
    return Promise.resolve(ok(undefined));
  }

  claimEvent(
    eventId: EventId,
    claimedAt: EpochMs,
    grants: readonly AccessGrant[],
    showIds: readonly ShowId[],
    audit: readonly AuditRecord[],
  ): Promise<Result<void, AppError>> {
    const agg = this.events.get(eventId);
    if (agg?.event.ownership !== 'anonymous') {
      return Promise.resolve(appError('invalid_transition', 'Event was already claimed'));
    }
    this.events.set(eventId, { ...agg, event: { ...agg.event, ownership: 'account', claimedAt } });
    for (const id of showIds) {
      const show = this.shows.get(id);
      if (show?.ownership === 'anonymous')
        this.shows.set(id, { ...show, ownership: 'account', claimedAt, expiresAt: null });
    }
    for (const grant of grants) this.grants.set(grant.id, { grant, tokenHash: null });
    this.audit.push(...audit);
    return Promise.resolve(ok(undefined));
  }

  // --- E-mail outbox (M6) -----------------------------------------------------------------------

  takePending(limit: number): Promise<readonly OutgoingEmail[]> {
    return Promise.resolve(
      this.outbox
        .filter((o) => o.sentAt === null && o.attempts < 5)
        .slice(0, limit)
        .map((o) => o.email),
    );
  }

  markSent(id: string, at: EpochMs): Promise<void> {
    const found = this.outbox.find((o) => o.email.id === id);
    if (found) {
      found.sentAt = at;
      found.email = { ...found.email, text: '' };
    }
    return Promise.resolve();
  }

  markFailed(id: string): Promise<void> {
    const found = this.outbox.find((o) => o.email.id === id);
    if (found) found.attempts += 1;
    return Promise.resolve();
  }

  // --- Events (M5) ------------------------------------------------------------------------------

  createEvent(agg: EventAggregate, grants: readonly NewGrantRecord[]): Promise<void> {
    this.events.set(agg.event.id, agg);
    for (const record of grants) this.grants.set(record.grant.id, record);
    return Promise.resolve();
  }

  loadEvent(eventId: EventId): Promise<EventAggregate | null> {
    if (this.#isDeleted('event', eventId)) return Promise.resolve(null);
    return Promise.resolve(this.events.get(eventId) ?? null);
  }

  saveEvent(
    prev: EventAggregate,
    next: EventAggregate,
    audit: readonly AuditRecord[] = [],
  ): Promise<Result<void, AppError>> {
    if (this.events.get(prev.event.id)?.revision !== prev.revision) {
      return Promise.resolve(appError('revision_conflict', 'Event was modified concurrently'));
    }
    // Ownership (M6) is not part of the Event revision: only claimEvent writes it.
    const stored = this.events.get(prev.event.id);
    this.events.set(
      next.event.id,
      stored
        ? {
            ...next,
            event: {
              ...next.event,
              ownership: stored.event.ownership,
              claimedAt: stored.event.claimedAt,
            },
          }
        : next,
    );
    // Placement lives on the Shows (one source of truth with the database adapter).
    for (const p of prev.shows) {
      if (!next.shows.some((s) => s.showId === p.showId)) {
        const show = this.shows.get(p.showId);
        if (show) this.shows.set(show.id, { ...show, eventId: null, roomId: null });
      }
    }
    for (const p of next.shows) {
      const show = this.shows.get(p.showId);
      if (show) this.shows.set(show.id, { ...show, eventId: next.event.id, roomId: p.roomId });
    }
    this.audit.push(...audit);
    return Promise.resolve(ok(undefined));
  }

  // --- Devices (M5) -----------------------------------------------------------------------------

  createPairing(session: PairingSession): Promise<void> {
    this.pairings.set(session.id, session);
    return Promise.resolve();
  }

  findPairingByCodeHash(codeHash: string): Promise<PairingSession | null> {
    const found = [...this.pairings.values()]
      .filter((p) => p.codeHash === codeHash && p.status === 'pending')
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    return Promise.resolve(found ?? null);
  }

  findPairingBySecretHash(secretHash: string): Promise<PairingSession | null> {
    return Promise.resolve(
      [...this.pairings.values()].find((p) => p.secretHash === secretHash) ?? null,
    );
  }

  savePairing(prev: PairingSession, next: PairingSession): Promise<Result<void, AppError>> {
    if (this.pairings.get(prev.id)?.status !== prev.status) {
      return Promise.resolve(appError('revision_conflict', 'Pairing changed concurrently'));
    }
    this.pairings.set(next.id, next);
    return Promise.resolve(ok(undefined));
  }

  createDevice(device: Device, audit: readonly AuditRecord[] = []): Promise<void> {
    this.devices.set(device.id, { device, credentialHash: null });
    this.audit.push(...audit);
    return Promise.resolve();
  }

  async pairDevice(
    prev: PairingSession,
    next: PairingSession,
    device: Device,
    audit: readonly AuditRecord[] = [],
  ): Promise<Result<void, AppError>> {
    const saved = await this.savePairing(prev, next);
    if (!saved.ok) return saved;
    await this.createDevice(device, audit);
    return ok(undefined);
  }

  findDevice(deviceId: DeviceId): Promise<Device | null> {
    return Promise.resolve(this.devices.get(deviceId)?.device ?? null);
  }

  findDeviceByCredentialHash(hash: string): Promise<Device | null> {
    const found = [...this.devices.values()].find((d) => d.credentialHash === hash);
    return Promise.resolve(found?.device ?? null);
  }

  listDevices(scope: OwnerScope): Promise<readonly Device[]> {
    return Promise.resolve(
      [...this.devices.values()]
        .map((d) => d.device)
        .filter((d) =>
          scope.showId !== null
            ? d.scope.showId === scope.showId
            : d.scope.eventId === scope.eventId,
        )
        .sort((a, b) => a.createdAt - b.createdAt),
    );
  }

  saveDevice(
    prev: Device,
    next: Device,
    audit: readonly AuditRecord[] = [],
  ): Promise<Result<void, AppError>> {
    const stored = this.devices.get(prev.id);
    if (stored?.device.revision !== prev.revision) {
      return Promise.resolve(appError('revision_conflict', 'Device was modified concurrently'));
    }
    this.devices.set(next.id, { ...stored, device: next });
    this.audit.push(...audit);
    return Promise.resolve(ok(undefined));
  }

  setDeviceCredential(deviceId: DeviceId, credentialHash: string): Promise<void> {
    const stored = this.devices.get(deviceId);
    if (stored) this.devices.set(deviceId, { ...stored, credentialHash });
    return Promise.resolve();
  }

  removeDevice(deviceId: DeviceId, audit: readonly AuditRecord[] = []): Promise<void> {
    this.devices.delete(deviceId);
    this.audit.push(...audit);
    return Promise.resolve();
  }

  touchDevice(deviceId: DeviceId, at: EpochMs): Promise<void> {
    const stored = this.devices.get(deviceId);
    if (stored)
      this.devices.set(deviceId, { ...stored, device: { ...stored.device, lastSeenAt: at } });
    return Promise.resolve();
  }

  // --- V1.1 slice 11c: Shows/Events administration, account deletion ----------------------------

  /** Soft-deleted scopes (`kind:id` -> deletedAt); the in-memory Shows/Events stay in place. */
  readonly deletedScopes = new Map<string, EpochMs>();
  /** What each account deletion revoked/deleted (for restore). */
  readonly accountDeletions = new Map<
    string,
    { grantIds: GrantId[]; scopes: ScopeRefRow[]; at: EpochMs }
  >();

  #isDeleted(kind: 'show' | 'event', id: string): boolean {
    if (this.deletedScopes.has(`${kind}:${id}`)) return true;
    if (kind === 'show') {
      const eventId = this.shows.get(id)?.eventId;
      return eventId ? this.deletedScopes.has(`event:${eventId}`) : false;
    }
    return false;
  }

  #grantsOf(kind: 'show' | 'event', id: string): AccessGrant[] {
    return [...this.grants.values()]
      .map((g) => g.grant)
      .filter((g) => (kind === 'show' ? g.showId === id : g.eventId === id));
  }

  #ownersOf(kind: 'show' | 'event', id: string): ScopeOwnerRow[] {
    return this.#grantsOf(kind, id)
      .filter((g) => g.kind === 'member' && g.role === 'owner' && g.revokedAt === null)
      .flatMap((g) => {
        const account = g.accountId ? this.accounts.get(g.accountId) : undefined;
        return account ? [{ grantId: g.id, accountId: account.id, email: account.email }] : [];
      });
  }

  #scopeRow(kind: 'show' | 'event', id: string): ScopeRow | null {
    const owners = this.#ownersOf(kind, id).map((o) => o.email);
    if (kind === 'show') {
      const show = this.shows.get(id);
      if (!show) return null;
      const event = show.eventId ? this.events.get(show.eventId)?.event : undefined;
      return {
        kind,
        id,
        title: show.title,
        ownership: show.ownership === 'account' ? 'account' : 'anonymous',
        eventId: show.eventId,
        eventName: event?.name ?? null,
        owners,
        createdAt: show.createdAt,
        lastActiveAt: show.lastActiveAt,
        expiresAt: show.expiresAt,
        deletedAt:
          this.deletedScopes.get(`show:${id}`) ??
          (show.eventId ? (this.deletedScopes.get(`event:${show.eventId}`) ?? null) : null),
      };
    }
    const agg = this.events.get(id);
    if (!agg) return null;
    const e = agg.event;
    return {
      kind,
      id,
      title: agg.event.name,
      ownership: e.ownership,
      eventId: null,
      eventName: null,
      owners,
      createdAt: e.createdAt,
      lastActiveAt: e.createdAt,
      expiresAt: null,
      deletedAt: this.deletedScopes.get(`event:${id}`) ?? null,
    };
  }

  listScopes(
    query: ScopeListQuery,
  ): Promise<{ readonly rows: readonly ScopeRow[]; readonly total: number }> {
    const all = [
      ...[...this.shows.keys()].map((id) => this.#scopeRow('show', id)),
      ...[...this.events.keys()].map((id) => this.#scopeRow('event', id)),
    ].flatMap((r) => (r ? [r] : []));
    const q = query.query;
    const matching = all
      .filter((r) => query.kind === 'all' || r.kind === query.kind)
      .filter((r) =>
        query.state === 'deleted'
          ? r.deletedAt !== null
          : query.state === 'claimed'
            ? r.ownership === 'account'
            : query.state === 'anonymous'
              ? r.ownership === 'anonymous'
              : true,
      )
      .filter(
        (r) =>
          q === '' ||
          r.id === q ||
          r.title.toLowerCase().includes(q) ||
          r.owners.some((o) => o.includes(q)),
      )
      .sort((a, b) => b.createdAt - a.createdAt);
    return Promise.resolve({
      total: matching.length,
      rows: matching.slice(query.offset, query.offset + query.limit),
    });
  }

  findScope(kind: 'show' | 'event', id: string): Promise<ScopeDetailRow | null> {
    const row = this.#scopeRow(kind, id);
    if (!row) return Promise.resolve(null);
    const showIds =
      kind === 'show' ? [id] : (this.events.get(id)?.shows.map((p) => p.showId) ?? []);
    const aggs = showIds.flatMap((s) => {
      const a = this.aggregates.get(s);
      return a ? [a] : [];
    });
    const items = aggs.flatMap((a) => a.queues.flatMap((q) => q.items));
    const event = kind === 'event' ? this.events.get(id) : undefined;
    return Promise.resolve({
      ...row,
      queues: aggs.reduce((n, a) => n + a.queues.length, 0),
      items: items.length,
      boards: aggs.reduce((n, a) => n + a.boards.length, 0) + (event?.boards.length ?? 0),
      rooms: event?.rooms.length ?? 0,
      runningTimers: items.filter((i) => i.timer?.status === 'running').length,
      shows: showIds.map((s) => {
        const show = this.shows.get(s);
        const room = show?.roomId ? event?.rooms.find((r) => r.id === show.roomId) : undefined;
        return { id: s, title: show?.title ?? s, roomName: room?.name ?? null };
      }),
    });
  }

  listScopeGrants(kind: 'show' | 'event', id: string): Promise<readonly SupportGrantRow[]> {
    return Promise.resolve(
      this.#grantsOf(kind, id).map((grant) => ({
        grant,
        accountEmail: grant.accountId ? (this.accounts.get(grant.accountId)?.email ?? null) : null,
      })),
    );
  }

  listScopeDevices(kind: 'show' | 'event', id: string): Promise<readonly ScopeDeviceRow[]> {
    return Promise.resolve(
      [...this.devices.values()]
        .map((d) => d.device)
        .filter((d) => (kind === 'show' ? d.scope.showId === id : d.scope.eventId === id))
        .map((d) => ({
          id: d.id,
          name: d.name,
          boardName: null,
          createdAt: d.createdAt,
          lastSeenAt: d.lastSeenAt,
          revokedAt: d.revokedAt,
        })),
    );
  }

  listScopeAudit(
    kind: 'show' | 'event',
    id: string,
    limit: number,
  ): Promise<readonly AuditRecord[]> {
    return Promise.resolve(
      [...this.audit]
        .filter((a) => (kind === 'show' ? a.showId === id : a.eventId === id))
        .reverse()
        .slice(0, limit),
    );
  }

  listOwners(kind: 'show' | 'event', id: string): Promise<readonly ScopeOwnerRow[]> {
    return Promise.resolve(this.#ownersOf(kind, id));
  }

  #softDelete(scope: ScopeRefRow, at: EpochMs): DeletedScopesEffect | null {
    const row = this.#scopeRow(scope.kind, scope.id);
    if (!row || row.deletedAt !== null || (scope.kind === 'show' && row.eventId !== null)) {
      return null;
    }
    this.deletedScopes.set(`${scope.kind}:${scope.id}`, at);
    const showIds =
      scope.kind === 'show'
        ? [scope.id]
        : (this.events.get(scope.id)?.shows.map((p) => p.showId) ?? []);
    return {
      showIds,
      eventIds: scope.kind === 'event' ? [scope.id] : [],
      boardIds: showIds.flatMap((s) => this.aggregates.get(s)?.boards.map((b) => b.id) ?? []),
      deviceIds: [...this.devices.values()]
        .map((d) => d.device)
        .filter((d) =>
          scope.kind === 'show' ? d.scope.showId === scope.id : d.scope.eventId === scope.id,
        )
        .map((d) => d.id),
    };
  }

  softDeleteScope(
    scope: ScopeRefRow,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<DeletedScopesEffect | null> {
    const effect = this.#softDelete(scope, at);
    if (effect) this.platformAudit.push(audit);
    return Promise.resolve(effect);
  }

  restoreScope(
    scope: ScopeRefRow,
    _at: EpochMs,
    _minExpiry: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<boolean> {
    if (!this.deletedScopes.delete(`${scope.kind}:${scope.id}`)) return Promise.resolve(false);
    this.platformAudit.push(audit);
    return Promise.resolve(true);
  }

  #revoke(id: GrantId, at: EpochMs): void {
    const found = this.grants.get(id);
    if (found) this.grants.set(id, { ...found, grant: { ...found.grant, revokedAt: at } });
  }

  #addMember(
    id: GrantId,
    scope: ScopeRefRow,
    accountId: AccountId,
    role: RoleKey,
    at: EpochMs,
  ): void {
    this.grants.set(id, {
      tokenHash: null,
      grant: {
        id,
        kind: 'member',
        showId: scope.kind === 'show' ? (scope.id as ShowId) : null,
        eventId: scope.kind === 'event' ? (scope.id as EventId) : null,
        boardId: null,
        label: null,
        accountId,
        role,
        createdAt: at,
        expiresAt: null,
        revokedAt: null,
      },
    });
  }

  transferOwnership(input: Parameters<ScopeAdminRepository['transferOwnership']>[0]): Promise<{
    readonly revokedGrantIds: readonly GrantId[];
  } | null> {
    const from = this.grants.get(input.fromGrantId)?.grant;
    if (from?.revokedAt !== null || from.role !== 'owner') return Promise.resolve(null);
    const revoked: GrantId[] = [from.id];
    this.#revoke(from.id, input.at);
    for (const g of this.#grantsOf(input.scope.kind, input.scope.id)) {
      if (g.kind === 'member' && g.accountId === input.to && g.revokedAt === null) {
        this.#revoke(g.id, input.at);
        revoked.push(g.id);
      }
    }
    this.#addMember(input.ownerGrantId, input.scope, input.to, 'owner', input.at);
    if (input.masterGrant) {
      this.#addMember(
        input.masterGrant.id,
        input.scope,
        input.masterGrant.accountId,
        'master',
        input.at,
      );
    }
    for (const email of input.emails) this.outbox.push({ email, sentAt: null, attempts: 0 });
    this.audit.push(input.scoped);
    this.platformAudit.push(input.audit);
    return Promise.resolve({ revokedGrantIds: revoked });
  }

  revokeAll(input: Parameters<ScopeAdminRepository['revokeAll']>[0]): Promise<RevokedAccess> {
    const result: { grantIds: GrantId[]; deviceIds: DeviceId[]; accountIds: AccountId[] } = {
      grantIds: [],
      deviceIds: [],
      accountIds: [],
    };
    if (input.type === 'device') {
      for (const [id, d] of this.devices) {
        const inScope =
          input.scope.kind === 'show'
            ? d.device.scope.showId === input.scope.id
            : d.device.scope.eventId === input.scope.id;
        if (inScope && d.device.revokedAt === null) {
          this.devices.set(id, { ...d, device: { ...d.device, revokedAt: input.at } });
          result.deviceIds.push(d.device.id);
        }
      }
    } else {
      for (const g of this.#grantsOf(input.scope.kind, input.scope.id)) {
        if (g.kind === input.type && isGrantActive(g, input.at)) {
          this.#revoke(g.id, input.at);
          result.grantIds.push(g.id);
          if (g.accountId) result.accountIds.push(g.accountId);
        }
      }
    }
    this.audit.push(input.scoped);
    this.platformAudit.push(input.audit);
    return Promise.resolve(result);
  }

  revokeDevice(
    id: DeviceId,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<{ readonly scope: ScopeRefRow } | null> {
    const d = this.devices.get(id);
    if (!d || d.device.revokedAt !== null) return Promise.resolve(null);
    this.devices.set(id, { ...d, device: { ...d.device, revokedAt: at } });
    this.platformAudit.push(audit);
    const scope: ScopeRefRow = d.device.scope.showId
      ? { kind: 'show', id: d.device.scope.showId }
      : { kind: 'event', id: d.device.scope.eventId ?? '' };
    return Promise.resolve({ scope });
  }

  listAccess(
    query: AccessListQuery,
    now: EpochMs,
  ): Promise<{ readonly rows: readonly AccessRow[]; readonly total: number }> {
    const title = (kind: 'show' | 'event', id: string) =>
      kind === 'show' ? (this.shows.get(id)?.title ?? id) : (this.events.get(id)?.event.name ?? id);
    const rows: AccessRow[] = [
      ...[...this.grants.values()].map(({ grant: g }): AccessRow => {
        const kind = g.showId ? 'show' : 'event';
        const id = g.showId ?? g.eventId ?? '';
        return {
          type: g.kind,
          id: g.id,
          label: g.label,
          role: g.role,
          scope: { kind, id, title: title(kind, id) },
          accountEmail: g.accountId ? (this.accounts.get(g.accountId)?.email ?? null) : null,
          createdAt: g.createdAt,
          expiresAt: g.expiresAt,
          revokedAt: g.revokedAt,
          lastSeenAt: null,
        };
      }),
      ...[...this.devices.values()].map(({ device: d }): AccessRow => {
        const kind = d.scope.showId ? 'show' : 'event';
        const id = d.scope.showId ?? d.scope.eventId ?? '';
        return {
          type: 'device',
          id: d.id,
          label: d.name,
          role: null,
          scope: { kind, id, title: title(kind, id) },
          accountEmail: null,
          createdAt: d.createdAt,
          expiresAt: null,
          revokedAt: d.revokedAt,
          lastSeenAt: d.lastSeenAt,
        };
      }),
    ];
    const q = query.query;
    const matching = rows
      .filter((r) => query.type === 'all' || r.type === query.type)
      .filter((r) => {
        const expired = r.expiresAt !== null && r.expiresAt <= now;
        if (query.status === 'active') return r.revokedAt === null && !expired;
        if (query.status === 'revoked') return r.revokedAt !== null;
        if (query.status === 'expired') return r.revokedAt === null && expired;
        return true;
      })
      .filter(
        (r) =>
          q === '' ||
          r.scope.id === q ||
          r.scope.title.toLowerCase().includes(q) ||
          (r.accountEmail?.includes(q) ?? false),
      )
      .sort((a, b) => b.createdAt - a.createdAt);
    return Promise.resolve({
      total: matching.length,
      rows: matching.slice(query.offset, query.offset + query.limit),
    });
  }

  async deleteAccount(input: AccountDeletion): Promise<AccountDeletionEffect | null> {
    const account = this.accounts.get(input.accountId);
    if (!account || account.deletedAt != null) return null;
    this.accounts.set(account.id, { ...account, deletedAt: input.at });
    await this.#endAllSessions(account.id, input.at);
    this.#cancelEmailChanges(account.id, input.at);
    const transferred = new Set(input.transfers.map((t) => `${t.scope.kind}:${t.scope.id}`));
    const revoked: GrantId[] = [];
    const restorable: GrantId[] = [];
    for (const { grant } of this.grants.values()) {
      if (grant.accountId !== account.id || grant.revokedAt !== null) continue;
      this.#revoke(grant.id, input.at);
      revoked.push(grant.id);
      const key = grant.showId ? `show:${grant.showId}` : `event:${grant.eventId}`;
      if (!transferred.has(key)) restorable.push(grant.id);
    }
    for (const t of input.transfers) {
      for (const g of this.#grantsOf(t.scope.kind, t.scope.id)) {
        if (g.kind === 'member' && g.accountId === t.to && g.revokedAt === null) {
          this.#revoke(g.id, input.at);
          revoked.push(g.id);
        }
      }
      this.#addMember(t.grantId, t.scope, t.to, 'owner', input.at);
    }
    const effects = input.deleteScopes.flatMap((d) => {
      const e = this.#softDelete(d, input.at);
      return e ? [e] : [];
    });
    this.accountDeletions.set(account.id, {
      grantIds: restorable,
      scopes: [...input.deleteScopes],
      at: input.at,
    });
    for (const email of input.emails) this.outbox.push({ email, sentAt: null, attempts: 0 });
    this.platformAudit.push(...input.audit);
    return {
      revokedGrantIds: revoked,
      deleted: {
        showIds: effects.flatMap((e) => e.showIds),
        eventIds: effects.flatMap((e) => e.eventIds),
        boardIds: effects.flatMap((e) => e.boardIds),
        deviceIds: effects.flatMap((e) => e.deviceIds),
      },
      accountIds: [...new Set(input.transfers.map((t) => t.to))],
    };
  }

  restoreAccount(
    accountId: AccountId,
    _at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<{ readonly memberships: number; readonly scopes: number } | null> {
    const account = this.accounts.get(accountId);
    const record = this.accountDeletions.get(accountId);
    if (account?.deletedAt == null) return Promise.resolve(null);
    this.accounts.set(accountId, { ...account, deletedAt: null });
    let memberships = 0;
    let scopes = 0;
    for (const id of record?.grantIds ?? []) {
      const found = this.grants.get(id);
      if (found && found.grant.revokedAt === record?.at) {
        this.grants.set(id, { ...found, grant: { ...found.grant, revokedAt: null } });
        memberships++;
      }
    }
    for (const s of record?.scopes ?? []) {
      const key = `${s.kind}:${s.id}`;
      if (this.deletedScopes.get(key) === record?.at) {
        this.deletedScopes.delete(key);
        scopes++;
      }
    }
    this.accountDeletions.delete(accountId);
    this.platformAudit.push(audit);
    return Promise.resolve({ memberships, scopes });
  }
}

const TOKEN_PREFIX: Readonly<Record<TokenKind, string>> = {
  owner: 'klo',
  event: 'kle',
  board: 'klb',
  device: 'kld',
  pairing: 'klp',
  session: 'kls',
  magic: 'klm',
  role: 'klr',
  invite: 'kli',
  api: 'kla',
  platform: 'klx',
  email: 'klc',
};

/** Deterministic token service for tests. Production uses a CSPRNG + SHA-256 (apps/server). */
export class FakeTokenService implements TokenService {
  #n = 0;

  /** `run` makes tokens unique across test runs that share a persistent database. */
  constructor(private readonly run = 'test') {}

  issue(kind: TokenKind): { token: string; hash: string } {
    const token = `${TOKEN_PREFIX[kind]}_${this.run}${String(++this.#n)}`;
    return { token, hash: this.hash(token) };
  }

  derive(secret: string, purpose: string, kind: TokenKind): { token: string; hash: string } {
    const token = `${TOKEN_PREFIX[kind]}_${this.hash(`${secret}:${purpose}`)}`;
    return { token, hash: this.hash(token) };
  }

  hash(token: string): string {
    return `fakehash:${token.split('').reverse().join('')}`;
  }

  #r: number | null = null;
  /** Deterministic per run id (codes differ between runs sharing a database). */
  randomIndex(n: number): number {
    let r = this.#r;
    if (r === null) {
      r = 7;
      for (let i = 0; i < this.run.length; i++) r = (r * 31 + this.run.charCodeAt(i)) % 9973;
    }
    r = (r * 31 + 11) % 9973;
    this.#r = r;
    return r % n;
  }

  kindOf(token: string): TokenKind | null {
    const prefix = token.slice(0, 3);
    const found = Object.entries(TOKEN_PREFIX).find(([, p]) => p === prefix);
    return token[3] === '_' && found ? (found[0] as TokenKind) : null;
  }
}

export class SequentialIds implements IdGenerator {
  #n = 0;

  uuid(): string {
    const hex = (++this.#n).toString(16).padStart(12, '0');
    return `00000000-0000-4000-8000-${hex}`;
  }
}
