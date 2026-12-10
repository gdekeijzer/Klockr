import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

/**
 * Infrastructure-only table that proves the migration toolchain in M0.
 * Product tables (Show, Queue, Queue Item, ...) are introduced by the milestone that needs them.
 */
export const systemMeta = pgTable('system_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

/**
 * M7 observability: the worker's heartbeat (one row per worker name; V1 runs one worker),
 * upserted after every job cycle and read by the platform System panel.
 */
export const workerHeartbeats = pgTable('worker_heartbeats', {
  name: text('name').primaryKey(),
  version: text('version').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true, mode: 'date', precision: 3 }).notNull(),
  beatAt: timestamp('beat_at', { withTimezone: true, mode: 'date', precision: 3 }).notNull(),
  lastCycle: jsonb('last_cycle')
    .$type<readonly { name: string; ok: boolean; durationMs: number }[]>()
    .notNull(),
  /** V1.1 slice 11e: the worker's MAIL_TRANSPORT (smtp/log/disabled), for the System warnings. */
  mailTransport: text('mail_transport'),
});

/**
 * V1.1 slice 11d (§5.6): one random salt per UTC day for hashing client addresses. Deleted by
 * the worker once the day is over, after which that day's hashes match no address any more.
 */
export const abuseSalts = pgTable('abuse_salts', {
  day: text('day').primaryKey(),
  salt: text('salt').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date', precision: 3 })
    .notNull()
    .defaultNow(),
});

/** V1.1 slice 11d: day counters per hashed client and kind; kept 14 days by the worker. */
export const abuseCounters = pgTable(
  'abuse_counters',
  {
    day: text('day').notNull(),
    clientHash: text('client_hash').notNull(),
    kind: text('kind').notNull(),
    count: integer('count').notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.clientHash, t.kind] })],
);

/**
 * V1.1 slice 11e (§5.9): the operational switches, one row per key (`maintenance`,
 * `anonymous_creation`). Value shapes are owned by the store; every change is audited.
 */
export const platformSettings = pgTable('platform_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date', precision: 3 }).notNull(),
});

/**
 * V1.1 slice 11e (§5.8): the last result per kind (`backup`, `restore_test`), written by the
 * backup service with psql after every run. Read-only for the application.
 */
export const backupStatus = pgTable('backup_status', {
  kind: text('kind').primaryKey(),
  lastRunAt: timestamp('last_run_at', { withTimezone: true, mode: 'date', precision: 3 }).notNull(),
  lastOk: boolean('last_ok').notNull(),
  lastSuccessAt: timestamp('last_success_at', { withTimezone: true, mode: 'date', precision: 3 }),
  file: text('file'),
  sizeBytes: bigint('size_bytes', { mode: 'number' }),
  detail: text('detail'),
});
