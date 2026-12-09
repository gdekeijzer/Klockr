import { InMemoryLifecycle } from '@klockr/application/testing';
import { BoardId, DeviceId, ManualClock, ShowId, type Device } from '@klockr/domain';
import { describe, expect, it } from 'vitest';
import { activeScopes, startActivityHeartbeat } from './activity';
import type { Subscription } from './hub';

const actor = { kind: 'management_grant', id: 'g' } as const;
const device = (scope: { showId: string | null; eventId: string | null }) =>
  ({ id: DeviceId('d1'), scope }) as unknown as Device;

const subs: Subscription[] = [
  { role: 'operator', showId: ShowId('s1'), actor },
  { role: 'operator', showId: ShowId('s1'), actor },
  { role: 'event', eventId: 'e1', actor },
  { role: 'board', boardId: BoardId('b-show'), grantId: 'g2', actor },
  { role: 'board', boardId: BoardId('b-event'), grantId: 'g3', actor },
  { role: 'device', device: device({ showId: null, eventId: 'e2' }) },
];

const locator = {
  scopeOfBoard: (id: string) =>
    Promise.resolve(
      id === 'b-show'
        ? { showId: ShowId('s2'), eventId: null }
        : { showId: null, eventId: 'e3' as never },
    ),
};

describe('M7 activity heartbeat', () => {
  it('resolves every connected scope once (Boards to their Show or Event)', async () => {
    const scopes = await activeScopes(subs, { locator });
    expect([...scopes.showIds].sort()).toEqual(['s1', 's2']);
    expect([...scopes.eventIds].sort()).toEqual(['e1', 'e2', 'e3']);
  });

  it('records activity on connect and on each beat, and never throws', async () => {
    const lifecycle = new InMemoryLifecycle();
    const clock = new ManualClock(1_000);
    const errors: unknown[] = [];
    const recorder = startActivityHeartbeat(
      () => subs,
      { lifecycle, locator, clock },
      (e) => errors.push(e),
      60_000,
    );
    recorder.connected({ role: 'operator', showId: ShowId('s9'), actor });
    await recorder.beat();
    recorder.stop();
    await Promise.resolve();
    expect(lifecycle.activity[0]).toEqual({ showIds: ['s9'], eventIds: [], at: 1_000 });
    expect(lifecycle.activity[1]?.showIds.sort()).toEqual(['s1', 's2']);

    const failing = startActivityHeartbeat(
      () => subs,
      {
        lifecycle: { recordActivity: () => Promise.reject(new Error('db down')) },
        locator,
        clock,
      },
      (e) => errors.push(e),
      60_000,
    );
    await failing.beat();
    failing.stop();
    expect(errors).toHaveLength(1);
  });
});
