'use client';

import type { EventShowSummary, EventStateSnapshot } from '@klockr/contracts';
import { classifyOffset } from '@klockr/domain';
import { formatClock, offsetChip } from '@klockr/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Chip } from '../../../../components/Chip';
import { fetchEventState } from '../../../../lib/api';
import {
  defaultDay,
  isOnDay,
  timelineBlocks,
  timelineDays,
  type TimelineBlock,
} from '../../../../lib/event-timeline';
import { usePreference, writePreference } from '../../../../lib/storage';
import { useEventRealtime } from '../../../../lib/use-realtime';
import { useServerNow } from '../../../../lib/use-server-now';
import tl from '../../../show/[showId]/master/timeline.module.css';
import styles from '../../../show/[showId]/show.module.css';
import { EventFrame } from '../event-frame';
import ev from '../event.module.css';
import own from './event-timeline.module.css';

const MIN = 60_000;
const STEP = 15 * MIN;
/** Zoom levels in px per minute. Remembered per browser, apart from the Master timeline. */
const SCALES = [2, 4, 8, 16] as const;
const SCALE_KEY = 'klockr.event.timelineScale';
/** Projections move while an item runs over, also without a change in a Show. */
const REFRESH_MS = 30_000;

/**
 * Every Room on one time axis: a lane per Show with its Primary Queue, in Room order. A view for
 * following along; nothing here changes a Show. Times come from the server's projection.
 */
export function EventTimeline({ eventId }: { readonly eventId: string }) {
  const rt = useEventRealtime(eventId);
  const now = useServerNow(rt.offsetMs, 1000);
  const { status, applyState } = rt;

  useEffect(() => {
    if (status !== 'connected') return;
    const timer = setInterval(() => {
      // A missed refresh is harmless: the last confirmed state stays on screen.
      fetchEventState(eventId).then(applyState, () => undefined);
    }, REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [eventId, status, applyState]);

  return (
    <EventFrame eventId={eventId} view="timeline" rt={rt} now={now}>
      <main className={ev.page} aria-busy={!rt.state}>
        <h1 className={ev.eventName}>Timeline</h1>
        {rt.state ? (
          <Lanes state={rt.state} now={now} />
        ) : (
          <p className={styles.muted}>Loading Event…</p>
        )}
      </main>
    </EventFrame>
  );
}

/** Once, when the day opens: bring now into view. After that the operator scrolls. */
function revealNow(marker: HTMLDivElement | null) {
  const scroller = marker?.closest<HTMLElement>('[role="region"]');
  if (marker && scroller) scroller.scrollLeft = marker.offsetLeft - scroller.clientWidth / 3;
}

interface Lane {
  readonly key: string;
  readonly room: string;
  readonly show: EventShowSummary | null;
  readonly blocks: readonly TimelineBlock[];
}

function Lanes({ state, now }: { readonly state: EventStateSnapshot; readonly now: number }) {
  const tz = state.event.timeZone;
  const stored = Number(usePreference(SCALE_KEY));
  const scaleIndex = Math.max(
    0,
    SCALES.findIndex((v) => v === (stored || 4)),
  );
  const scale = SCALES[scaleIndex] ?? 4;
  const zoom = (delta: number) => {
    const next = SCALES[scaleIndex + delta];
    if (next) writePreference(SCALE_KEY, String(next));
  };
  const days = timelineDays(state.shows, tz, now);
  const [chosen, setChosen] = useState<string | null>(null);
  const day = chosen !== null && days.includes(chosen) ? chosen : defaultDay(days, tz, now);

  if (day === null) {
    return (
      <p className={styles.muted} data-testid="event-timeline-empty">
        Nothing is planned yet. Give items a planned start in the Master of a Show, and they appear
        here.
      </p>
    );
  }

  const laneOf = (room: string, show: EventShowSummary): Lane => ({
    key: show.id,
    room,
    show,
    blocks: timelineBlocks(show, now).filter((b) => isOnDay(b.start, day, tz)),
  });
  const lanes: Lane[] = [
    ...state.rooms.flatMap((r): Lane[] => {
      const shows = state.shows.filter((s) => s.roomId === r.id);
      if (shows.length > 0) return shows.map((s) => laneOf(r.name, s));
      return r.status === 'active' ? [{ key: r.id, room: r.name, show: null, blocks: [] }] : [];
    }),
    ...state.shows.filter((s) => s.roomId === null).map((s) => laneOf('No Room', s)),
  ];

  const isToday = isOnDay(now, day, tz);
  const times = [
    ...lanes.flatMap((l) =>
      l.blocks.flatMap((b) => [b.start, b.end, b.item.plannedStart ?? b.start]),
    ),
    ...(isToday ? [now] : []),
  ];
  const origin = Math.floor(Math.min(...times) / STEP) * STEP - STEP;
  const end = Math.ceil(Math.max(...times) / STEP) * STEP + STEP;
  const x = (t: number) => ((t - origin) / MIN) * scale;
  // Labels need about 45 px.
  const every = STEP * Math.max(1, Math.ceil(45 / (15 * scale)));
  const ticks: number[] = [];
  for (let t = Math.ceil(origin / every) * every; t <= end; t += every) ticks.push(t);

  return (
    <div className={tl.wrap} data-testid="event-timeline">
      <div className={tl.toolbar}>
        {days.length > 1 && (
          <select
            className={`${styles.input} ${own.day}`}
            value={day}
            aria-label="Day"
            onChange={(e) => {
              setChosen(e.target.value);
            }}
          >
            {days.map((d) => (
              <option key={d} value={d}>
                {new Date(`${d}T12:00:00Z`).toLocaleDateString([], {
                  dateStyle: 'full',
                  timeZone: 'UTC',
                })}
              </option>
            ))}
          </select>
        )}
        <span className={styles.muted}>{tz}</span>
        <span className={styles.muted}>Zoom</span>
        <button
          type="button"
          className={`${styles.button} ${styles.small}`}
          aria-label="Zoom out"
          disabled={scaleIndex === 0}
          onClick={() => {
            zoom(-1);
          }}
        >
          −
        </button>
        <button
          type="button"
          className={`${styles.button} ${styles.small}`}
          aria-label="Zoom in"
          disabled={scaleIndex === SCALES.length - 1}
          onClick={() => {
            zoom(1);
          }}
        >
          +
        </button>
      </div>
      <div className={`${tl.lanes} ${own.lanes}`}>
        <div className={tl.laneLabels}>
          <div className={tl.axisLabel} />
          {lanes.map((l) => (
            <div key={l.key} className={`${tl.laneLabel} ${own.label}`} data-testid="room-lane">
              <span className={own.names}>
                <span className={own.room}>{l.room}</span>
                {l.show ? (
                  <Link className={own.show} href={`/show/${l.show.id}`}>
                    {l.show.title}
                  </Link>
                ) : (
                  <span className={own.show}>No Show</span>
                )}
              </span>
              {l.show && l.show.offsetMs !== null && <Offset show={l.show} at={l.show.offsetMs} />}
            </div>
          ))}
        </div>
        <div className={tl.scroll} tabIndex={0} role="region" aria-label="Timeline of all Rooms">
          <div className={tl.canvas} style={{ width: x(end) }}>
            <div className={tl.axis} aria-hidden>
              {ticks.map((t) => (
                <span key={t} className={tl.tick} style={{ left: x(t) }}>
                  {formatClock(t, tz)}
                </span>
              ))}
            </div>
            {lanes.map((l) => (
              <div key={l.key} className={tl.lane}>
                {l.show &&
                  l.blocks.map((b) => (
                    <Block key={b.item.id} block={b} showId={l.show?.id ?? ''} tz={tz} x={x} />
                  ))}
              </div>
            ))}
            {isToday && (
              <div
                ref={revealNow}
                className={tl.now}
                style={{ left: x(now) }}
                data-testid="event-timeline-now"
                aria-hidden
              />
            )}
          </div>
        </div>
      </div>
      <p className={styles.muted}>
        Dashed outline = planned · filled = projected · blue line = now · FIXED = fixed start. Each
        lane is the main Queue of a Show; choose an item to open its Operator view.
      </p>
    </div>
  );
}

function Offset({ show, at }: { readonly show: EventShowSummary; readonly at: number }) {
  const state = classifyOffset(at, show.toleranceMs, show.severeBehindMs);
  return (
    <span className={own.offset}>
      <Chip spec={offsetChip(state, at)} />
    </span>
  );
}

function Block(props: {
  readonly block: TimelineBlock;
  readonly showId: string;
  readonly tz: string;
  readonly x: (t: number) => number;
}) {
  const { block, tz, x } = props;
  const { item, start, end } = block;
  const width = Math.max(18, x(end) - x(start) - 2);
  const current = item.state === 'current';
  const label = [
    item.title,
    `${formatClock(start, tz)} – ${formatClock(end, tz)}`,
    ...(item.plannedStart !== null && item.plannedStart !== start
      ? [`planned ${formatClock(item.plannedStart, tz)}`]
      : []),
    ...(current ? ['current'] : []),
    ...(item.state === 'completed' ? ['completed'] : []),
    ...(item.fixedAnchor ? ['fixed start'] : []),
  ].join(' · ');
  return (
    <>
      {item.plannedStart !== null && item.plannedEnd !== null && (
        <div
          className={tl.planned}
          style={{
            left: x(item.plannedStart),
            width: Math.max(4, x(item.plannedEnd) - x(item.plannedStart) - 2),
          }}
          aria-hidden
        />
      )}
      <Link
        className={`${tl.block} ${own.block}`}
        href={`/show/${props.showId}`}
        style={{ left: x(start), width }}
        data-current={current}
        data-completed={item.state === 'completed'}
        data-narrow={width < 96}
        data-testid="room-block"
        title={label}
      >
        <span className={tl.blockTitle}>{item.title}</span>
        <span className={tl.blockMeta}>
          {current && 'CURRENT '}
          {item.state === 'completed' && 'DONE '}
          {item.fixedAnchor && 'FIXED '}
          {formatClock(start, tz)}
        </span>
      </Link>
    </>
  );
}
