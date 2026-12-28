import type { EventId, GrantId } from '../ids';
import type { DurationMs, EpochMs } from '../time';
import { LICHTSPOOR } from './lichtspoor';

const MINUTE_MS = 60_000;
/** The start of a demo day falls on a round five minutes. */
const DAY_START_STEP_MS = 5 * MINUTE_MS;

/** How long the link of a demo works (decision 2026-12, ADR-0015). */
export const DEMO_TTL_MS: DurationMs = 14 * 24 * 60 * MINUTE_MS;
export const DEMO_DAY_MS: DurationMs = LICHTSPOOR.dayMinutes * MINUTE_MS;
export const DEMO_CUSTOMER_MAX = 80;

/**
 * The marking of a demo Event. Only an Event with this record can be opened through a demo link
 * or restarted; every other Event is refused, so a real Show can never be reset.
 */
export interface Demo {
  readonly id: string;
  readonly eventId: EventId;
  /** The Event-scoped role link the customer's demo link carries. */
  readonly grantId: GrantId;
  readonly customer: string;
  readonly createdAt: EpochMs;
  /** E-mail address of the staff member who made it. */
  readonly createdBy: string;
  readonly expiresAt: EpochMs;
  readonly dayStartsAt: EpochMs;
  /** First opening: the day is planned around that moment. Null until then. */
  readonly openedAt: EpochMs | null;
  readonly lastOpenedAt: EpochMs | null;
  /** Compare-and-set revision (+1 per restart). */
  readonly revision: number;
  /** Object ids by template key, so a restart keeps links, QR codes and Devices working. */
  readonly ids: Readonly<Record<string, string>>;
}

export function normalizeDemoCustomer(raw: string): string | null {
  const name = raw.trim().replace(/\s+/g, ' ');
  return name.length === 0 || name.length > DEMO_CUSTOMER_MAX ? null : name;
}

/** Start of a demo day that is well under way at `now` (opened 10:42 -> 09:30). */
export function demoDayStart(now: EpochMs): EpochMs {
  const start = now - LICHTSPOOR.openAtMinutes * MINUTE_MS;
  return Math.round(start / DAY_START_STEP_MS) * DAY_START_STEP_MS;
}

export const isDemoExpired = (demo: Pick<Demo, 'expiresAt'>, now: EpochMs): boolean =>
  demo.expiresAt <= now;
