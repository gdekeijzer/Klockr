import { presetDefaults, type Board, type BoardSources } from '../board';
import type { EventAggregate, Room } from '../event';
import type { EventId } from '../ids';
import { BoardId, QueueId, QueueItemId, RoomId, ShowId } from '../ids';
import type { QueueItem } from '../queue';
import type { Relation } from '../relation';
import { DEFAULT_SHOW_SCHEDULE } from '../schedule/settings';
import type { QueueState, ShowAggregate } from '../show/aggregate';
import type { EpochMs } from '../time';
import { DEFAULT_TIMER_THRESHOLDS, type TimerState } from '../timer';
import { demoTemplate, type DemoLanguage } from './demo';
import { LICHTSPOOR, type DemoBoard, type DemoItem, type DemoShow } from './lichtspoor';

const MINUTE_MS = 60_000;

/** Object id for a template key; the caller remembers ids so a restart reuses them. */
export type DemoIds = (key: string) => string;

/** Template keys of everything that belongs to one Show start with this. */
export const demoShowPrefix = (showKey: string): string => `show/${showKey}`;
export const demoBoardKey = (showKey: string | null, boardKey: string): string =>
  showKey === null ? `event/board/${boardKey}` : `${demoShowPrefix(showKey)}/board/${boardKey}`;

export interface BuiltDemo {
  readonly event: EventAggregate;
  /** One per template Show, in template order, with its template key. */
  readonly shows: readonly { readonly key: string; readonly show: ShowAggregate }[];
}

/**
 * The complete demo Event around a day that starts at `dayStart`: planned times, what already
 * happened, running timers, relations and Boards. Pure and deterministic; revisions start at 0.
 */
export function buildDemo(
  eventId: EventId,
  dayStart: EpochMs,
  now: EpochMs,
  ids: DemoIds,
  language: DemoLanguage,
): BuiltDemo {
  const t = demoTemplate(language);
  const roomId = (key: string) => RoomId(ids(`room/${key}`));
  const rooms = t.rooms.map((r, position): Room => ({
    id: roomId(r.key),
    eventId,
    name: r.name,
    description: r.description,
    position,
    status: 'active',
    createdAt: now,
    updatedAt: now,
    revision: 0,
  }));
  const shows = t.shows.map((s) => ({ key: s.key, show: buildShow(s, dayStart, now, ids) }));
  return {
    shows,
    event: {
      event: {
        id: eventId,
        name: t.name,
        description: t.description,
        startsAt: dayStart,
        endsAt: dayStart + t.dayMinutes * MINUTE_MS,
        timeZone: t.timeZone,
        status: 'active',
        ownership: 'anonymous',
        claimedAt: null,
        createdAt: now,
        updatedAt: now,
        revision: 0,
      },
      rooms,
      shows: t.shows.map((s) => ({
        showId: ShowId(ids(demoShowPrefix(s.key))),
        roomId: roomId(s.room),
        position: 0,
      })),
      boards: t.eventBoards.map((b) =>
        buildBoard(b, now, {
          id: BoardId(ids(demoBoardKey(null, b.key))),
          showId: null,
          eventId,
          sources: b.room ? { kind: 'room', roomId: roomId(b.room) } : { kind: 'event' },
        }),
      ),
      locks: [],
      revision: 0,
    },
  };
}

function buildBoard(
  b: DemoBoard,
  now: EpochMs,
  owner: Pick<Board, 'id' | 'showId' | 'eventId' | 'sources'>,
): Board {
  const defaults = presetDefaults(b.preset);
  const wanted = b.components;
  const components = wanted
    ? [
        ...wanted.map((w) => ({
          kind: w.kind,
          enabled: true,
          size: 'medium' as const,
          upcoming: w.upcoming,
        })),
        ...defaults.components
          .filter((c) => !wanted.some((w) => w.kind === c.kind))
          .map((c) => ({ ...c, enabled: false })),
      ]
    : defaults.components;
  return {
    ...owner,
    name: b.name,
    preset: b.preset,
    audience: defaults.audience,
    components,
    presentation: defaults.presentation,
    createdAt: now,
    updatedAt: now,
    revision: 0,
  };
}

function buildTimer(item: DemoItem, at: (minutes: number) => EpochMs): TimerState | null {
  if (item.length === 0) return null;
  const { actual } = item;
  return {
    mode: 'countdown',
    status: actual ? (actual.end === undefined ? 'running' : 'stopped') : 'idle',
    durationMs: item.length * MINUTE_MS,
    adjustmentMs: 0,
    startedAt: actual ? at(actual.start) : null,
    pausedAt: null,
    pausedTotalMs: 0,
    stoppedAt: actual?.end === undefined ? null : at(actual.end),
    revision: 0,
  };
}

function buildShow(s: DemoShow, dayStart: EpochMs, now: EpochMs, ids: DemoIds): ShowAggregate {
  const at = (minutes: number): EpochMs => dayStart + minutes * MINUTE_MS;
  const prefix = demoShowPrefix(s.key);
  const showId = ShowId(ids(prefix));
  const queueId = (key: string) => QueueId(ids(`${prefix}/queue/${key}`));
  const itemId = (queue: string, key: string) =>
    QueueItemId(ids(`${prefix}/queue/${queue}/${key}`));
  const primary = s.queues[0]?.key ?? 'program';

  const queues = s.queues.map((q, position): QueueState => {
    const items = q.items.map((i, index): QueueItem => ({
      id: itemId(q.key, i.key),
      queueId: queueId(q.key),
      groupId: null,
      title: i.title,
      subtitle: i.subtitle ?? null,
      notes: i.notes ?? null,
      tags: [...(i.tags ?? [])],
      position: index,
      active: true,
      completedAt: i.actual?.end === undefined ? null : at(i.actual.end),
      startMode: 'manual',
      warning: null,
      visibility: q.visibility,
      notesAudiences: [],
      timer: buildTimer(i, at),
      plannedStartAt: at(i.at),
      plannedDurationMs: i.length === 0 ? 0 : null,
      fixedAnchor: i.fixed ?? false,
      actualStartAt: i.actual ? at(i.actual.start) : null,
      actualEndAt: i.actual?.end === undefined ? null : at(i.actual.end),
      createdAt: now,
      updatedAt: now,
      revision: 0,
    }));
    const current = q.items.find((i) => i.actual && i.actual.end === undefined);
    return {
      queue: {
        id: queueId(q.key),
        showId,
        name: q.name,
        discipline: q.discipline,
        position,
        currentItemId: current ? itemId(q.key, current.key) : null,
        warning: null,
        timingMode: null,
        revision: 0,
      },
      groups: [],
      items,
    };
  });

  const relations = s.queues.flatMap((q) =>
    q.items.flatMap((i): Relation[] =>
      i.follows
        ? [
            {
              id: ids(`${prefix}/relation/${q.key}/${i.key}`),
              sourceItemId: itemId(primary, i.follows.key),
              targetItemId: itemId(q.key, i.key),
              offsetMs: i.follows.offset * MINUTE_MS,
              preserveOffset: true,
              active: true,
              createdAt: now,
              updatedAt: now,
              revision: 0,
            },
          ]
        : [],
    ),
  );

  return {
    showId,
    title: s.title,
    revision: 0,
    primaryQueueId: queueId(primary),
    showWarning: DEFAULT_TIMER_THRESHOLDS,
    showSchedule: {
      ...DEFAULT_SHOW_SCHEDULE,
      timeZone: LICHTSPOOR.timeZone,
      scheduleDate: new Intl.DateTimeFormat('en-CA', { timeZone: LICHTSPOOR.timeZone }).format(
        dayStart,
      ),
    },
    queues,
    locks: [],
    unlockRequests: [],
    relations,
    suggestions: [],
    boards: s.boards.map((b) => {
      const defaults = presetDefaults(b.preset);
      const sources: BoardSources = b.queues
        ? { kind: 'selected', queueIds: b.queues.map(queueId) }
        : defaults.sources;
      return buildBoard(b, now, {
        id: BoardId(ids(demoBoardKey(s.key, b.key))),
        showId,
        eventId: null,
        sources,
      });
    }),
    messages: [],
  };
}

/** Revision after `prev` for the same object, or the fresh one when it did not exist (any more). */
function after<T extends { readonly revision: number }>(prev: T | undefined, fresh: T): T {
  return prev ? { ...fresh, revision: prev.revision + 1 } : fresh;
}

/**
 * Put a Show back to its freshly built state, in place: same ids, every revision one higher than
 * what clients have already seen, so a restart is never mistaken for a stale update. Everything
 * the visitor added (Queues, items, Boards, locks, messages) is absent from the result.
 */
export function restartShow(
  prev: ShowAggregate,
  fresh: ShowAggregate,
  now: EpochMs,
): ShowAggregate {
  const prevQueues = new Map(prev.queues.map((q) => [q.queue.id, q.queue]));
  const prevItems = new Map(prev.queues.flatMap((q) => q.items.map((i) => [i.id, i] as const)));
  const prevRelations = new Map(prev.relations.map((r) => [r.id, r]));
  const prevBoards = new Map(prev.boards.map((b) => [b.id, b]));
  return {
    ...fresh,
    revision: prev.revision + 1,
    queues: fresh.queues.map((q) => ({
      ...q,
      queue: after(prevQueues.get(q.queue.id), q.queue),
      items: q.items.map((i) => {
        const before = prevItems.get(i.id);
        const item = after(before, i);
        return i.timer && before?.timer ? { ...item, timer: after(before.timer, i.timer) } : item;
      }),
    })),
    relations: fresh.relations.map((r) => after(prevRelations.get(r.id), r)),
    boards: fresh.boards.map((b) => after(prevBoards.get(b.id), b)),
    messages: prev.messages.map((m) => ({ ...m, clearedAt: m.clearedAt ?? now })),
  };
}

/** The same for the Event structure. Shows that are not part of the demo leave the Event. */
export function restartEvent(prev: EventAggregate, fresh: EventAggregate): EventAggregate {
  const prevRooms = new Map(prev.rooms.map((r) => [r.id, r]));
  const prevBoards = new Map(prev.boards.map((b) => [b.id, b]));
  return {
    ...fresh,
    revision: prev.revision + 1,
    event: { ...after(prev.event, fresh.event), createdAt: prev.event.createdAt },
    rooms: fresh.rooms.map((r) => after(prevRooms.get(r.id), r)),
    boards: fresh.boards.map((b) => after(prevBoards.get(b.id), b)),
  };
}
