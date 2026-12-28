import type { EventShowSummary } from '@klockr/contracts';

export type AgendaItem = EventShowSummary['agenda'][number];

/** An agenda item with a place on the time axis: where it is now, and where it was planned. */
export interface TimelineBlock {
  readonly item: AgendaItem;
  readonly start: number;
  readonly end: number;
}

const dayOf = (at: number, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);

/**
 * Items the server placed in time, in order. A current item that runs on past its projected end
 * reaches at least to now. Skipped items and items without any time are left out.
 */
export function timelineBlocks(show: EventShowSummary, now: number): TimelineBlock[] {
  return show.agenda.flatMap((item): TimelineBlock[] => {
    const start = item.projectedStart ?? item.plannedStart;
    const end = item.projectedEnd ?? item.plannedEnd ?? start;
    if (item.state === 'skipped' || start === null || end === null) return [];
    return [{ item, start, end: item.state === 'current' ? Math.max(end, now) : end }];
  });
}

/** The days (YYYY-MM-DD in the Event timezone) on which something starts. */
export function timelineDays(
  shows: readonly EventShowSummary[],
  timeZone: string,
  now: number,
): string[] {
  const days = shows.flatMap((s) => timelineBlocks(s, now).map((b) => dayOf(b.start, timeZone)));
  return [...new Set(days)].sort();
}

/** Today when it is an Event day, else the next Event day, else the last one. */
export function defaultDay(days: readonly string[], timeZone: string, now: number): string | null {
  const today = dayOf(now, timeZone);
  return days.find((d) => d >= today) ?? days.at(-1) ?? null;
}

export const isOnDay = (at: number, day: string, timeZone: string): boolean =>
  dayOf(at, timeZone) === day;
