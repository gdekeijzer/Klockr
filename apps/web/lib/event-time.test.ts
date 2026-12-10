import { describe, expect, it } from 'vitest';
import { eventTime } from './event-time';

describe('Event dates in the Event timezone (#49)', () => {
  it('reads datetime-local values in the Event timezone, not the browser', () => {
    expect(eventTime('2027-03-10T09:00', 'America/New_York')).toBe(Date.UTC(2027, 2, 10, 14, 0));
    expect(eventTime('2027-03-10T09:00', 'Europe/Amsterdam')).toBe(Date.UTC(2027, 2, 10, 8, 0));
  });

  it('is null when empty or the timezone is unknown', () => {
    expect(eventTime('', 'Europe/Amsterdam')).toBeNull();
    expect(eventTime('2027-03-10T09:00', 'Mars/Olympus')).toBeNull();
  });
});
