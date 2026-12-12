'use client';

import type { BoardStateSnapshot } from '@klockr/contracts';
import { useEffect, useState } from 'react';
import { BoardView } from '../../../../../components/board/BoardView';
import { ApiError, fetchBoardPreview } from '../../../../../lib/api';
import { usePointerActivity, useWakeLock } from '../../../../../lib/board-display';
import { useShowRealtime } from '../../../../../lib/use-realtime';
import { useServerNow } from '../../../../../lib/use-server-now';
import styles from './operator-board.module.css';

/**
 * A Board opened in its own tab by someone who already manages the Show, without creating a
 * share link: it renders the same scoped projection as the Boards preview, from the browser's
 * own Show access (no new grant). Updates follow the Show's realtime revision; during a brief
 * disconnect the last state keeps running locally with a subtle RECONNECTING marker. For another
 * device, a Board share link or a Device is still the way.
 */
export function OperatorBoard({ showId, boardId }: { showId: string; boardId: string }) {
  const rt = useShowRealtime(showId);
  const now = useServerNow(rt.offsetMs);
  useWakeLock();
  const controlsVisible = usePointerActivity();
  const [snapshot, setSnapshot] = useState<BoardStateSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const showRevision = rt.state?.show.revision;
  const boardRevision = rt.state?.boards.find((b) => b.id === boardId)?.revision;
  const boardGone = rt.state !== null && boardRevision === undefined;

  useEffect(() => {
    if (showRevision === undefined || boardGone) return;
    let cancelled = false;
    fetchBoardPreview(showId, boardId).then(
      (s) => {
        if (cancelled) return;
        setSnapshot(s);
        setError(null);
      },
      (e: unknown) => {
        // Keep showing the last state on a transient failure; only report when there is none.
        if (!cancelled) setError(e instanceof ApiError ? e.message : 'Could not load this Board');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [showId, boardId, showRevision, boardRevision, boardGone]);

  if (rt.denied) {
    return (
      <main className={styles.page}>
        <p className={styles.message}>This browser has no access to this Show.</p>
      </main>
    );
  }
  if (boardGone) {
    return (
      <main className={styles.page}>
        <p className={styles.message} data-testid="operator-board-gone">
          This Board no longer exists.
        </p>
      </main>
    );
  }
  if (!snapshot) {
    return (
      <main className={styles.page} aria-busy={!error}>
        <p className={styles.message}>{error ?? 'Connecting…'}</p>
      </main>
    );
  }
  const timers = Object.fromEntries(
    snapshot.queues.flatMap((q) => q.timers.map((t) => [t.queueItemId, t] as const)),
  );
  return (
    <>
      <BoardView
        board={snapshot}
        timers={timers}
        now={now}
        reconnecting={rt.status !== 'connected'}
      />
      <button
        type="button"
        className={styles.fullscreen}
        data-visible={controlsVisible}
        onClick={() => {
          if (document.fullscreenElement) void document.exitFullscreen();
          else void document.documentElement.requestFullscreen();
        }}
      >
        Fullscreen
      </button>
    </>
  );
}
