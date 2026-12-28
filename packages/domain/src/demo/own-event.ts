import type { Board } from '../board';
import type { EventAggregate, Room } from '../event';
import { BoardId, RoomId, ShowId, type EventId } from '../ids';
import type { ShowAggregate } from '../show/aggregate';
import { duplicateShow } from '../show/duplicate';
import type { EpochMs } from '../time';

/**
 * A demo as the beginning of a real Event (ADR-0015, step 4): a new, independent Event with the
 * Rooms, Shows, Queues and Boards as they are in the demo now, including what the visitor
 * changed. Every Show starts clean and idle (`duplicateShow`), and every planned time moves with
 * the start of the day. Links, Devices, locks and the demo marking stay behind.
 */
export function ownEventFromDemo(
  source: EventAggregate,
  shows: ReadonlyMap<string, ShowAggregate>,
  input: {
    /** Name, timezone and start already validated: a new Event without Rooms. */
    readonly event: EventAggregate;
    /** Start of the demo day the planned times refer to. */
    readonly dayStartsAt: EpochMs;
    readonly startsAt: EpochMs;
    readonly newId: () => string;
    readonly now: EpochMs;
  },
): { readonly event: EventAggregate; readonly shows: readonly ShowAggregate[] } {
  const { now, newId } = input;
  const eventId: EventId = input.event.event.id;
  const timeZone = input.event.event.timeZone;
  const move = (t: EpochMs | null) =>
    t === null ? null : t + (input.startsAt - input.dayStartsAt);
  const scheduleDate = new Intl.DateTimeFormat('en-CA', { timeZone }).format(input.startsAt);
  const roomIds = new Map(source.rooms.map((r) => [r.id, RoomId(newId())]));

  const copies: ShowAggregate[] = [];
  const placements = source.shows.flatMap((p) => {
    const show = shows.get(p.showId);
    if (!show) return [];
    const showId = ShowId(newId());
    const copy = duplicateShow(show, { showId, title: show.title, newId, now });
    copies.push({
      ...copy,
      showSchedule: { ...copy.showSchedule, timeZone, scheduleDate },
      queues: copy.queues.map((q) => ({
        ...q,
        items: q.items.map((i) => ({ ...i, plannedStartAt: move(i.plannedStartAt) })),
      })),
    });
    return [{ ...p, showId, roomId: p.roomId === null ? null : (roomIds.get(p.roomId) ?? null) }];
  });

  return {
    shows: copies,
    event: {
      ...input.event,
      event: { ...input.event.event, endsAt: move(source.event.endsAt) },
      rooms: source.rooms.map((r): Room => ({
        ...r,
        id: roomIds.get(r.id) ?? RoomId(newId()),
        eventId,
        createdAt: now,
        updatedAt: now,
        revision: 0,
      })),
      shows: placements,
      boards: source.boards.flatMap((b): Board[] => {
        const roomId = b.sources.kind === 'room' ? roomIds.get(b.sources.roomId) : undefined;
        if (b.sources.kind === 'room' && !roomId) return [];
        return [
          {
            ...b,
            id: BoardId(newId()),
            eventId,
            sources: roomId ? { kind: 'room', roomId } : b.sources,
            createdAt: now,
            updatedAt: now,
            revision: 0,
          },
        ];
      }),
    },
  };
}
