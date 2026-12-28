'use client';

import type { DemoState } from '@klockr/contracts';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { renderSVG } from 'uqr';
import { BoardView } from '../../../components/board/BoardView';
import { Logo } from '../../../components/brand/Logo';
import { AccessNotice } from '../../../components/chrome/AppHeader';
import { OwnEvent } from '../../../components/demo/OwnEvent';
import { RestartDemo } from '../../../components/demo/RestartDemo';
import { ApiError, fetchDemo } from '../../../lib/api';
import { useBoardRealtime } from '../../../lib/use-realtime';
import { useServerNow } from '../../../lib/use-server-now';
import styles from './demo-stage.module.css';

/** What each screen is for, by template key. */
const PLACES: Readonly<Record<string, { title: string; text: string }>> = {
  speaker: { title: 'Speaker', text: 'What the speaker sees: the time left, large and calm.' },
  foh: { title: 'Front of house', text: 'Every queue side by side, for sound, light and video.' },
  backstage: { title: 'Backstage', text: 'Who is on, who is next, and what the crew prepares.' },
  'room-sign': { title: 'Room sign', text: 'The programme of one room, next to its door.' },
  hall: { title: 'Entrance hall', text: 'What is on now in all four rooms, for visitors.' },
};

/**
 * ADR-0015: the start page of a demo — every place someone can stand during the show, as live
 * previews to open here or, by QR code, on a phone.
 */
export function DemoStage({ eventId }: { readonly eventId: string }) {
  const [demo, setDemo] = useState<DemoState | null>(null);
  const [failed, setFailed] = useState<'closed' | 'offline' | null>(null);
  const now = useServerNow(0);

  useEffect(() => {
    fetchDemo(eventId).then(setDemo, (e: unknown) => {
      setFailed(
        e instanceof ApiError && [401, 403, 404, 410].includes(e.status) ? 'closed' : 'offline',
      );
    });
  }, [eventId]);

  if (failed === 'offline') {
    return (
      <AccessNotice title="Could not load the demo" testId="demo-offline">
        The KLOCKR server did not answer. Check your connection and reload this page.
      </AccessNotice>
    );
  }
  if (failed) {
    return (
      <AccessNotice title="This demo is not open in this browser" testId="demo-closed">
        Open it with the link you received. If that link has expired, ask for a new one.
      </AccessNotice>
    );
  }
  if (!demo) return <main className={styles.page} aria-busy />;

  const clock = (ms: number) =>
    new Date(ms).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: demo.timeZone,
    });
  const over = now > demo.dayEndsAt;

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <Logo height={22} />
        <span data-testid="demo-context">
          <strong>{demo.name}</strong> ·{' '}
          {demo.customer === null ? 'Your demo' : `Demo for ${demo.customer}`}
        </span>
        <span className={styles.restart}>
          <RestartDemo eventId={eventId} onRestarted={setDemo} />
        </span>
      </header>
      <div>
        <h1 className={styles.title}>Where do you want to stand?</h1>
        <p className={styles.lead}>Open two of these side by side, or scan one with your phone.</p>
        <p className={over ? styles.over : styles.muted} data-testid="demo-day">
          {over
            ? 'This demo day is over. Start the day again to see it running.'
            : `The demo day runs from ${clock(demo.dayStartsAt)} to ${clock(demo.dayEndsAt)}.`}
        </p>
      </div>
      <ul className={styles.tiles}>
        <li className={styles.operator}>
          <h2 className={styles.tileTitle}>Operator</h2>
          <p className={styles.tileText}>Run the main stage: start, pause, adjust, next.</p>
          <p className={styles.tileText}>
            Everything you do here shows on the other screens at once. Nothing starts by itself: the
            operator decides.
          </p>
          <span className={styles.actions}>
            <a
              className={styles.primary}
              href={`/show/${demo.mainShowId}`}
              target="_blank"
              rel="noreferrer"
              data-testid="demo-open-operator"
            >
              Open Operator
            </a>
          </span>
        </li>
        {demo.boards.map((b) => (
          <BoardTile key={b.key} board={b} />
        ))}
      </ul>
      <section className={styles.plan} aria-labelledby="demo-plan">
        <h2 id="demo-plan" className={styles.tileTitle}>
          Plan the day yourself
        </h2>
        <p className={styles.tileText}>
          Change times, speakers, rooms and screens. This is your own copy.
        </p>
        <span className={styles.actions}>
          <Link className={styles.secondary} href={`/show/${demo.mainShowId}/master`}>
            Open Master
          </Link>
          <Link className={styles.secondary} href={`/event/${eventId}`}>
            Open Event Dashboard
          </Link>
          <Link className={styles.secondary} href={`/event/${eventId}/timeline`}>
            Open timeline of all rooms
          </Link>
        </span>
      </section>
      <section className={styles.plan} aria-labelledby="demo-own">
        <h2 id="demo-own" className={styles.tileTitle}>
          Start your own Event from this demo
        </h2>
        <p className={styles.tileText}>
          You get a copy with these rooms, sessions and Boards, including your changes, on a day you
          choose. No timer runs in it, and it does not end with the demo. This browser keeps it for
          7 days; sign in to keep it for good.
        </p>
        <OwnEvent eventId={eventId} />
      </section>
      <p className={styles.muted}>
        All names in this demo are fictional.{' '}
        {demo.customer === null
          ? `This demo is yours, in this browser, until ${new Date(demo.expiresAt).toLocaleString([], { dateStyle: 'long', timeStyle: 'short' })}. After that it is gone.`
          : `Your changes stay for 48 hours; open your link after that, and the day starts again. The link works until ${new Date(demo.expiresAt).toLocaleDateString([], { dateStyle: 'long' })}.`}
      </p>
    </main>
  );
}

function BoardTile({ board }: { readonly board: DemoState['boards'][number] }) {
  const rt = useBoardRealtime(board.token);
  const now = useServerNow(rt.offsetMs);
  const [qr, setQr] = useState(false);
  const place = PLACES[board.key] ?? { title: board.name, text: '' };
  const path = `/b/${board.token}`;
  return (
    <li className={styles.tile} data-testid={`demo-tile-${board.key}`}>
      <Preview>
        {rt.board && (
          <BoardView
            board={rt.board}
            timers={rt.timers}
            now={now}
            reconnecting={rt.status !== 'connected'}
          />
        )}
      </Preview>
      <h2 className={styles.tileTitle}>{place.title}</h2>
      <p className={styles.tileText}>{place.text}</p>
      <span className={styles.actions}>
        <a
          className={styles.primary}
          href={path}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open ${place.title}`}
        >
          Open
        </a>
        <button
          type="button"
          className={styles.secondary}
          aria-expanded={qr}
          aria-label={`${qr ? 'Hide' : 'Show'} QR code for ${place.title}`}
          onClick={() => {
            setQr((v) => !v);
          }}
        >
          {qr ? 'Hide QR code' : 'Show QR code'}
        </button>
      </span>
      {qr && <QrCode path={path} label={`QR code for ${place.title}`} />}
    </li>
  );
}

/** Scales the 1600×900 Board into the tile. Decorative: the tile's text says what it is. */
function Preview({ children }: { readonly children: React.ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.2);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      setScale(el.clientWidth / 1600);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <div className={styles.frame} ref={frame} aria-hidden inert>
      <div className={styles.inner} style={{ transform: `scale(${String(scale)})` }}>
        {children}
      </div>
    </div>
  );
}

function QrCode({ path, label }: { readonly path: string; readonly label: string }) {
  // Encoded in the browser: the link (a read-only Board secret) goes to no other service.
  const src = useMemo(() => {
    const svg = renderSVG(`${window.location.origin}${path}`, { border: 2 });
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }, [path]);
  // eslint-disable-next-line @next/next/no-img-element -- generated data URL, nothing to optimize
  return <img className={styles.qr} src={src} alt={label} width={220} height={220} />;
}
