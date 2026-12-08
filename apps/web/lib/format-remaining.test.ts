import { describe, expect, it } from 'vitest';
import { formatRemaining } from './format-remaining';

describe('formatRemaining', () => {
  it('shows days+hours, hours+minutes or minutes', () => {
    const m = 60_000;
    expect(formatRemaining((24 * 60 + 18 * 60) * m)).toBe('1d 18h');
    expect(formatRemaining((5 * 60 + 12) * m)).toBe('5h 12m');
    expect(formatRemaining(12 * m)).toBe('12m');
    expect(formatRemaining(-5 * m)).toBe('0m');
  });
});
