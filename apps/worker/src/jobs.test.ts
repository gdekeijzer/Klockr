import { ManualClock, SECOND_MS } from '@klockr/domain';
import { describe, expect, it } from 'vitest';
import {
  InMemoryLifecycle,
  InMemorySignals,
  InMemoryStore,
  SequentialIds,
} from '@klockr/application/testing';
import { createJobs, runJobsOnce, type Job } from './jobs';

const silent = { info: () => undefined, error: () => undefined };

describe('runJobsOnce', () => {
  it('isolates a failing job from the others', async () => {
    const clock = new ManualClock();
    const ran: string[] = [];
    const jobs: Job[] = [
      { name: 'a', run: () => Promise.reject(new Error('boom')) },
      {
        name: 'b',
        run: () => {
          ran.push('b');
          clock.advance(SECOND_MS);
          return Promise.resolve();
        },
      },
    ];
    const reports = await runJobsOnce(jobs, clock, silent, new AbortController().signal);
    expect(reports).toEqual([
      { name: 'a', ok: false, durationMs: 0 },
      { name: 'b', ok: true, durationMs: SECOND_MS },
    ]);
    expect(ran).toEqual(['b']);
  });

  it('stops scheduling jobs after abort', async () => {
    const controller = new AbortController();
    controller.abort();
    const reports = await runJobsOnce(
      [{ name: 'never', run: () => Promise.resolve() }],
      new ManualClock(),
      silent,
      controller.signal,
    );
    expect(reports).toEqual([]);
  });
});

describe('createJobs (M7)', () => {
  it('runs no jobs without a database', () => {
    expect(createJobs(null, silent)).toEqual([]);
  });

  it('registers anonymous cleanup and housekeeping', async () => {
    const lifecycle = new InMemoryLifecycle();
    const clock = new ManualClock(Date.UTC(2026, 11, 30));
    lifecycle.add({
      kind: 'show',
      ownership: 'anonymous',
      id: 'old',
      title: 'Old',
      createdAt: Date.UTC(2026, 11, 1),
      lastActiveAt: Date.UTC(2026, 11, 1),
      expiresAt: Date.UTC(2026, 11, 8),
      deletedAt: null,
      shows: 1,
    });
    const logged: object[] = [];
    const jobs = createJobs(
      {
        lifecycle,
        signals: new InMemorySignals(new InMemoryStore()),
        clock,
        ids: new SequentialIds(),
      },
      { info: (obj) => logged.push(obj), error: () => undefined },
    );
    expect(jobs.map((j) => j.name)).toEqual([
      'anonymous-cleanup',
      'housekeeping',
      'signal-retention',
    ]);
    const reports = await runJobsOnce(jobs, clock, silent, new AbortController().signal);
    expect(reports.every((r) => r.ok)).toBe(true);
    expect(lifecycle.scopes.get('old')?.deletedAt).toBe(clock.now());
    expect(logged).toEqual([{ job: 'anonymous-cleanup', softDeleted: 1, skipped: 0, purged: 0 }]);
  });
});
