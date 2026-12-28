import type { EventShowSummary } from '@klockr/contracts';
import { describe, expect, it } from 'vitest';
import { defaultDay, timelineBlocks, timelineDays } from './event-timeline';

const MIN = 60_000;
const TEN = Date.UTC(2026, 11, 28, 9); // 10:00 in Amsterdam
const TZ = 'Europe/Amsterdam';

const item = (over: Partial<EventShowSummary['agenda'][number]>) => ({
  id: 'i',
  title: 'Item',
  plannedStart: TEN,
  plannedEnd: TEN + 30 * MIN,
  projectedStart: TEN + 5 * MIN,
  projectedEnd: TEN + 35 * MIN,
  durationMs: 30 * MIN,
  state: 'upcoming' as const,
  fixedAnchor: false,
  ...over,
});
const show = (...agenda: ReturnType<typeof item>[]) => ({ agenda }) as unknown as EventShowSummary;

describe('Event timeline', () => {
  it('places items where they are projected, else where they were planned', () => {
    const blocks = timelineBlocks(
      show(item({}), item({ projectedStart: null, projectedEnd: null })),
      TEN,
    );
    expect(blocks.map((b) => [b.start - TEN, b.end - TEN])).toEqual([
      [5 * MIN, 35 * MIN],
      [0, 30 * MIN],
    ]);
  });

  it('leaves out skipped items and items without a time', () => {
    const none = { plannedStart: null, plannedEnd: null, projectedStart: null, projectedEnd: null };
    expect(timelineBlocks(show(item({ state: 'skipped' }), item(none)), TEN)).toEqual([]);
  });

  it('stretches an overrunning current item to now, and only that', () => {
    const now = TEN + 50 * MIN;
    const blocks = timelineBlocks(show(item({ state: 'current' }), item({})), now);
    expect(blocks.map((b) => b.end)).toEqual([now, TEN + 35 * MIN]);
  });

  it('knows the days in the Event timezone and opens on the right one', () => {
    const late = Date.UTC(2026, 11, 29, 23, 30); // already the 30th in Amsterdam
    const at = (t: number) =>
      item({ plannedStart: t, plannedEnd: t, projectedStart: t, projectedEnd: t });
    const days = timelineDays([show(at(late)), show(at(TEN))], TZ, TEN);
    expect(days).toEqual(['2026-12-28', '2026-12-30']);
    const DAY = 24 * 60 * MIN;
    expect(defaultDay(days, TZ, TEN)).toBe('2026-12-28');
    expect(defaultDay(days, TZ, TEN + DAY)).toBe('2026-12-30');
    expect(defaultDay(days, TZ, TEN + 9 * DAY)).toBe('2026-12-30');
    expect(defaultDay([], TZ, TEN)).toBeNull();
  });
});
