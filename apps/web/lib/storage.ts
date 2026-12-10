import { useSyncExternalStore } from 'react';

/** Per-browser convenience only (the board link the creator was given). Never authoritative. */
const key = (showId: string) => `klockr:board-link:${showId}`;

export function rememberBoardToken(showId: string, token: string): void {
  try {
    localStorage.setItem(key(showId), token);
  } catch {
    // Private mode / blocked storage: the operator can create a new link instead.
  }
}

export function recallBoardToken(showId: string): string | null {
  try {
    return localStorage.getItem(key(showId));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// UI preferences (GUI pass 2026-12-10): per-browser view choices such as folded inspector sections
// and timeline zoom. Never authoritative, never synced; null during server render.
// ---------------------------------------------------------------------------------------------

const preferenceListeners = new Set<() => void>();

function subscribePreferences(listener: () => void): () => void {
  preferenceListeners.add(listener);
  return () => {
    preferenceListeners.delete(listener);
  };
}

function readPreference(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writePreference(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Blocked storage: the choice simply is not remembered.
  }
  preferenceListeners.forEach((l) => {
    l();
  });
}

/** The stored preference for `key` (null when unset, blocked or during server render). */
export function usePreference(key: string): string | null {
  return useSyncExternalStore(
    subscribePreferences,
    () => readPreference(key),
    () => null,
  );
}
