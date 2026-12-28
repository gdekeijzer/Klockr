'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import home from '../../app/home.module.css';
import { ApiError, createOwnEvent } from '../../lib/api';
import { eventTime } from '../../lib/event-time';
import styles from './demo.module.css';

/** ADR-0015, step 4: name, day and timezone of an own Event that begins as a copy of the demo. */
export function OwnEvent({ eventId }: { readonly eventId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [timeZone, setTimeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    const start = eventTime(startsAt, timeZone);
    if (start === null) {
      setError('Enter a date and time, and a timezone such as Europe/Amsterdam');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const own = await createOwnEvent(eventId, { name: name.trim(), startsAt: start, timeZone });
      router.push(`/event/${own.eventId}`);
    } catch (e) {
      setBusy(false);
      setError(e instanceof ApiError ? e.message : 'Could not create the Event');
    }
  }

  if (!open) {
    return (
      <span>
        <button
          type="button"
          className={styles.button}
          onClick={() => {
            setOpen(true);
          }}
        >
          Start my own Event…
        </button>
      </span>
    );
  }
  return (
    <form
      className={styles.own}
      aria-label="Your own Event"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <label className={home.formField}>
        <span className="label">Event name</span>
        <input
          className={home.field}
          value={name}
          maxLength={120}
          required
          autoFocus
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
      </label>
      <label className={home.formField}>
        <span className="label">Doors open</span>
        <input
          type="datetime-local"
          className={home.field}
          value={startsAt}
          required
          onChange={(e) => {
            setStartsAt(e.target.value);
          }}
        />
      </label>
      <label className={home.formField}>
        <span className="label">Timezone</span>
        <input
          className={`${home.field} mono`}
          value={timeZone}
          maxLength={64}
          required
          onChange={(e) => {
            setTimeZone(e.target.value);
          }}
        />
      </label>
      <button type="submit" className={styles.button} disabled={busy}>
        {busy ? 'Creating…' : 'Create my Event'}
      </button>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </form>
  );
}
