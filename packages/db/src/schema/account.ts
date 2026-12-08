import { sql } from 'drizzle-orm';
import { index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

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
});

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
