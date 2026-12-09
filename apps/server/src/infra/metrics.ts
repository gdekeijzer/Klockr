import type { SystemHealthDto } from '@klockr/contracts';

const SAMPLE_SIZE = 500;

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round((sorted[Math.max(0, index)] ?? 0) * 10) / 10;
}

const bump = (map: Map<string, number>, key: string, by = 1) => {
  const n = (map.get(key) ?? 0) + by;
  if (n <= 0) map.delete(key);
  else map.set(key, n);
};

/**
 * M7 in-process operational counters of the single realtime server (ADR-0009, docs/OBSERVABILITY.md).
 * Reset on restart; never contains secrets, ids or user data — only counts and latencies.
 */
export class ServerMetrics {
  readonly startedAt: number;
  readonly #connections = new Map<string, number>();
  readonly #rejected = new Map<string, number>();
  readonly #byStatus = new Map<string, number>();
  readonly #durations: number[] = [];
  #connectsTotal = 0;
  #disconnectsTotal = 0;
  #commandsTotal = 0;

  constructor(now: number) {
    this.startedAt = now;
  }

  connected(role: string): void {
    this.#connectsTotal += 1;
    bump(this.#connections, role);
  }

  disconnected(role: string): void {
    this.#disconnectsTotal += 1;
    bump(this.#connections, role, -1);
  }

  rejected(reason: string): void {
    bump(this.#rejected, reason);
  }

  command(statusCode: number, durationMs: number): void {
    this.#commandsTotal += 1;
    bump(this.#byStatus, String(statusCode));
    this.#durations.push(durationMs);
    if (this.#durations.length > SAMPLE_SIZE) this.#durations.shift();
  }

  snapshot(): Pick<SystemHealthDto, 'realtime' | 'commands'> {
    const sorted = [...this.#durations].sort((a, b) => a - b);
    return {
      realtime: {
        connections: Object.fromEntries(this.#connections),
        connectsTotal: this.#connectsTotal,
        disconnectsTotal: this.#disconnectsTotal,
        rejected: Object.fromEntries(this.#rejected),
      },
      commands: {
        total: this.#commandsTotal,
        byStatus: Object.fromEntries(this.#byStatus),
        p50Ms: percentile(sorted, 50),
        p95Ms: percentile(sorted, 95),
      },
    };
  }
}
