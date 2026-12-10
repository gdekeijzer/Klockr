import type {
  AccessGrant,
  Account,
  AccountId,
  AccountSession,
  ActorRef,
  MagicLinkChallenge,
  MemberInvitation,
  BoardId,
  Device,
  DeviceId,
  EpochMs,
  EventAggregate,
  EventId,
  GrantId,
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

export type ApplicationEvent =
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
  readonly status: 'all' | 'blocked' | 'staff';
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
