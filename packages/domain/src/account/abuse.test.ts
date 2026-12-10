import { describe, expect, it } from 'vitest';
import {
  ABUSE_THRESHOLDS,
  abuseDay,
  abuseFlags,
  abuseRetentionStart,
  auditActorFamily,
} from './abuse';

describe('abuse signals (V1.1 slice 11d)', () => {
  it('keys counters by UTC day', () => {
    expect(abuseDay(Date.UTC(2026, 11, 10, 23, 59))).toBe('2026-12-10');
    expect(abuseDay(Date.UTC(2026, 11, 11, 0, 0))).toBe('2026-12-11');
  });

  it('keeps 14 days including today', () => {
    expect(abuseRetentionStart(Date.UTC(2026, 11, 14, 12))).toBe('2026-12-01');
  });

  it('flags only kinds that reached their threshold', () => {
    expect(abuseFlags({})).toEqual([]);
    expect(
      abuseFlags({
        anonymous_show: ABUSE_THRESHOLDS.anonymous_show,
        rate_limited: ABUSE_THRESHOLDS.rate_limited - 1,
        sign_in_failed: 500,
      }),
    ).toEqual(['anonymous_show', 'sign_in_failed']);
  });

  it('sorts audit actors into families', () => {
    expect(auditActorFamily('platform', '', 'system:worker')).toBe('system');
    expect(auditActorFamily('platform', '', 'staff@example.com')).toBe('staff');
    expect(auditActorFamily('scope', 'platform_admin', '')).toBe('staff');
    expect(auditActorFamily('scope', 'system', '')).toBe('system');
    expect(auditActorFamily('scope', 'user', '')).toBe('account');
    expect(auditActorFamily('scope', 'board_share', '')).toBe('other');
  });
});
