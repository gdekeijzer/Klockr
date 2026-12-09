import { describe, expect, it } from 'vitest';
import { ANONYMOUS_SHOW_TTL_MS } from '../show/show';
import type { EpochMs } from '../time';
import {
  ANONYMOUS_CLEANUP_GRACE_MS,
  anonymousEventExpiry,
  cleanupActivityCutoff,
  cleanupExpiryCutoff,
  EXPIRY_WARNING_MS,
  isCleanupEligible,
  lifecycleState,
  purgeAt,
  purgeCutoff,
  restoredExpiry,
  SOFT_DELETE_RETENTION_MS,
  type LifecycleFacts,
} from './lifecycle';

const DAY = 86_400_000;
const created = 1_800_000_000_000 as EpochMs;
const anon = (over: Partial<LifecycleFacts> = {}): LifecycleFacts => ({
  ownership: 'anonymous',
  expiresAt: created + ANONYMOUS_SHOW_TTL_MS,
  lastActiveAt: created,
  deletedAt: null,
  ...over,
});
const at = (ms: number) => created + ms;

describe('anonymous lifecycle', () => {
  it('uses the decided durations (7 d grace, 30 d retention, 2 d warning)', () => {
    expect(ANONYMOUS_CLEANUP_GRACE_MS).toBe(7 * DAY);
    expect(SOFT_DELETE_RETENTION_MS).toBe(30 * DAY);
    expect(EXPIRY_WARNING_MS).toBe(2 * DAY);
  });

  it('walks active -> expiring -> grace -> pending cleanup for an unused Show (14 days)', () => {
    expect(lifecycleState(anon(), at(DAY))).toBe('anonymous_active');
    expect(lifecycleState(anon(), at(6 * DAY))).toBe('anonymous_expiring');
    expect(lifecycleState(anon(), at(7 * DAY))).toBe('expired_grace');
    expect(lifecycleState(anon(), at(14 * DAY - 1))).toBe('expired_grace');
    expect(lifecycleState(anon(), at(14 * DAY))).toBe('pending_cleanup');
    expect(isCleanupEligible(anon(), at(14 * DAY))).toBe(true);
  });

  it('protects an expired Show that was used within the grace period', () => {
    const used = anon({ lastActiveAt: at(10 * DAY) });
    expect(lifecycleState(used, at(14 * DAY))).toBe('expired_grace');
    expect(lifecycleState(used, at(17 * DAY - 1))).toBe('expired_grace');
    expect(lifecycleState(used, at(17 * DAY))).toBe('pending_cleanup');
  });

  it('is never eligible when claimed or already deleted', () => {
    expect(isCleanupEligible(anon({ ownership: 'account', expiresAt: null }), at(99 * DAY))).toBe(
      false,
    );
    expect(isCleanupEligible(anon({ deletedAt: at(20 * DAY) }), at(99 * DAY))).toBe(false);
  });

  it('never expires a claimed scope', () => {
    expect(lifecycleState(anon({ ownership: 'account', expiresAt: null }), at(400 * DAY))).toBe(
      'owned',
    );
  });

  it('reports deleted scopes as deleted', () => {
    expect(lifecycleState(anon({ deletedAt: at(20 * DAY) }), at(21 * DAY))).toBe('deleted');
  });

  it('derives cutoffs and dates', () => {
    const now = at(40 * DAY);
    expect(cleanupActivityCutoff(now)).toBe(now - 7 * DAY);
    expect(cleanupExpiryCutoff(now)).toBe(now - 7 * DAY);
    expect(purgeCutoff(now)).toBe(now - 30 * DAY);
    expect(purgeAt(at(10 * DAY))).toBe(at(40 * DAY));
    expect(anonymousEventExpiry(created)).toBe(created + ANONYMOUS_SHOW_TTL_MS);
  });

  it('gives a restored scope a fresh lifetime, never a shorter one', () => {
    const now = at(30 * DAY);
    expect(restoredExpiry(now, at(7 * DAY))).toBe(now + ANONYMOUS_SHOW_TTL_MS);
    expect(restoredExpiry(now, now + 100 * DAY)).toBe(now + 100 * DAY);
  });
});
