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
    AccountAdminRepository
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
