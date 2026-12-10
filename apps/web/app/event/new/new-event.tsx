'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, createEvent } from '../../../lib/api';
import { eventTime } from '../../../lib/event-time';
import styles from '../../home.module.css';
import { Logo } from '../../../components/brand/Logo';

/**
 * Optional: plan an Event (multiple Rooms / Areas and Shows). A Quick Timer never needs one.
 * Dates are entered in the Event's own IANA timezone (OPEN_QUESTIONS #49, decided 2026-12-10),
 * so planning from another timezone gives the same wall-clock times as on site.
 */
export function NewEvent() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [timeZone, setTimeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const created = await createEvent({
        name: name.trim(),
        timeZone,
        startsAt: eventTime(startsAt, timeZone),
        endsAt: eventTime(endsAt, timeZone),
      });
      router.push(`/event/${created.eventId}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not create the Event');
      setBusy(false);
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.brand}>
        <Logo height={22} />
      </div>
      <form
        className={styles.card}
        aria-labelledby="new-event"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <h1 id="new-event" className={styles.title}>
          Plan an Event
        </h1>
        <p className={styles.lead}>
          Group Shows into Rooms / Areas with one dashboard. Optional — a Quick Timer works without
          it.
        </p>
        <div className={styles.formField}>
          <label className="label" htmlFor="event-name">
            Event name
          </label>
          <input
            id="event-name"
            className={styles.field}
            value={name}
            maxLength={120}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </div>
        <div className={styles.formField}>
          <label className="label" htmlFor="event-tz">
            Timezone
          </label>
          <input
            id="event-tz"
            className={`${styles.field} mono`}
            value={timeZone}
            onChange={(e) => {
              setTimeZone(e.target.value);
            }}
          />
        </div>
        <div className={styles.pair}>
          <div className={styles.formField}>
            <label className="label" htmlFor="event-start">
              Starts ({timeZone})
            </label>
            <input
              id="event-start"
              type="datetime-local"
              className={styles.field}
              value={startsAt}
              onChange={(e) => {
                setStartsAt(e.target.value);
              }}
            />
          </div>
          <div className={styles.formField}>
            <label className="label" htmlFor="event-end">
              Ends ({timeZone})
            </label>
            <input
              id="event-end"
              type="datetime-local"
              className={styles.field}
              value={endsAt}
              onChange={(e) => {
                setEndsAt(e.target.value);
              }}
            />
          </div>
        </div>
        <button type="submit" className={styles.primary} disabled={busy || !name.trim()}>
          Create Event
        </button>
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <p className={styles.note}>
          <Link href="/">Back to Quick Timer</Link>
        </p>
      </form>
    </main>
  );
}
