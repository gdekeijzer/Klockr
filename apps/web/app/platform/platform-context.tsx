'use client';

import type { PlatformCapabilityDto, PlatformMeResponse } from '@klockr/contracts';
import { createContext, useContext } from 'react';
import { ApiError } from '../../lib/api';

/** Capabilities of the signed-in staff member (the server checks every call regardless). */
export type Can = (capability: PlatformCapabilityDto) => boolean;

export interface PlatformContextValue {
  readonly me: PlatformMeResponse;
  readonly can: Can;
  /** Bumped after a change so panels reload. */
  readonly version: number;
  readonly refresh: () => void;
  /** The platform session ended (signed out, idle or revoked): back to the gate. */
  readonly sessionEnded: () => void;
}

export const PlatformContext = createContext<PlatformContextValue | null>(null);

/** The open platform session (only inside the `/platform` shell). */
export function usePlatform(): PlatformContextValue {
  const value = useContext(PlatformContext);
  if (!value) throw new Error('usePlatform outside the platform shell');
  return value;
}

export const time = (ms: number | null) => (ms === null ? '—' : new Date(ms).toLocaleString());

/** The server's message, or the fallback; null for a cancelled step-up. */
export const message = (e: unknown, fallback: string) =>
  e instanceof ApiError ? e.message : fallback;

/** 401/403 from a platform endpoint means the platform session is gone. */
export const sessionGone = (e: unknown) =>
  e instanceof ApiError &&
  (e.status === 401 || (e.status === 403 && e.details.platformSignIn === true));
