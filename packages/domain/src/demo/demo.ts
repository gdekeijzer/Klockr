import { BoardId, type EventId, type GrantId } from '../ids';
import type { DurationMs, EpochMs } from '../time';
import { inEnglish } from './english';
import { LICHTSPOOR, type DemoTemplate } from './lichtspoor';

const MINUTE_MS = 60_000;
/** The start of a demo day falls on a round five minutes. */
const DAY_START_STEP_MS = 5 * MINUTE_MS;

/** How long the link of a demo works (decision 2026-12, ADR-0015). */
export const DEMO_TTL_MS: DurationMs = 14 * 24 * 60 * MINUTE_MS;
export const DEMO_DAY_MS: DurationMs = LICHTSPOOR.dayMinutes * MINUTE_MS;
/** A demo that was started this long ago begins again at the next opening (ADR-0015, step 2). */
export const DEMO_RESET_MS: DurationMs = 48 * 60 * MINUTE_MS;
/** A demo a visitor started from the homepage lives once this long (ADR-0015, step 3). */
export const SELF_SERVICE_DEMO_TTL_MS: DurationMs = 48 * 60 * MINUTE_MS;
/** Self-service demos that may live at the same time. */
export const SELF_SERVICE_DEMO_LIMIT = 50;
/** New self-service demos per client address per 24 hours. */
export const SELF_SERVICE_DEMOS_PER_CLIENT = 5;
export const DEMO_CUSTOMER_MAX = 80;

/** Language of the content of a demo. The interface of KLOCKR stays English. */
export type DemoLanguage = 'nl' | 'en';

const TEMPLATES: Readonly<Record<DemoLanguage, DemoTemplate>> = {
  nl: LICHTSPOOR,
  en: inEnglish(LICHTSPOOR),
};
/** The same show in each language: keys, times and people do not differ. */
export const demoTemplate = (language: DemoLanguage): DemoTemplate => TEMPLATES[language];

/**
 * The marking of a demo Event. Only an Event with this record can be opened through a demo link
 * or restarted; every other Event is refused, so a real Show can never be reset.
 */
export interface Demo {
  readonly id: string;
  readonly eventId: EventId;
  /** The Event-scoped role link the customer's demo link carries. */
  readonly grantId: GrantId;
  /** Null for a demo a visitor started without staff (self-service). */
  readonly customer: string | null;
  readonly language: DemoLanguage;
  /** Where staff mailed the link. Erased 30 days after the demo ends. */
  readonly customerEmail: string | null;
  readonly createdAt: EpochMs;
  /** E-mail address of the staff member who made it, or `self-service`. */
  readonly createdBy: string;
  readonly expiresAt: EpochMs;
  readonly dayStartsAt: EpochMs;
  /** First opening: the day is planned around that moment. Null until then. */
  readonly openedAt: EpochMs | null;
  readonly lastOpenedAt: EpochMs | null;
  /** Compare-and-set revision (+1 per restart, extension or new link). */
  readonly revision: number;
  /** Object ids by template key, so a restart keeps links, QR codes and Devices working. */
  readonly ids: Readonly<Record<string, string>>;
}

/** Label of the Board shares behind the QR codes of a demo. */
export const DEMO_SHARE_LABEL = 'Demo';

/** The Boards of the template (their ids live under `…/board/{key}`), not the visitor's own. */
export const demoBoardIds = (demo: Pick<Demo, 'ids'>): BoardId[] =>
  Object.entries(demo.ids).flatMap(([key, id]) =>
    /\/board\/[^/]+$/.test(key) ? [BoardId(id)] : [],
  );

export function normalizeDemoCustomer(raw: string): string | null {
  const name = raw.trim().replace(/\s+/g, ' ');
  return name.length === 0 || name.length > DEMO_CUSTOMER_MAX ? null : name;
}

/** Start of a demo day that is well under way at `now` (opened 10:42 -> 09:30). */
export function demoDayStart(now: EpochMs): EpochMs {
  const start = now - LICHTSPOOR.openAtMinutes * MINUTE_MS;
  return Math.round(start / DAY_START_STEP_MS) * DAY_START_STEP_MS;
}

/**
 * Whether opening the link plans the day anew: at the first opening, and once 48 hours have
 * passed since the day was last started. Only an opening does this, never a running screen.
 */
export const isDemoResetDue = (
  demo: Pick<Demo, 'openedAt' | 'dayStartsAt'>,
  now: EpochMs,
): boolean => demo.openedAt === null || demoDayStart(now) - demo.dayStartsAt >= DEMO_RESET_MS;

export const isDemoExpired = (demo: Pick<Demo, 'expiresAt'>, now: EpochMs): boolean =>
  demo.expiresAt <= now;
