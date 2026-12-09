import type { LifecycleRepository, ShowLocator } from '@klockr/application';
import { ACTIVITY_HEARTBEAT_MS, BoardId, type Clock } from '@klockr/domain';
import type { Subscription } from './hub';

/**
 * M7 anonymous lifecycle protection: open realtime connections (Operators, Event managers,
 * Boards, Devices) count as activity. The worker cannot see the server's sockets, so the server
 * records activity for every connected scope on connect and every `ACTIVITY_HEARTBEAT_MS` — a
 * sparse write (never per second), far below the 7-day grace period.
 */
export interface ActiveScopes {
  readonly showIds: readonly string[];
  readonly eventIds: readonly string[];
}

export interface ActivityDeps {
  readonly lifecycle: Pick<LifecycleRepository, 'recordActivity'>;
  readonly locator: Pick<ShowLocator, 'scopeOfBoard'>;
  readonly clock: Clock;
}

/** Scopes of the given subscriptions (a Board resolves to its Show or Event). */
export async function activeScopes(
  subscriptions: Iterable<Subscription>,
  deps: Pick<ActivityDeps, 'locator'>,
): Promise<ActiveScopes> {
  const showIds = new Set<string>();
  const eventIds = new Set<string>();
  const boards = new Set<string>();
  for (const sub of subscriptions) {
    switch (sub.role) {
      case 'operator':
        showIds.add(sub.showId);
        break;
      case 'event':
        eventIds.add(sub.eventId);
        break;
      case 'board':
        boards.add(sub.boardId);
        break;
      case 'device':
        if (sub.device.scope.showId) showIds.add(sub.device.scope.showId);
        if (sub.device.scope.eventId) eventIds.add(sub.device.scope.eventId);
        break;
    }
  }
  for (const boardId of boards) {
    const scope = await deps.locator.scopeOfBoard(BoardId(boardId));
    if (scope?.showId) showIds.add(scope.showId);
    if (scope?.eventId) eventIds.add(scope.eventId);
  }
  return { showIds: [...showIds], eventIds: [...eventIds] };
}

export interface ActivityRecorder {
  /** Record activity for one newly connected subscription. Never throws. */
  connected(sub: Subscription): void;
  /** Record activity for every currently connected subscription. Never throws. */
  beat(): Promise<void>;
  stop(): void;
}

export function startActivityHeartbeat(
  subscriptions: () => Iterable<Subscription>,
  deps: ActivityDeps,
  onError: (error: unknown) => void,
  intervalMs: number = ACTIVITY_HEARTBEAT_MS,
): ActivityRecorder {
  const record = async (subs: Iterable<Subscription>) => {
    const scopes = await activeScopes(subs, deps);
    if (scopes.showIds.length + scopes.eventIds.length === 0) return;
    await deps.lifecycle.recordActivity(scopes, deps.clock.now());
  };
  const safely = async (subs: Iterable<Subscription>) => {
    try {
      await record(subs);
    } catch (error) {
      onError(error);
    }
  };
  const timer = setInterval(() => void safely(subscriptions()), intervalMs);
  timer.unref();
  return {
    connected: (sub) => void safely([sub]),
    beat: () => safely(subscriptions()),
    stop: () => {
      clearInterval(timer);
    },
  };
}
