import { index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { events } from './show';

const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date', precision: 3 });

/**
 * ADR-0015: the marking of a demo Event. Only an Event with a row here can be opened through a
 * demo link or restarted. Goes with its Event when the lifecycle cleanup purges it.
 */
export const demos = pgTable(
  'demos',
  {
    id: uuid('id').primaryKey(),
    eventId: uuid('event_id')
      .notNull()
      .unique()
      .references(() => events.id, { onDelete: 'cascade' }),
    /** The Event-scoped role link in the customer's demo link (`access_grants.id`). */
    grantId: uuid('grant_id').notNull(),
    /** Null: a visitor started it from the homepage (self-service, step 3). */
    customer: text('customer'),
    /** Step 2: where the link was mailed; erased 30 days after the demo ends. */
    customerEmail: text('customer_email'),
    /** Step 4: language of the content, `nl` or `en`. */
    language: text('language').$type<'nl' | 'en'>().notNull().default('nl'),
    createdBy: text('created_by').notNull(),
    createdAt: tstz('created_at').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    dayStartsAt: tstz('day_starts_at').notNull(),
    openedAt: tstz('opened_at'),
    lastOpenedAt: tstz('last_opened_at'),
    revision: integer('revision').notNull().default(0),
    /** Object ids by template key: a restart reuses them. */
    ids: jsonb('ids').$type<Record<string, string>>().notNull(),
  },
  (t) => [index('demos_created_idx').on(t.createdAt)],
);
