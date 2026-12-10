import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { events, shows } from './show';

const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date', precision: 3 });

/**
 * M6 (ADR-0012): Accounts. An Account owns Shows/Events through `member` grants in
 * `access_grants`; no workspace/team level in V1.
 */
export const accounts = pgTable('accounts', {
  id: uuid('id').primaryKey(),
  /** Normalized (trimmed, lower-case) e-mail address. */
  email: text('email').notNull().unique(),
  displayName: text('display_name'),
  createdAt: tstz('created_at').notNull(),
  lastLoginAt: tstz('last_login_at'),
  /** V1.1 slice 11b: blocked by platform staff (D4), with the stated reason. */
  blockedAt: tstz('blocked_at'),
  blockedReason: text('blocked_reason'),
  /**
   * V1.1 slice 11c: deleted by platform staff (D5) — restorable for 30 days, then purged by the
   * worker. `deletion` remembers what the deletion revoked and deleted, so a restore can undo it.
   */
  deletedAt: tstz('deleted_at'),
  deletion: jsonb('deletion').$type<{
    grantIds: string[];
    scopes: { kind: 'show' | 'event'; id: string }[];
  }>(),
});

/**
 * V1.1 slice 11b: sign-in address changes asked for by platform staff. Only the hash of the
 * confirmation token (sent to the new address) is stored; single use, 24 hours.
 */
export const accountEmailChanges = pgTable(
  'account_email_changes',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    newEmail: text('new_email').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    requestedBy: uuid('requested_by').references(() => accounts.id, { onDelete: 'set null' }),
    createdAt: tstz('created_at').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    confirmedAt: tstz('confirmed_at'),
    cancelledAt: tstz('cancelled_at'),
  },
  (t) => [index('account_email_changes_account_idx').on(t.accountId)],
);

/** Account sessions (HttpOnly cookie). Only the SHA-256 hash of the secret is stored. */
export const accountSessions = pgTable(
  'account_sessions',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: tstz('created_at').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    revokedAt: tstz('revoked_at'),
    /** M6 support: the Platform Admin acting as this Account (impersonation session). */
    impersonatedBy: uuid('impersonated_by').references(() => accounts.id, { onDelete: 'cascade' }),
  },
  (t) => [index('account_sessions_account_idx').on(t.accountId)],
);

/**
 * Short-lived, single-use magic link challenges (separate from persistent credentials).
 * Keyed by e-mail, not Account: the Account is created on the first successful login.
 */
export const magicLinkChallenges = pgTable(
  'magic_link_challenges',
  {
    id: uuid('id').primaryKey(),
    email: text('email').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    returnTo: text('return_to'),
    createdAt: tstz('created_at').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    consumedAt: tstz('consumed_at'),
  },
  (t) => [index('magic_link_challenges_email_created_idx').on(t.email, t.createdAt)],
);

/**
 * Transactional outbox for e-mail (written by the server, delivered by the worker). The body
 * is erased once delivered or given up on (after 5 attempts): a magic link body contains a
 * login secret.
 */
export const emailOutbox = pgTable(
  'email_outbox',
  {
    id: uuid('id').primaryKey(),
    recipient: text('recipient').notNull(),
    subject: text('subject').notNull(),
    body: text('body'),
    createdAt: tstz('created_at').notNull(),
    sentAt: tstz('sent_at'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: tstz('next_attempt_at').notNull(),
    lastError: text('last_error'),
  },
  (t) => [
    index('email_outbox_pending_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.sentAt} is null`),
  ],
);

/**
 * M6: member invitations to one Show XOR Event. Only the token hash is stored; accepting it signs
 * the invited address in and adds a `member` grant (compare-and-set on `accepted_at`).
 */
export const memberInvitations = pgTable(
  'member_invitations',
  {
    id: uuid('id').primaryKey(),
    showId: uuid('show_id').references(() => shows.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id').references(() => events.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    invitedBy: uuid('invited_by')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    createdAt: tstz('created_at').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    acceptedAt: tstz('accepted_at'),
    revokedAt: tstz('revoked_at'),
  },
  (t) => [
    check('member_invitations_scope_check', sql`(${t.showId} is null) <> (${t.eventId} is null)`),
    check(
      'member_invitations_role_check',
      sql`${t.role} in ('owner', 'master', 'operator', 'viewer')`,
    ),
    index('member_invitations_show_idx').on(t.showId),
    index('member_invitations_event_idx').on(t.eventId),
  ],
);

/**
 * M6 support: append-only platform audit trail (impersonation start/end, support revocations,
 * Show inspections). Kept when the admin Account is deleted (e-mail is copied).
 */
export const platformAuditEvents = pgTable(
  'platform_audit_events',
  {
    id: uuid('id').primaryKey(),
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    at: tstz('at').notNull(),
    adminAccountId: uuid('admin_account_id').references(() => accounts.id, {
      onDelete: 'set null',
    }),
    adminEmail: text('admin_email').notNull(),
    action: text('action').notNull(),
    targetKind: text('target_kind').notNull(),
    targetId: text('target_id').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull(),
  },
  (t) => [
    index('platform_audit_events_at_idx').on(t.at),
    // V1.1: audit per target (account detail).
    index('platform_audit_events_target_idx').on(t.targetKind, t.targetId),
    // V1.1 slice 11d: audit search by action and by staff member.
    index('platform_audit_events_action_idx').on(t.action),
    index('platform_audit_events_admin_idx').on(t.adminAccountId),
  ],
);

/**
 * V1.1 (ADR-0014): platform staff. One row per staff member (an Account). TOTP secrets are
 * sealed with KLOCKR_SECRET_KEY by the server; recovery codes are stored as hashes only.
 */
export const platformStaff = pgTable(
  'platform_staff',
  {
    accountId: uuid('account_id')
      .primaryKey()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    status: text('status').notNull(),
    totpSecret: text('totp_secret'),
    totpPendingSecret: text('totp_pending_secret'),
    totpEnrolledAt: tstz('totp_enrolled_at'),
    totpLastStep: bigint('totp_last_step', { mode: 'number' }),
    recoveryCodeHashes: jsonb('recovery_code_hashes').$type<string[]>().notNull().default([]),
    /** V1.1 slice 11f: wrong second-factor codes in a row, and the end of the lock after five. */
    codeFailures: integer('code_failures').notNull().default(0),
    codeLockedUntil: tstz('code_locked_until'),
    addedBy: uuid('added_by').references(() => accounts.id, { onDelete: 'set null' }),
    createdAt: tstz('created_at').notNull(),
    updatedAt: tstz('updated_at').notNull(),
    lastSignInAt: tstz('last_sign_in_at'),
  },
  (t) => [
    check('platform_staff_role_check', sql`${t.role} in ('support', 'admin', 'owner')`),
    check('platform_staff_status_check', sql`${t.status} in ('invited', 'active', 'suspended')`),
  ],
);

/**
 * V1.1: platform sessions (second-factor sign-in to /platform), bound to the Account session of
 * the same browser. Only the SHA-256 hash of the secret is stored.
 */
export const platformSessions = pgTable(
  'platform_sessions',
  {
    id: uuid('id').primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    accountSessionId: uuid('account_session_id')
      .notNull()
      .references(() => accountSessions.id, { onDelete: 'cascade' }),
    createdAt: tstz('created_at').notNull(),
    lastUsedAt: tstz('last_used_at').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    stepUpAt: tstz('step_up_at').notNull(),
    revokedAt: tstz('revoked_at'),
  },
  (t) => [index('platform_sessions_account_idx').on(t.accountId)],
);
