import { zonedToEpoch } from '@klockr/ui';

/**
 * OPEN_QUESTIONS #49 (decided 2026-12-10): Event dates are entered in the Event's own timezone.
 * `YYYY-MM-DDTHH:MM` (datetime-local) in `timeZone` -> epoch ms; null when empty or invalid.
 */
export function eventTime(value: string, timeZone: string): number | null {
  const [date, time] = value.split('T');
  if (!date || !time) return null;
  try {
    return zonedToEpoch(date, time, timeZone);
  } catch {
    return null; // unknown timezone: the server rejects it with a clear message
  }
}
