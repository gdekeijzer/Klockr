'use client';

import { useSyncExternalStore } from 'react';

let captured: string | null | undefined;
const noSubscription = () => () => undefined;

/** Read `#token=` once and drop it from the address bar and history. */
function readFragmentToken(): string | null {
  if (captured === undefined) {
    captured = new URLSearchParams(window.location.hash.slice(1)).get('token');
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname);
  }
  return captured;
}

/**
 * Secret from the URL fragment (never sent to a server or logged): undefined while rendering on
 * the server / hydrating, then the token or null when the link is incomplete.
 */
export function useFragmentToken(): string | null | undefined {
  return useSyncExternalStore(noSubscription, readFragmentToken, () => undefined);
}
