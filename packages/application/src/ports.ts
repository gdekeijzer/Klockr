import type {
  Demo,
  AbuseKind,
  AccessGrant,
  Account,
  AccountId,
  AccountSession,
  ActorRef,
  AuditActorFamily,
  BackupStatus,
  MaintenanceBanner,
  PlatformSettings,
  MagicLinkChallenge,
  MemberInvitation,
  BoardId,
  Device,
  DeviceId,
  EpochMs,
  EventAggregate,
  EventId,
  GrantId,
  GrantKind,
  PairingSession,
  Permission,
  PlatformAuditRecord,
  EmailChangeRequest,
  PlatformSession,
  PlatformStaff,
  ShowAggregate,
  QueueItemId,
  QuickTimerShow,
  Result,
  RoleKey,
  Show,
  ShowId,
  TimerState,
} from '@klockr/domain';
import type { Actor } from './command';
import type { AppError, CommandResult } from './errors';

export type { Permission } from '@klockr/domain';

export type ResourceRef =
  | { readonly kind: 'queueItem'; readonly id: string }
  | { readonly kind: 'show'; readonly id: string }
  | { readonly kind: 'board'; readonly id: string }
  | { readonly kind: 'event'; readonly id: string }
  | { readonly kind: 'device'; readonly id: string };

/** Owner scope of a Board or Device: a Show (and the Event it sits in) or an Event. */
export interface OwnerScope {
  readonly showId: ShowId | null;
  readonly eventId: EventId | null;
}

/** Capabilities are checked, never role names. Roles/grant kinds are bundles of these. */
export interface Authorizer {
  can(actor: Actor, permission: Permission, resource: ResourceRef): Promise<boolean>;
}

export interface TimerRepository {
  get(queueItemId: QueueItemId): Promise<TimerState | null>;
  /**
   * Persist `next` only if the stored revision still equals `previousRevision` (compare-and-set).
   * Returns `revision_conflict` otherwise, so concurrent writers can never overwrite newer state.
   */
  save(
    queueItemId: QueueItemId,
    next: TimerState,
    previousRevision: number,
  ): Promise<Result<void, AppError>>;
}

/** Resolves which Show owns an item/board. Used for scoping and event routing. */
export interface ShowLocator {
  showIdOfItem(queueItemId: QueueItemId): Promise<ShowId | null>;
  showIdOfBoard(boardId: BoardId): Promise<ShowId | null>;
  /** M5: the Event a Show is placed in (null = standalone). */
  eventIdOfShow(showId: ShowId): Promise<EventId | null>;
  /** M5: owner of a Board (Show Board: its Show + that Show's Event; Event Board: the Event). */
  scopeOfBoard(boardId: BoardId): Promise<OwnerScope | null>;
  /** M5: scope of a Device (for a Show-scoped Device also the Event of that Show). */
  scopeOfDevice(deviceId: DeviceId): Promise<OwnerScope | null>;
}

/** Durable record of a newly issued credential. Only the hash of the secret is stored. */
export interface NewGrantRecord {
  readonly grant: AccessGrant;
  /** Null for grants without a secret of their own (M6 member grants). */
  readonly tokenHash: string | null;
}

export interface ShowRepository extends ShowLocator {
  /** Persist all parts of a new Quick Timer Show and its grants atomically. */
  createQuickTimerShow(bundle: QuickTimerShow, grants: readonly NewGrantRecord[]): Promise<void>;
  getShow(showId: ShowId): Promise<Show | null>;
  /** Record management activity (feeds anonymous lifecycle/cleanup protection). */
  touch(showId: ShowId, at: EpochMs): Promise<void>;
  /** M5: persist a complete new Show (Show in Event, duplicate) and its grants atomically. */
  createShow(
    show: Show,
    aggregate: ShowAggregate,
    grants: readonly NewGrantRecord[],
    audit?: readonly AuditRecord[],
  ): Promise<void>;
}

/**
 * M5: Event persistence. The Event aggregate (Event, Rooms, Show placement, Event Boards,
 * Event/Room locks) is saved atomically with compare-and-set on the Event revision; placement
 * is written to the Shows (event/room/order) in the same transaction.
 */
export interface EventRepository {
  createEvent(agg: EventAggregate, grants: readonly NewGrantRecord[]): Promise<void>;
  loadEvent(eventId: EventId): Promise<EventAggregate | null>;
  saveEvent(
    prev: EventAggregate,
    next: EventAggregate,
    audit?: readonly AuditRecord[],
  ): Promise<Result<void, AppError>>;
}

/** ADR-0015: the markings of demo Events and the credentials that belong to them. */
export interface DemoRepository {
  /** The marking, its audit record and (when mailed) the customer's e-mail, in one transaction. */
  createDemo(demo: Demo, audit: PlatformAuditRecord, email: OutgoingEmail | null): Promise<void>;
  findDemo(id: string): Promise<Demo | null>;
  findDemoByEvent(eventId: EventId): Promise<Demo | null>;
  /**
   * Demos for customers first, then the self-service ones that still work; newest first. Demos
   * whose Event was deleted are left out.
   */
  listDemos(limit: number, now: EpochMs): Promise<readonly Demo[]>;
  /** Self-service demos that still work. */
  countSelfServiceDemos(now: EpochMs): Promise<number>;
  /** Compare-and-set on `revision`: false when another restart won. */
  saveDemo(prev: Demo, next: Demo): Promise<boolean>;
  touchDemo(id: string, openedAt: EpochMs): Promise<void>;
  /**
   * Create the Board shares of a demo, or put them back (revoked by the visitor, or gone with a
   * deleted Board). Matched on the token hash.
   */
  putDemoShares(records: readonly NewGrantRecord[]): Promise<void>;
  /**
   * A later end for the demo, its link, its Board shares and the Shows in its Event. False when
   * the demo changed meanwhile, or its link was revoked.
   */
  extendDemo(prev: Demo, next: Demo, audit: PlatformAuditRecord): Promise<boolean>;
  /**
   * Replace the link secret: the previous link and the Board shares derived from it stop. The
   * revoked grant ids (their connections must end), or null when the demo changed meanwhile.
   */
  renewDemoLink(input: {
    readonly prev: Demo;
    readonly next: Demo;
    readonly tokenHash: string;
    readonly at: EpochMs;
    readonly audit: PlatformAuditRecord;
    readonly email: OutgoingEmail | null;
  }): Promise<readonly GrantId[] | null>;
  /** Revoke the link and soft-delete the Event with its Shows. Null when it was already gone. */
  withdrawDemo(
    demo: Demo,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<DeletedScopesEffect | null>;
}

/** M5: Devices and pairing sessions. Only hashes of codes, secrets and credentials are stored. */
export interface DeviceRepository {
  createPairing(session: PairingSession): Promise<void>;
  /** The newest PENDING session with this code (used/claimed codes are ignored). */
  findPairingByCodeHash(codeHash: string): Promise<PairingSession | null>;
  findPairingBySecretHash(secretHash: string): Promise<PairingSession | null>;
  /** Compare-and-set on the previous status (one-time pair / claim). */
  savePairing(prev: PairingSession, next: PairingSession): Promise<Result<void, AppError>>;
  createDevice(device: Device, audit?: readonly AuditRecord[]): Promise<void>;
  /** Pairing in ONE transaction: create the Device and mark the session paired (CAS on status). */
  pairDevice(
    prev: PairingSession,
    next: PairingSession,
    device: Device,
    audit?: readonly AuditRecord[],
  ): Promise<Result<void, AppError>>;
  findDevice(deviceId: DeviceId): Promise<Device | null>;
  findDeviceByCredentialHash(hash: string): Promise<Device | null>;
  listDevices(scope: OwnerScope): Promise<readonly Device[]>;
  /** Compare-and-set on the Device revision, with audit in the same transaction. */
  saveDevice(
    prev: Device,
    next: Device,
    audit?: readonly AuditRecord[],
  ): Promise<Result<void, AppError>>;
  setDeviceCredential(deviceId: DeviceId, credentialHash: string): Promise<void>;
  removeDevice(deviceId: DeviceId, audit?: readonly AuditRecord[]): Promise<void>;
  /** Presence history only (no revision bump). */
  touchDevice(deviceId: DeviceId, at: EpochMs): Promise<void>;
}

/** Live presence of Devices (the realtime server knows who is connected). */
export interface DevicePresence {
  isConnected(deviceId: string): boolean;
}

/**
 * Show persistence (M4 consistency boundary): all peer Queues with Groups, Items and timers,
 * locks, relations, pending suggestions, Boards and active Messages.
 */
export interface ShowStateRepository {
  loadShowAggregate(showId: ShowId): Promise<ShowAggregate | null>;
  /**
   * Atomically persist `next` in one transaction: only if the stored Show revision still equals
   * `prev.revision` and every timer that differs still has its `prev` revision (compare-and-set).
   * Writes only what differs, plus the given audit records. Otherwise `revision_conflict`.
   */
  saveShowAggregate(
    prev: ShowAggregate,
    next: ShowAggregate,
    audit?: readonly AuditRecord[],
  ): Promise<Result<void, AppError>>;
}

/**
 * Persistent audit record of an operationally important change (locks, Emergency Override,
 * planning, anchors, timing mode). Written in the SAME transaction as the change it describes.
 */
export interface AuditRecord {
  readonly id: string;
  /** Scope of the record: a Show and/or (M5) an Event. */
  readonly showId: ShowId | null;
  readonly eventId?: EventId | null;
  readonly at: EpochMs;
  readonly actor: ActorRef;
  readonly action: string;
  readonly resource: { readonly kind: string; readonly id: string };
  readonly details: Readonly<Record<string, unknown>>;
}

export interface AuditRepository {
  /** Newest first. */
  listAudit(showId: ShowId, limit: number): Promise<readonly AuditRecord[]>;
}

export interface GrantRepository {
  create(record: NewGrantRecord): Promise<void>;
  findById(id: GrantId): Promise<AccessGrant | null>;
  findByTokenHash(tokenHash: string): Promise<AccessGrant | null>;
  /** M5: Board share grants of a Show or an Event (including revoked ones). */
  listBoardShares(scope: OwnerScope): Promise<readonly AccessGrant[]>;
  /** M5: revoke a grant (sets revokedAt); audited in the same transaction. */
  revokeGrant(id: GrantId, at: EpochMs, audit?: readonly AuditRecord[]): Promise<void>;
  /** M5: persist a new grant together with its audit record. */
  createWithAudit(record: NewGrantRecord, audit: readonly AuditRecord[]): Promise<void>;
  /** M6: every grant held by an Account (member grants; including revoked ones). */
  listGrantsForAccount(accountId: AccountId): Promise<readonly AccessGrant[]>;
  /** M6: member grants scoped exactly to this Show or Event (including revoked ones). */
  listMemberGrants(scope: OwnerScope): Promise<readonly AccessGrant[]>;
  /** M6: role link grants scoped exactly to this Show or Event (including revoked ones). */
  listRoleLinks(scope: OwnerScope): Promise<readonly AccessGrant[]>;
  /** M6: API credential grants scoped exactly to this Show or Event (including revoked ones). */
  listApiCredentials(scope: OwnerScope): Promise<readonly AccessGrant[]>;
  /** M6: change the role of a member grant; audited in the same transaction. */
  updateMemberRole(id: GrantId, role: RoleKey, audit: readonly AuditRecord[]): Promise<void>;
  /**
   * V1.1 (D4): true when the scope has owner member grants and every one of their Accounts is
   * blocked. Its API credentials stop authenticating meanwhile (and work again on unblock).
   */
  allOwnersBlocked(scope: OwnerScope): Promise<boolean>;
}

/**
 * Credential families: `owner` (anonymous Show owner), `event` (anonymous Event owner),
 * `board` (Board share), `device` (paired Device), `pairing` (display-side pairing secret),
 * `session` (Account session), `magic` (magic link).
 */
export type TokenKind =
  | 'owner'
  | 'event'
  | 'board'
  | 'device'
  | 'pairing'
  // M6: Account session cookie, magic link, temporary role link, member invitation, API credential.
  | 'session'
  | 'magic'
  | 'role'
  | 'invite'
  | 'api'
  // V1.1: platform staff session (ADR-0014); e-mail change confirmation link (slice 11b).
  | 'platform'
  | 'email';

/**
 * Issues and hashes opaque high-entropy credentials. Implementations must use a CSPRNG and a
 * one-way hash; secrets are never persisted or logged.
 */
export interface TokenService {
  issue(kind: TokenKind): { readonly token: string; readonly hash: string };
  /**
   * ADR-0015: a credential that follows from another secret (keyed one-way function), so the
   * holder of `secret` can be shown it again without storing it. Same result every time.
   */
  derive(
    secret: string,
    purpose: string,
    kind: TokenKind,
  ): { readonly token: string; readonly hash: string };
  hash(token: string): string;
  /** Kind encoded in the token's prefix, or null when malformed. */
  kindOf(token: string): TokenKind | null;
  /** CSPRNG integer in [0, n) (pairing codes). */
  randomIndex(n: number): number;
}

export interface IdGenerator {
  uuid(): string;
}

export interface StoredOutcome {
  /** Fingerprint of the command intent (type + payload) the key was first used with. */
  readonly fingerprint: string;
  readonly result: CommandResult<unknown>;
}

export interface IdempotencyStore {
  find(scope: string, key: string): Promise<StoredOutcome | null>;
  remember(scope: string, key: string, outcome: StoredOutcome): Promise<void>;
}

export interface TimerTransitionedEvent {
  readonly type: 'timer.transitioned';
  readonly commandId: string;
  readonly commandType: string;
  readonly showId: ShowId;
  readonly queueItemId: QueueItemId;
  readonly state: TimerState;
  readonly occurredAt: EpochMs;
}

/** A committed change of the Show aggregate (any Queue, relations, suggestions, Boards, Messages). */
export interface ShowChangedEvent {
  readonly type: 'show.changed';
  readonly commandId: string;
  readonly commandType: string;
  readonly showId: ShowId;
  readonly show: ShowAggregate;
  readonly occurredAt: EpochMs;
}

/** M5: a committed change of an Event aggregate (structure, placement, Event Boards, locks). */
export interface EventChangedEvent {
  readonly type: 'event.changed';
  readonly eventId: EventId;
  /** Shows whose placement changed (their context/breadcrumb changed). */
  readonly showIds: readonly ShowId[];
  readonly occurredAt: EpochMs;
}

/** M5: Devices of a scope changed (paired, renamed, (re)assigned, revoked, removed, presence). */
export interface DevicesChangedEvent {
  readonly type: 'devices.changed';
  readonly scope: OwnerScope;
  /** Devices whose display must be refreshed (assignment) or cut off (revocation). */
  readonly deviceIds: readonly DeviceId[];
  readonly revoked: boolean;
  readonly occurredAt: EpochMs;
}

/** M5: a Board share credential was revoked; open connections must be closed. */
export interface AccessRevokedEvent {
  readonly type: 'access.revoked';
  readonly grantId: GrantId;
  readonly occurredAt: EpochMs;
}

/**
 * M6: the access of these Accounts changed (role changed, membership removed). Open connections
 * must be re-authorized: refreshed when access remains, closed when it is gone.
 */
export interface AccessChangedEvent {
  readonly type: 'access.changed';
  readonly accountIds: readonly AccountId[];
  readonly occurredAt: EpochMs;
}

/** V1.1 slice 11c: Shows/Events were soft-deleted by staff; their connections must end. */
export interface ScopesDeletedEvent {
  readonly type: 'scopes.deleted';
  readonly effect: DeletedScopesEffect;
  readonly occurredAt: EpochMs;
}

export type ApplicationEvent =
  | ScopesDeletedEvent
  | TimerTransitionedEvent
  | ShowChangedEvent
  | EventChangedEvent
  | DevicesChangedEvent
  | AccessRevokedEvent
  | AccessChangedEvent
  | ImpersonationEndedEvent
  | AccountSignedOutEvent;

/** M6 support: a Platform Admin's impersonation ended; its open connections are closed. */
/** V1.1: every session of this Account ended (signed out everywhere, blocked). */
export interface AccountSignedOutEvent {
  readonly type: 'account.signed_out';
  readonly accountId: AccountId;
  readonly occurredAt: EpochMs;
}

export interface ImpersonationEndedEvent {
  readonly type: 'impersonation.ended';
  readonly adminAccountId: string;
  readonly occurredAt: EpochMs;
}

/**
 * Receives committed transitions (realtime hub, future Actions). Delivery failures must never
 * roll back or block the core timer engine or Queue operation.
 */
export interface EventPublisher {
  publish(event: ApplicationEvent): Promise<void>;
}

/** An e-mail to deliver (written to the outbox by the server, sent by the worker). */
export interface OutgoingEmail {
  readonly id: string;
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly createdAt: EpochMs;
}

/** M6: Accounts, magic link challenges and sessions. Only hashes of secrets are stored. */
export interface AccountRepository {
  findAccountById(id: AccountId): Promise<Account | null>;
  findAccountByEmail(email: string): Promise<Account | null>;
  /** Challenges created for this address since `since` (abuse protection). */
  countMagicLinksSince(email: string, since: EpochMs): Promise<number>;
  /** Persist the challenge and its e-mail in ONE transaction (outbox). */
  createMagicLink(
    challenge: MagicLinkChallenge,
    tokenHash: string,
    email: OutgoingEmail,
  ): Promise<void>;
  findMagicLinkByTokenHash(tokenHash: string): Promise<MagicLinkChallenge | null>;
  /**
   * Complete a login atomically: consume the challenge (compare-and-set: only if still
   * unconsumed), find or create the Account for its e-mail (`candidate` is used when none
   * exists), record the login and create the session. `revision_conflict` when the challenge
   * was consumed concurrently.
   */
  completeLogin(
    consumed: MagicLinkChallenge,
    candidate: Account,
    session: Omit<AccountSession, 'accountId'>,
    sessionTokenHash: string,
  ): Promise<Result<{ readonly account: Account; readonly session: AccountSession }, AppError>>;
  findSessionByTokenHash(tokenHash: string): Promise<AccountSession | null>;
  revokeSession(id: string, at: EpochMs): Promise<void>;
  /** M6 support: create an impersonation session together with its platform audit record. */
  createImpersonationSession(
    session: AccountSession,
    tokenHash: string,
    audit: PlatformAuditRecord,
  ): Promise<void>;
  /** M6 support: end an impersonation session together with its platform audit record. */
  endImpersonationSession(id: string, at: EpochMs, audit: PlatformAuditRecord): Promise<void>;
  /** Shows / Events the Account holds an active member grant for, with display names. */
  listAccountScopes(accountId: AccountId, now: EpochMs): Promise<readonly AccountScopeRow[]>;
}

export interface AccountScopeRow {
  readonly grant: AccessGrant;
  readonly kind: 'show' | 'event';
  readonly id: string;
  readonly title: string;
  readonly event: { readonly id: string; readonly name: string } | null;
}

/**
 * M6: claiming anonymous Shows/Events. Each call is one transaction with compare-and-set on
 * the anonymous ownership; `invalid_transition` when it was claimed concurrently.
 */
export interface ClaimRepository {
  claimShow(
    showId: ShowId,
    claimedAt: EpochMs,
    ownerGrant: AccessGrant,
    audit: readonly AuditRecord[],
  ): Promise<Result<void, AppError>>;
  /** Claims the Event and the given (anonymous) Shows placed in it. */
  claimEvent(
    eventId: EventId,
    claimedAt: EpochMs,
    grants: readonly AccessGrant[],
    showIds: readonly ShowId[],
    audit: readonly AuditRecord[],
  ): Promise<Result<void, AppError>>;
}

/** M6: worker side of the e-mail outbox. */
export interface EmailOutbox {
  /** Lock up to `limit` undelivered messages (skipping ones locked by another worker). */
  takePending(limit: number, now: EpochMs): Promise<readonly OutgoingEmail[]>;
  /** Delivered: mark sent and erase the body (it may contain a login token). */
  markSent(id: string, at: EpochMs): Promise<void>;
  /** Failed attempt: count it and retry later (gives up after a few attempts). */
  markFailed(id: string, at: EpochMs, reason: string): Promise<void>;
}

/** M6: delivers e-mail (SMTP adapter; a log adapter for local development). */
export interface MailTransport {
  send(email: OutgoingEmail): Promise<void>;
}

/**
 * M6: member invitations (ADR-0012). Only the hash of the invitation token is stored; the
 * invitation e-mail is written to the outbox in the same transaction.
 */
export interface InvitationRepository {
  createInvitation(
    invitation: MemberInvitation,
    tokenHash: string,
    email: OutgoingEmail,
    audit: readonly AuditRecord[],
  ): Promise<void>;
  findInvitation(id: string): Promise<MemberInvitation | null>;
  findInvitationByTokenHash(tokenHash: string): Promise<MemberInvitation | null>;
  /** Invitations of exactly this Show or Event (any state). */
  listInvitations(scope: OwnerScope): Promise<readonly MemberInvitation[]>;
  revokeInvitation(id: string, at: EpochMs, audit: readonly AuditRecord[]): Promise<void>;
  /**
   * Accept atomically: mark the invitation accepted (compare-and-set: only if still pending),
   * find or create the Account of its e-mail (`candidate` when none exists), record the login,
   * open a session and — unless the Account already holds an active member grant on the scope —
   * add the grant and audit records `build` returns for the stored Account.
   * `revision_conflict` when it was accepted or revoked concurrently.
   */
  completeInvitation(
    accepted: MemberInvitation,
    candidate: Account,
    session: Omit<AccountSession, 'accountId'>,
    sessionTokenHash: string,
    build: (account: Account) => {
      readonly grant: AccessGrant;
      readonly audit: readonly AuditRecord[];
    },
  ): Promise<
    Result<
      { readonly account: Account; readonly session: AccountSession; readonly joined: boolean },
      AppError
    >
  >;
}

// --- M6 platform support (read-only inspection, docs/ADMIN_PORTAL.md) ---------------------------

export interface PlatformOverview {
  readonly accounts: number;
  readonly shows: { readonly anonymous: number; readonly account: number };
  readonly events: { readonly anonymous: number; readonly account: number };
  readonly devices: number;
  /** Active (not revoked, not expired) grants per kind. */
  readonly activeGrants: Readonly<Record<string, number>>;
}

export interface SupportAccountRow {
  readonly id: string;
  readonly email: string;
  readonly createdAt: EpochMs;
  readonly lastLoginAt: EpochMs | null;
  /** Active member grants (Shows and Events the Account can open). */
  readonly scopes: number;
  /** V1.1: blocked by platform staff. */
  readonly blockedAt: EpochMs | null;
  /** V1.1 slice 11c: deleted by platform staff (restorable until purged). */
  readonly deletedAt: EpochMs | null;
}

export interface SupportShowRow {
  readonly id: string;
  readonly title: string;
  readonly ownership: string;
  readonly eventId: string | null;
  readonly createdAt: EpochMs;
  readonly lastActiveAt: EpochMs;
  readonly expiresAt: EpochMs | null;
  /** M7: soft-deleted by the anonymous cleanup. */
  readonly deletedAt: EpochMs | null;
}

export interface SupportGrantRow {
  readonly grant: AccessGrant;
  /** E-mail of the member Account (member grants only). */
  readonly accountEmail: string | null;
}

/** M7: the worker's heartbeat after each job cycle (observability). */
export interface WorkerHeartbeat {
  readonly name: string;
  readonly version: string;
  readonly startedAt: EpochMs;
  readonly beatAt: EpochMs;
  readonly lastCycle: readonly {
    readonly name: string;
    readonly ok: boolean;
    readonly durationMs: number;
  }[];
  /** V1.1 slice 11e: the worker's mail transport (`smtp`, `log`, `disabled`); null when unknown. */
  readonly mailTransport?: string | null;
}

/** Read models for the support portal. Metadata only: never secrets or token hashes. */
export interface PlatformSupportRepository {
  /** M7: the most recent worker heartbeat (null when no worker ever ran). */
  latestWorkerHeartbeat(): Promise<WorkerHeartbeat | null>;
  platformOverview(now: EpochMs): Promise<PlatformOverview>;
  searchShows(query: string, limit: number): Promise<readonly SupportShowRow[]>;
  findSupportShow(showId: string): Promise<SupportShowRow | null>;
  /** Every grant on the Show (and, for a placed Show, on its Event), including revoked ones. */
  listSupportGrants(show: SupportShowRow): Promise<readonly SupportGrantRow[]>;
  /** Revoke a grant with the scoped audit record and the platform audit record (one tx). */
  revokeGrantAsSupport(
    id: GrantId,
    at: EpochMs,
    audit: readonly AuditRecord[],
    platform: PlatformAuditRecord,
  ): Promise<void>;
  appendPlatformAudit(record: PlatformAuditRecord): Promise<void>;
  listPlatformAudit(limit: number): Promise<readonly PlatformAuditRecord[]>;
}

// --- V1.1 slice 11b: account administration ----------------------------------------------------

export interface AccountListQuery {
  /** Lower-case; matches e-mail contains, or the exact Account id. Empty = all. */
  readonly query: string;
  readonly status: 'all' | 'blocked' | 'staff' | 'deleted';
  readonly limit: number;
  readonly offset: number;
}

export interface AccountSessionRow {
  readonly id: string;
  readonly createdAt: EpochMs;
  readonly expiresAt: EpochMs;
  readonly impersonatedByEmail: string | null;
}

/** Account actions of platform staff. Every write carries its platform audit record (one tx). */
export interface AccountAdminRepository {
  /** Newest Accounts first. */
  listAccounts(
    query: AccountListQuery,
  ): Promise<{ readonly rows: readonly SupportAccountRow[]; readonly total: number }>;
  /** Active (not revoked, not expired) Account sessions of the Account, impersonations included. */
  listActiveSessions(accountId: AccountId, now: EpochMs): Promise<readonly AccountSessionRow[]>;
  /**
   * End every Account session of the Account (impersonations of it included), its platform
   * sessions and the impersonations it started. Returns the number of Account sessions ended.
   */
  endAllSessions(accountId: AccountId, at: EpochMs, audit: PlatformAuditRecord): Promise<number>;
  /**
   * Block (with `endAllSessions` and cancelling a pending e-mail change) or unblock (`block` null)
   * the Account.
   */
  setBlocked(
    accountId: AccountId,
    block: { readonly at: EpochMs; readonly reason: string } | null,
    audit: PlatformAuditRecord,
  ): Promise<void>;
  /** Platform audit records about one target, newest first. */
  listPlatformAuditFor(
    target: { readonly kind: string; readonly id: string },
    limit: number,
  ): Promise<readonly PlatformAuditRecord[]>;
  /** Store the request (cancelling earlier pending ones of the Account) with its e-mail. */
  createEmailChange(
    request: EmailChangeRequest,
    tokenHash: string,
    email: OutgoingEmail,
    audit: PlatformAuditRecord,
  ): Promise<void>;
  findEmailChangeByTokenHash(tokenHash: string): Promise<EmailChangeRequest | null>;
  findPendingEmailChange(accountId: AccountId, now: EpochMs): Promise<EmailChangeRequest | null>;
  /**
   * Apply a confirmed change atomically: compare-and-set on the request (still pending), the new
   * address still free, the Account's address updated, the notice to the old address queued.
   * `revision_conflict` when it was used concurrently, `validation_failed` when the address is taken.
   */
  completeEmailChange(
    confirmed: EmailChangeRequest,
    notice: OutgoingEmail,
    audit: PlatformAuditRecord,
  ): Promise<Result<Account, AppError>>;
  /**
   * V1.1 slice 11c (D5): soft-delete the Account in one transaction — mark it deleted, end its
   * sessions, cancel a pending e-mail change, revoke its memberships, hand the listed scopes to
   * their new owner and soft-delete the others. Returns null when it is already deleted. What
   * was revoked/deleted is remembered on the Account so `restoreAccount` can undo it.
   */
  deleteAccount(input: AccountDeletion): Promise<AccountDeletionEffect | null>;
  /**
   * Undo a deletion within the retention period: the Account, the memberships revoked by the
   * deletion and the scopes deleted with it (unless purged meanwhile). Transfers are final.
   * Returns null when the Account is not (or no longer) deleted.
   */
  restoreAccount(
    accountId: AccountId,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<{ readonly memberships: number; readonly scopes: number } | null>;
}

export interface ScopeRefRow {
  readonly kind: 'show' | 'event';
  readonly id: string;
}

export interface AccountDeletion {
  readonly accountId: AccountId;
  readonly at: EpochMs;
  /** Sole-owned scopes handed to another Account (a new owner grant each). */
  readonly transfers: readonly {
    readonly scope: ScopeRefRow;
    readonly to: AccountId;
    readonly grantId: GrantId;
  }[];
  /** Sole-owned standalone Shows / Events soft-deleted with the Account. */
  readonly deleteScopes: readonly ScopeRefRow[];
  readonly emails: readonly OutgoingEmail[];
  readonly audit: readonly PlatformAuditRecord[];
}

/** What a deletion touched (for realtime: close connections, re-authorize members). */
export interface AccountDeletionEffect {
  readonly revokedGrantIds: readonly GrantId[];
  readonly deleted: DeletedScopesEffect;
  /** Accounts whose access changed (new owners). */
  readonly accountIds: readonly AccountId[];
}

// --- V1.1 slice 11c: Shows/Events administration and the access view ----------------------------

export interface ScopeListQuery {
  /** Title/name contains, exact id, or owner e-mail contains (lower-case). Empty = all. */
  readonly query: string;
  readonly kind: 'all' | 'show' | 'event';
  readonly state: 'all' | 'claimed' | 'anonymous' | 'deleted';
  readonly limit: number;
  readonly offset: number;
}

export interface ScopeRow {
  readonly kind: 'show' | 'event';
  readonly id: string;
  readonly title: string;
  readonly ownership: 'anonymous' | 'account';
  readonly eventId: string | null;
  readonly eventName: string | null;
  readonly owners: readonly string[];
  readonly createdAt: EpochMs;
  readonly lastActiveAt: EpochMs;
  readonly expiresAt: EpochMs | null;
  readonly deletedAt: EpochMs | null;
}

export interface ScopeDetailRow extends ScopeRow {
  readonly queues: number;
  readonly items: number;
  readonly boards: number;
  readonly rooms: number;
  readonly runningTimers: number;
  readonly shows: readonly {
    readonly id: string;
    readonly title: string;
    readonly roomName: string | null;
  }[];
}

export interface ScopeDeviceRow {
  readonly id: DeviceId;
  readonly name: string;
  readonly boardName: string | null;
  readonly createdAt: EpochMs;
  readonly lastSeenAt: EpochMs | null;
  readonly revokedAt: EpochMs | null;
}

export interface ScopeOwnerRow {
  readonly grantId: GrantId;
  readonly accountId: AccountId;
  readonly email: string;
}

/** Everything a soft delete made unreachable (open connections must be closed). */
export interface DeletedScopesEffect {
  readonly showIds: readonly string[];
  readonly eventIds: readonly string[];
  readonly boardIds: readonly string[];
  readonly deviceIds: readonly string[];
}

export type AccessType = GrantKind | 'device';

export interface AccessListQuery {
  readonly type: AccessType | 'all';
  readonly status: 'all' | 'active' | 'revoked' | 'expired';
  /** Scope id or title contains, or account e-mail contains (lower-case). Empty = all. */
  readonly query: string;
  readonly limit: number;
  readonly offset: number;
}

export interface AccessRow {
  readonly type: AccessType;
  readonly id: string;
  readonly label: string | null;
  readonly role: string | null;
  readonly scope: { readonly kind: 'show' | 'event'; readonly id: string; readonly title: string };
  readonly accountEmail: string | null;
  readonly createdAt: EpochMs;
  readonly expiresAt: EpochMs | null;
  readonly revokedAt: EpochMs | null;
  readonly lastSeenAt: EpochMs | null;
}

/** What a bulk revocation touched. */
export interface RevokedAccess {
  readonly grantIds: readonly GrantId[];
  readonly deviceIds: readonly DeviceId[];
  /** Accounts whose memberships were revoked (re-authorize their connections). */
  readonly accountIds: readonly AccountId[];
}

/** Platform staff work on Shows/Events. Every write carries its audit records (one tx). */
export interface ScopeAdminRepository {
  listScopes(
    query: ScopeListQuery,
  ): Promise<{ readonly rows: readonly ScopeRow[]; readonly total: number }>;
  findScope(kind: 'show' | 'event', id: string): Promise<ScopeDetailRow | null>;
  /** Every grant of the scope (a Show's own; an Event's own), revoked ones included. */
  listScopeGrants(kind: 'show' | 'event', id: string): Promise<readonly SupportGrantRow[]>;
  listScopeDevices(kind: 'show' | 'event', id: string): Promise<readonly ScopeDeviceRow[]>;
  /** The scope's own audit trail (a Show's, or an Event's), newest first. */
  listScopeAudit(
    kind: 'show' | 'event',
    id: string,
    limit: number,
  ): Promise<readonly AuditRecord[]>;
  /** Active owner member grants of the scope. */
  listOwners(kind: 'show' | 'event', id: string): Promise<readonly ScopeOwnerRow[]>;
  /**
   * Soft-delete a standalone Show or an Event with its Shows (any ownership). Null when it is
   * already deleted or is a Show placed in an Event.
   */
  softDeleteScope(
    scope: ScopeRefRow,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<DeletedScopesEffect | null>;
  /**
   * Undo a soft delete (cleanup or staff): reachable again, activity = now, an anonymous Show's
   * expiry at least `minExpiry`. False when it is not (or no longer) deleted.
   */
  restoreScope(
    scope: ScopeRefRow,
    at: EpochMs,
    minExpiry: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<boolean>;
  /**
   * Move ownership: revoke `fromGrantId` (still active, compare-and-set) and the new owner's
   * other active member grant on the scope, add an owner grant for `to` and, optionally, a
   * Master grant for the previous owner; queue the notices. Null when `fromGrantId` is no
   * longer an active owner grant.
   */
  transferOwnership(input: {
    readonly scope: ScopeRefRow;
    readonly fromGrantId: GrantId;
    readonly to: AccountId;
    readonly ownerGrantId: GrantId;
    /** New Master grant for the previous owner, or null to remove them. */
    readonly masterGrant: { readonly id: GrantId; readonly accountId: AccountId } | null;
    readonly at: EpochMs;
    readonly emails: readonly OutgoingEmail[];
    readonly scoped: AuditRecord;
    readonly audit: PlatformAuditRecord;
  }): Promise<{ readonly revokedGrantIds: readonly GrantId[] } | null>;
  /** Revoke every active credential of one type on a scope. */
  revokeAll(input: {
    readonly scope: ScopeRefRow;
    readonly type: AccessType;
    readonly at: EpochMs;
    readonly scoped: AuditRecord;
    readonly audit: PlatformAuditRecord;
  }): Promise<RevokedAccess>;
  /** Revoke one Device (null when unknown or already revoked). */
  revokeDevice(
    id: DeviceId,
    at: EpochMs,
    audit: PlatformAuditRecord,
  ): Promise<{ readonly scope: ScopeRefRow } | null>;
  /** The platform-wide access view (grants and Devices), newest first. */
  listAccess(
    query: AccessListQuery,
    now: EpochMs,
  ): Promise<{ readonly rows: readonly AccessRow[]; readonly total: number }>;
}

// --- V1.1 platform staff (ADR-0014) -------------------------------------------------------------

/**
 * A staff record with its (sealed) second-factor material. Only the staff service sees this;
 * everything else works with `PlatformStaff`.
 */
export interface StaffRecord extends PlatformStaff {
  /** Authenticator secret, sealed with `SecretBox` (never plain text at rest). */
  readonly totpSecret: string | null;
  /** Secret of an enrolment that was started but not yet confirmed (sealed). */
  readonly totpPendingSecret: string | null;
  /** Last accepted TOTP time step: a code is accepted at most once (replay protection). */
  readonly totpLastStep: number | null;
  /** Hashes of the unused recovery codes. */
  readonly recoveryCodeHashes: readonly string[];
  /** 11f: wrong codes in a row, and the end of a lock after too many (see `afterCodeFailure`). */
  readonly codeFailures: number;
  readonly codeLockedUntil: EpochMs | null;
}

export interface PlatformStaffRepository {
  findStaff(accountId: AccountId): Promise<StaffRecord | null>;
  listStaff(): Promise<readonly StaffRecord[]>;
  countActiveOwners(): Promise<number>;
  /** Insert or update the staff record, with its platform audit record in the same transaction. */
  saveStaff(record: StaffRecord, audit: PlatformAuditRecord | null): Promise<void>;
  /**
   * Remove the staff record; revoke the member's platform sessions and the impersonation
   * sessions they started (one transaction with the audit record).
   */
  removeStaff(accountId: AccountId, at: EpochMs, audit: PlatformAuditRecord): Promise<void>;
  /** The Account for this (normalized) address, created from `candidate` when none exists. */
  ensureAccount(candidate: Account): Promise<Account>;
  /** Invitation e-mail to a new staff member (outbox). */
  enqueueEmail(email: OutgoingEmail): Promise<void>;
  createPlatformSession(session: PlatformSession, tokenHash: string): Promise<void>;
  findPlatformSessionByTokenHash(tokenHash: string): Promise<PlatformSession | null>;
  touchPlatformSession(
    id: string,
    patch: { readonly lastUsedAt?: EpochMs; readonly stepUpAt?: EpochMs },
  ): Promise<void>;
  revokePlatformSession(id: string, at: EpochMs): Promise<void>;
  /** End every platform session and every impersonation the member started. */
  revokeStaffAccess(accountId: AccountId, at: EpochMs): Promise<void>;
}

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s): authenticator apps. */
export interface TotpService {
  /** A new random secret, base32. */
  generateSecret(): string;
  /** The matched time step for `code` (window ±1 step) or null. */
  verify(secret: string, code: string, now: EpochMs): number | null;
  otpauthUri(secret: string, accountLabel: string): string;
}

/** Authenticated encryption of small secrets at rest (`KLOCKR_SECRET_KEY`). */
export interface SecretBox {
  seal(plain: string): string;
  /** Null when the sealed value cannot be opened (wrong key or tampered). */
  open(sealed: string): string | null;
}

// --- V1.1 slice 11d: abuse signals and audit search ---------------------------------------------

export type AbuseCounts = Partial<Readonly<Record<AbuseKind, number>>>;

export interface AbuseClientDayRow {
  readonly day: string;
  readonly clientHash: string;
  readonly counts: AbuseCounts;
}

export interface AbuseAccountRow {
  readonly accountId: string;
  readonly email: string;
  readonly blockedAt: EpochMs | null;
  readonly last24h: number;
  readonly last7d: number;
}

export interface AbuseEmailRow {
  readonly email: string;
  readonly requests: number;
  readonly accountId: string | null;
  readonly blockedAt: EpochMs | null;
}

/**
 * Day counters per hashed client (§5.6). The store holds a random salt per UTC day; once a day's
 * salt is purged its hashes can no longer be matched to any address.
 */
export interface AbuseSignalRepository {
  /** The random salt of a UTC day (`YYYY-MM-DD`), created on first use. */
  daySalt(day: string): Promise<string>;
  increment(day: string, clientHash: string, kind: AbuseKind): Promise<void>;
  /** Totals per day from `fromDay` (inclusive), oldest first. */
  dayTotals(fromDay: string): Promise<readonly { day: string; counts: AbuseCounts }[]>;
  /** Client-days by total count, busiest first. */
  busiestClientDays(fromDay: string, limit: number): Promise<readonly AbuseClientDayRow[]>;
  /** Client-days where any kind reached its minimum. */
  clientDaysReaching(
    fromDay: string,
    minimum: Readonly<Record<AbuseKind, number>>,
    limit: number,
  ): Promise<readonly AbuseClientDayRow[]>;
  /** Accounts by Shows/Events created or claimed (owner grants) in the last 7 days. */
  topAccountCreators(now: EpochMs, limit: number): Promise<readonly AbuseAccountRow[]>;
  /** E-mail addresses by sign-in links requested since `since`. */
  magicLinkRequests(since: EpochMs, limit: number): Promise<readonly AbuseEmailRow[]>;
  /** Delete counters before `countersFrom` and salts before `saltsFrom` (days). */
  purgeAbuse(countersFrom: string, saltsFrom: string): Promise<number>;
}

export interface AuditSearchQuery {
  readonly source: 'all' | 'platform' | 'scope';
  readonly actor: AuditActorFamily | 'all';
  /** Lower-case; contains on actor e-mail/id, target id, scope id or title. Empty = all. */
  readonly query: string;
  /** Action prefix. Empty = all. */
  readonly action: string;
  readonly from: EpochMs | null;
  readonly to: EpochMs | null;
  readonly limit: number;
  readonly offset: number;
}

export interface AuditSearchRow {
  readonly source: 'platform' | 'scope';
  readonly id: string;
  readonly at: EpochMs;
  readonly actor: {
    readonly family: AuditActorFamily;
    readonly kind: string;
    readonly id: string | null;
    readonly label: string | null;
    readonly impersonatedBy: string | null;
  };
  readonly action: string;
  readonly target: { readonly kind: string; readonly id: string };
  readonly scope: {
    readonly kind: 'show' | 'event';
    readonly id: string;
    readonly title: string | null;
  } | null;
  readonly details: Readonly<Record<string, unknown>>;
}

/** The platform audit trail and every scope's audit, searched together (§5.7). */
export interface AuditSearchRepository {
  /** Newest first. */
  searchAudit(
    query: AuditSearchQuery,
  ): Promise<{ readonly rows: readonly AuditSearchRow[]; readonly total: number }>;
  /** Decision D8: delete platform audit records older than `before`. */
  purgePlatformAuditBefore(before: EpochMs): Promise<number>;
}

// --- V1.1 slice 11e: operational switches, backups and the e-mail outbox ------------------------

export interface SettingChange {
  readonly at: EpochMs;
  /** Staff e-mail. */
  readonly by: string;
}

export interface StoredPlatformSettings extends PlatformSettings {
  readonly changed: {
    readonly maintenance: SettingChange | null;
    readonly anonymousCreation: SettingChange | null;
    readonly selfServiceDemos: SettingChange | null;
  };
}

/** The operational switches (§5.9). Every change carries its platform audit record (one tx). */
export interface PlatformSettingsRepository {
  loadSettings(): Promise<StoredPlatformSettings>;
  saveMaintenance(
    banner: MaintenanceBanner | null,
    change: SettingChange,
    audit: PlatformAuditRecord,
  ): Promise<void>;
  saveAnonymousCreationPaused(
    paused: boolean,
    change: SettingChange,
    audit: PlatformAuditRecord,
  ): Promise<void>;
  saveSelfServiceDemosPaused(
    paused: boolean,
    change: SettingChange,
    audit: PlatformAuditRecord,
  ): Promise<void>;
}

export interface OutboxSummary {
  /** Waiting for a first attempt. */
  readonly queued: number;
  /** Failed at least once, still being retried. */
  readonly retrying: number;
  /** Given up in the last 24 hours. */
  readonly givenUp24h: number;
  readonly sent24h: number;
}

export interface OutboxProblemRow {
  readonly id: string;
  readonly recipient: string;
  readonly subject: string;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly createdAt: EpochMs;
  readonly nextAttemptAt: EpochMs;
  readonly givenUp: boolean;
}

/** Operational facts for the System page (§5.8). */
export interface SystemOpsRepository {
  /** Written by the backup service (one row per kind); empty when it never reported. */
  backupStatus(): Promise<readonly BackupStatus[]>;
  outboxSummary(now: EpochMs): Promise<OutboxSummary>;
  /** Undelivered messages that failed at least once (retrying or given up), newest first. */
  outboxProblems(limit: number): Promise<readonly OutboxProblemRow[]>;
  /**
   * Make retrying messages due now (one, or all when `id` is null). Given-up messages cannot be
   * retried: their body was erased. Returns the number of messages made due.
   */
  retryEmails(id: string | null, now: EpochMs, audit: PlatformAuditRecord): Promise<number>;
}
