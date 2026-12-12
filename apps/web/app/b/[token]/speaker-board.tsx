'use client';

import { BoardView } from '../../../components/board/BoardView';
import { usePointerActivity, useWakeLock } from '../../../lib/board-display';
import { useBoardRealtime } from '../../../lib/use-realtime';
import { useServerNow } from '../../../lib/use-server-now';
import styles from './board.module.css';

/**
 * Read-only Board display. Renders the Board's scoped projection (its sources, its audience, its
 * components) with the shared constrained renderer. Timers run locally from the last
 * authoritative state; a brief disconnect never blanks the display — only a subtle RECONNECTING
 * marker appears, and messages still expire locally.
 */
export function SpeakerBoard({ token }: { token: string }) {
  const rt = useBoardRealtime(token);
  const now = useServerNow(rt.offsetMs);
  useWakeLock();
  const controlsVisible = usePointerActivity();

  if (rt.revoked) {
    return (
      <main className={styles.board}>
        <p className={styles.message} data-testid="board-revoked">
          This board link has been revoked.
        </p>
      </main>
    );
  }
  if (rt.denied) {
    return (
      <main className={styles.board}>
        <p className={styles.message}>This board link is not valid.</p>
      </main>
    );
  }

  // Only before the very first snapshot; never after the board has been synchronized.
  if (!rt.board) {
    return (
      <main className={styles.board} aria-busy>
        <p className={styles.message}>Connecting…</p>
      </main>
    );
  }

  return (
    <>
      <BoardView
        board={rt.board}
        timers={rt.timers}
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
