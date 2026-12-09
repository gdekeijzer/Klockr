import { describe, expect, it } from 'vitest';
import { ServerMetrics } from './metrics';

describe('ServerMetrics', () => {
  it('counts connections per role, rejections and command outcomes with percentiles', () => {
    const m = new ServerMetrics(1_000);
    m.connected('board');
    m.connected('board');
    m.connected('operator');
    m.disconnected('board');
    m.disconnected('operator');
    m.rejected('unauthorized');
    for (let i = 1; i <= 100; i++) m.command(i === 100 ? 409 : 200, i);
    expect(m.snapshot()).toEqual({
      realtime: {
        connections: { board: 1 },
        connectsTotal: 3,
        disconnectsTotal: 2,
        rejected: { unauthorized: 1 },
      },
      commands: { total: 100, byStatus: { '200': 99, '409': 1 }, p50Ms: 50, p95Ms: 95 },
    });
  });

  it('reports no latency before the first command', () => {
    expect(new ServerMetrics(0).snapshot().commands).toMatchObject({ p50Ms: null, p95Ms: null });
  });
});
