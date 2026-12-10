import {
  AccountId,
  ACCOUNT_SESSION_TTL_MS,
  claim,
  consumeChallenge,
  GrantId,
  hasPlatformCapability,
  canAccountSignIn,
  isSessionActive,
  MAGIC_LINK_EMAIL_WINDOW_MS,
  MAGIC_LINK_MAX_PER_EMAIL,
  MAGIC_LINK_TTL_MS,
  normalizeEmail,
  ok,
  safeReturnTo,
  ShowId,
  type AccessGrant,
  type Account,
  type AccountSession,
  type EpochMs,
  type EventId,
} from '@klockr/domain';
import type { Actor, CommandContext } from '../command';
import { appError, type CommandResult } from '../errors';
import type { PlatformDeps } from '../event/event-service';
import type {
  AccountRepository,
  AuditRecord,
  ClaimRepository,
  InvitationRepository,
  PlatformStaffRepository,
} from '../ports';
import { actorRef } from '../queue/mutate';

/** Dependencies of the M6 account use cases (ADR-0012). */
export interface AccountDeps extends PlatformDeps {
  readonly accounts: AccountRepository;
  readonly claims: ClaimRepository;
  /** M6: member invitations. */
  readonly invitations: InvitationRepository;
  /**
   * Public origin for links in e-mails (`KLOCKR_PUBLIC_URL`). Never derived from the request
   * Host header: a spoofed Host would send a valid login token to another domain.
   */
  readonly publicUrl: string | null;
  /**
   * V1.1 platform staff (ADR-0014). Without it no impersonation session is valid (and the
   * platform portal is unavailable).
   */
  readonly staff?: PlatformStaffRepository | undefined;
}

/** V1.1: a blocked (D4) or deleted (D5) Account cannot sign in. */
export function blockedAccountError(account?: Pick<Account, 'deletedAt'>) {
  return appError(
    'forbidden',
    account?.deletedAt != null
      ? 'This account was deleted. Contact KLOCKR support.'
      : 'This account is blocked. Contact KLOCKR support.',
  );
}

export interface MagicLinkInput {
  readonly email: string;
  readonly returnTo?: string | undefined;
}

/**
 * Ask for a magic link. The answer never reveals whether the address has an Account, nor
 * whether the per-address limit was reached (the request is silently dropped then).
 */
export async function requestMagicLink(
  input: MagicLinkInput,
  deps: AccountDeps,
): Promise<CommandResult<void>> {
  const email = normalizeEmail(input.email);
  if (!email) return appError('validation_failed', 'Enter a valid e-mail address');
  if (!deps.publicUrl) {
    return appError('not_configured', 'Login by e-mail is not configured on this server');
  }
  const now = deps.clock.now();
  const recent = await deps.accounts.countMagicLinksSince(email, now - MAGIC_LINK_EMAIL_WINDOW_MS);
  if (recent >= MAGIC_LINK_MAX_PER_EMAIL) return ok(undefined);
  // V1.1: a blocked Account gets no link (silently: the answer never reveals the block).
  const existing = await deps.accounts.findAccountByEmail(email);
  if (existing && !canAccountSignIn(existing)) return ok(undefined);

  const issued = deps.tokens.issue('magic');
  const challenge = {
    id: deps.ids.uuid(),
    email,
    returnTo: safeReturnTo(input.returnTo),
    createdAt: now,
    expiresAt: now + MAGIC_LINK_TTL_MS,
    consumedAt: null,
  };
  const link = `${deps.publicUrl.replace(/\/+$/, '')}/auth/verify#token=${issued.token}`;
  await deps.accounts.createMagicLink(challenge, issued.hash, {
    id: deps.ids.uuid(),
    to: email,
    subject: 'Sign in to KLOCKR',
    text: [
      'Use this link to sign in to KLOCKR:',
      '',
      link,
      '',
      `The link works once and expires in ${String(MAGIC_LINK_TTL_MS / 60_000)} minutes.`,
      'If you did not ask for it, you can ignore this e-mail.',
    ].join('\n'),
    createdAt: now,
  });
  return ok(undefined);
}

export interface LoggedIn {
  readonly account: Account;
  /** Secret session credential (cookie). Returned once; only its hash is persisted. */
  readonly sessionToken: string;
  readonly session: AccountSession;
  readonly returnTo: string | null;
}

/** Consume a magic link once, create the Account on first login and open a session. */
export async function verifyMagicLink(
  token: string,
  deps: AccountDeps,
): Promise<CommandResult<LoggedIn>> {
  if (deps.tokens.kindOf(token) !== 'magic') {
    return appError('expired', 'This login link is invalid or has expired');
  }
  const challenge = await deps.accounts.findMagicLinkByTokenHash(deps.tokens.hash(token));
  if (!challenge) return appError('expired', 'This login link is invalid or has expired');
  const now = deps.clock.now();
  const consumed = consumeChallenge(challenge, now);
  if (!consumed.ok) {
    return appError(
      'expired',
      consumed.error === 'challenge_used'
        ? 'This login link was already used. Ask for a new one.'
        : 'This login link has expired. Ask for a new one.',
    );
  }
  const existing = await deps.accounts.findAccountByEmail(challenge.email);
  if (existing && !canAccountSignIn(existing)) return blockedAccountError(existing);
  const issued = deps.tokens.issue('session');
  const completed = await deps.accounts.completeLogin(
    consumed.value,
    {
      id: AccountId(deps.ids.uuid()),
      email: challenge.email,
      displayName: null,
      createdAt: now,
      lastLoginAt: now,
    },
    {
      id: deps.ids.uuid(),
      createdAt: now,
      expiresAt: now + ACCOUNT_SESSION_TTL_MS,
      revokedAt: null,
    },
    issued.hash,
  );
  if (!completed.ok) {
    return appError('expired', 'This login link was already used. Ask for a new one.');
  }
  return ok({
    account: completed.value.account,
    session: completed.value.session,
    sessionToken: issued.token,
    returnTo: challenge.returnTo,
  });
}

export interface AuthenticatedAccount {
  readonly account: Account;
  readonly session: AccountSession;
  readonly actor: Actor;
  /** M6 support: the Platform Admin behind an impersonation session, else null. */
  readonly impersonator: Account | null;
}

/**
 * Resolve a session cookie. Null for unknown, malformed, revoked or expired sessions. An
 * impersonation session is only valid while its staff member still holds
 * `platform.impersonate` (V1.1: active, enrolled staff); its actor carries `impersonatedBy` so
 * every action stays attributable.
 */
export async function authenticateSession(
  token: string,
  deps: Pick<AccountDeps, 'accounts' | 'tokens' | 'clock' | 'staff'>,
): Promise<AuthenticatedAccount | null> {
  if (deps.tokens.kindOf(token) !== 'session') return null;
  const session = await deps.accounts.findSessionByTokenHash(deps.tokens.hash(token));
  if (!session || !isSessionActive(session, deps.clock.now())) return null;
  const account = await deps.accounts.findAccountById(session.accountId);
  if (!account || !canAccountSignIn(account)) return null;
  if (session.impersonatedBy) {
    const admin = await deps.accounts.findAccountById(session.impersonatedBy);
    const staff = admin ? await deps.staff?.findStaff(admin.id) : null;
    if (!admin || !canAccountSignIn(admin)) return null;
    if (!hasPlatformCapability(staff ?? null, 'platform.impersonate')) return null;
    return {
      account,
      session,
      impersonator: admin,
      actor: { kind: 'user', id: account.id, impersonatedBy: admin.id },
    };
  }
  return { account, session, impersonator: null, actor: { kind: 'user', id: account.id } };
}

export async function logout(token: string, deps: AccountDeps): Promise<void> {
  const authenticated = await authenticateSession(token, deps);
  if (authenticated) await deps.accounts.revokeSession(authenticated.session.id, deps.clock.now());
}

export interface AccountOverview {
  readonly account: Account;
  readonly scopes: Awaited<ReturnType<AccountRepository['listAccountScopes']>>;
}

export async function getAccountOverview(
  accountId: AccountId,
  deps: AccountDeps,
): Promise<CommandResult<AccountOverview>> {
  const account = await deps.accounts.findAccountById(accountId);
  if (!account) return appError('not_found', 'Account not found');
  return ok({
    account,
    scopes: await deps.accounts.listAccountScopes(accountId, deps.clock.now()),
  });
}

export interface ClaimResult {
  readonly claimed: boolean;
  readonly showIds: readonly ShowId[];
}

function ownerGrant(
  deps: AccountDeps,
  accountId: AccountId,
  scope: { readonly showId: ShowId | null; readonly eventId: EventId | null },
  now: EpochMs,
): AccessGrant {
  return {
    id: GrantId(deps.ids.uuid()),
    kind: 'member',
    showId: scope.showId,
    eventId: scope.eventId,
    boardId: null,
    label: null,
    accountId,
    role: 'owner',
    createdAt: now,
    expiresAt: null,
    revokedAt: null,
  };
}

/** Does the Account already own this Show/Event (idempotent re-claim)? */
async function ownsAlready(
  deps: AccountDeps,
  accountId: AccountId,
  match: (g: AccessGrant) => boolean,
): Promise<boolean> {
  const grants = await deps.grants.listGrantsForAccount(accountId);
  return grants.some((g) => g.revokedAt === null && g.role === 'owner' && match(g));
}

/**
 * Claim an anonymous Show for an Account. Needs BOTH the logged-in Account and a credential
 * holding `show.claim` (the anonymous owner grant of the Show, or of the Event it is in).
 */
export async function claimShow(
  showId: ShowId,
  claimer: CommandContext,
  accountId: AccountId,
  deps: AccountDeps,
): Promise<CommandResult<ClaimResult>> {
  const show = await deps.shows.getShow(showId);
  if (!show) return appError('not_found', 'Show not found');
  if (!(await deps.authorizer.can(claimer.actor, 'show.claim', { kind: 'show', id: showId }))) {
    return appError('forbidden', 'Only the anonymous owner of this Show can claim it');
  }
  const now = deps.clock.now();
  const { outcome } = claim(show, now);
  if (outcome === 'already_claimed') {
    return (await ownsAlready(deps, accountId, (g) => g.showId === showId))
      ? ok({ claimed: false, showIds: [] })
      : appError('invalid_transition', 'This Show was already claimed by another account');
  }
  const grant = ownerGrant(deps, accountId, { showId, eventId: null }, now);
  const saved = await deps.claims.claimShow(showId, now, grant, [
    claimAudit(deps, now, claimer.actor, accountId, { showId, eventId: null }, 'show', showId),
  ]);
  if (!saved.ok) return saved;
  return ok({ claimed: true, showIds: [showId] });
}

/**
 * Claim an anonymous Event; every anonymous Show placed in it is claimed with it (OPEN_QUESTIONS
 * #47). Shows already claimed (by anyone) keep their owner.
 */
export async function claimEvent(
  eventId: EventId,
  claimer: CommandContext,
  accountId: AccountId,
  deps: AccountDeps,
): Promise<CommandResult<ClaimResult>> {
  const agg = await deps.eventStore.loadEvent(eventId);
  if (!agg) return appError('not_found', 'Event not found');
  if (!(await deps.authorizer.can(claimer.actor, 'event.claim', { kind: 'event', id: eventId }))) {
    return appError('forbidden', 'Only the anonymous owner of this Event can claim it');
  }
  const now = deps.clock.now();
  if (claim(agg.event, now).outcome === 'already_claimed') {
    return (await ownsAlready(deps, accountId, (g) => g.eventId === eventId))
      ? ok({ claimed: false, showIds: [] })
      : appError('invalid_transition', 'This Event was already claimed by another account');
  }
  const shows = await Promise.all(agg.shows.map((p) => deps.shows.getShow(ShowId(p.showId))));
  const showIds = shows.flatMap((s) => (s?.ownership === 'anonymous' ? [s.id] : []));
  const grants = [
    ownerGrant(deps, accountId, { showId: null, eventId }, now),
    ...showIds.map((id) => ownerGrant(deps, accountId, { showId: id, eventId: null }, now)),
  ];
  const audit = [
    claimAudit(deps, now, claimer.actor, accountId, { showId: null, eventId }, 'event', eventId),
    ...showIds.map((id) =>
      claimAudit(deps, now, claimer.actor, accountId, { showId: id, eventId }, 'show', id),
    ),
  ];
  const saved = await deps.claims.claimEvent(eventId, now, grants, showIds, audit);
  if (!saved.ok) return saved;
  return ok({ claimed: true, showIds });
}

function claimAudit(
  deps: AccountDeps,
  at: EpochMs,
  claimer: Actor,
  accountId: AccountId,
  scope: { readonly showId: ShowId | null; readonly eventId: EventId | null },
  kind: 'show' | 'event',
  id: string,
): AuditRecord {
  return {
    id: deps.ids.uuid(),
    showId: scope.showId,
    eventId: scope.eventId,
    at,
    // The Account is the new owner; the anonymous grant proved the right to claim.
    actor: { kind: 'user', id: accountId },
    action: `${kind}.claim`,
    resource: { kind, id },
    details: { claimedWith: actorRef(claimer) },
  };
}
