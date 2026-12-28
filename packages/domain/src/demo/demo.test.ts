import { describe, expect, it } from 'vitest';
import { validateBoard } from '../board';
import { EventId } from '../ids';
import { calculateShowSchedule } from '../schedule';
import { deriveTimer } from '../timer';
import { buildDemo, restartEvent, restartShow } from './build';
import { demoBoardIds, demoDayStart, isDemoResetDue, normalizeDemoCustomer } from './demo';

const MIN = 60_000;
const OPENED = Date.UTC(2026, 11, 28, 9, 42, 18); // 10:42:18 in Amsterdam

function ids() {
  const known = new Map<string, string>();
  return (key: string) => {
    const id =
      known.get(key) ?? `00000000-0000-4000-8000-${String(known.size + 1).padStart(12, '0')}`;
    known.set(key, id);
    return id;
  };
}
const EVENT = EventId('00000000-0000-4000-9000-000000000001');
const build = (now = OPENED, idFor = ids()) => buildDemo(EVENT, demoDayStart(now), now, idFor);

describe('demo day', () => {
  it('starts on a round five minutes, about 72 minutes before it is opened', () => {
    expect(new Date(demoDayStart(OPENED)).toISOString()).toBe('2026-12-28T08:30:00.000Z');
    for (let m = 0; m < 60; m++) {
      const now = OPENED + m * MIN;
      const start = demoDayStart(now);
      expect(start % (5 * MIN)).toBe(0);
      expect(Math.abs(now - start - 72 * MIN)).toBeLessThanOrEqual(2.5 * MIN);
    }
  });

  it('always opens with a running, not yet finished item in every room', () => {
    for (let m = 0; m < 10; m++) {
      const now = OPENED + m * 37_000;
      for (const { show } of build(now).shows) {
        const program = show.queues[0];
        const current = program?.items.find((i) => i.id === program.queue.currentItemId);
        if (!current?.timer) throw new Error('no current timer');
        expect(current.timer.status).toBe('running');
        expect(deriveTimer(current.timer, now).remainingMs).toBeGreaterThan(0);
      }
    }
  });

  it('shows the keynote three minutes behind and every Board valid', () => {
    const { event, shows } = build();
    const main = shows[0]?.show;
    if (!main) throw new Error('no main show');
    const schedule = calculateShowSchedule(main, OPENED);
    expect(schedule.queues.get(main.primaryQueueId)?.showOffsetMs).toBe(3 * MIN);
    expect(schedule.relations.filter((r) => r.conflict)).toEqual([]);
    for (const { show } of shows) {
      for (const b of show.boards) {
        expect(
          validateBoard(
            b,
            show.queues.map((q) => q.queue.id),
          ).ok,
        ).toBe(true);
      }
    }
    for (const b of event.boards) {
      expect(
        validateBoard(
          b,
          [],
          event.rooms.map((r) => r.id),
        ).ok,
      ).toBe(true);
    }
  });

  it('keeps crew cues away from public Boards', () => {
    const main = build().shows[0]?.show;
    for (const q of main?.queues.slice(1) ?? []) {
      for (const i of q.items) expect(i.visibility).not.toContain('public');
    }
  });

  it('uses unique ids', () => {
    const { shows } = build();
    const all = shows.flatMap(({ show }) => [
      show.showId,
      ...show.queues.flatMap((q) => [q.queue.id, ...q.items.map((i) => i.id)]),
      ...show.boards.map((b) => b.id),
      ...show.relations.map((r) => r.id),
    ]);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('restart', () => {
  it('keeps ids, raises every revision and drops what the visitor added', () => {
    const idFor = ids();
    const first = build(OPENED, idFor);
    const later = OPENED + 26 * 60 * MIN;
    const second = build(later, idFor);
    const prev = first.shows[0]?.show;
    const fresh = second.shows[0]?.show;
    const item = prev?.queues[0]?.items[2];
    if (!prev || !fresh || !item) throw new Error('incomplete template');
    const queue = prev.queues[0];
    if (!queue) throw new Error('no queue');
    const edited = {
      ...prev,
      revision: 7,
      queues: [
        {
          ...queue,
          items: [
            ...queue.items.slice(1).map((i) => ({ ...i, title: 'Edited', revision: 4 })),
            { ...item, id: 'extra' as typeof item.id },
          ],
        },
      ],
    };
    const next = restartShow(edited, fresh, later);
    expect(next.revision).toBe(8);
    expect(next.queues).toHaveLength(4);
    expect(next.queues[0]?.items.map((i) => i.id)).toEqual(queue.items.map((i) => i.id));
    expect(next.queues[0]?.items[2]).toMatchObject({ title: item.title, revision: 5 });
    expect(next.queues[0]?.items[2]?.timer?.revision).toBe(1);
    expect(next.boards.map((b) => b.id)).toEqual(prev.boards.map((b) => b.id));
  });

  it('puts the Event back: rooms, placement and Boards', () => {
    const idFor = ids();
    const first = build(OPENED, idFor).event;
    const next = restartEvent(
      { ...first, revision: 3, rooms: first.rooms.slice(1), shows: [], boards: [] },
      build(OPENED + MIN, idFor).event,
    );
    expect(next.revision).toBe(4);
    expect(next.rooms.map((r) => r.id)).toEqual(first.rooms.map((r) => r.id));
    expect(next.shows).toEqual(first.shows);
    expect(next.boards).toHaveLength(2);
  });
});

it('knows its Boards from the ids', () => {
  const known: Record<string, string> = {};
  const next = ids();
  const built = build(OPENED, (key) => (known[key] ??= next(key)));
  const boards = [...built.shows.flatMap((s) => s.show.boards), ...built.event.boards];
  expect(demoBoardIds({ ids: known }).sort()).toEqual(boards.map((b) => b.id).sort());
});

it('begins again at the first opening and 48 hours after the last start', () => {
  const dayStartsAt = demoDayStart(OPENED);
  const HOURS = 60 * MIN;
  expect(isDemoResetDue({ openedAt: null, dayStartsAt }, OPENED)).toBe(true);
  expect(isDemoResetDue({ openedAt: OPENED, dayStartsAt }, OPENED + 47 * HOURS)).toBe(false);
  expect(isDemoResetDue({ openedAt: OPENED, dayStartsAt }, OPENED + 48 * HOURS)).toBe(true);
});

it('normalizes the customer name', () => {
  expect(normalizeDemoCustomer('  Theater   De Kade ')).toBe('Theater De Kade');
  expect(normalizeDemoCustomer('   ')).toBeNull();
  expect(normalizeDemoCustomer('x'.repeat(81))).toBeNull();
});
