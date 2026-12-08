'use client';

import { PeopleManager } from '../../../../components/people/PeopleManager';
import { useEventRealtime } from '../../../../lib/use-realtime';
import { useServerNow } from '../../../../lib/use-server-now';
import styles from '../../../show/[showId]/show.module.css';
import { EventFrame } from '../event-frame';

/** M6: who works on this Event (covers every Show placed in it). */
export function EventPeople({ eventId }: { eventId: string }) {
  const rt = useEventRealtime(eventId);
  const now = useServerNow(rt.offsetMs);
  return (
    <EventFrame eventId={eventId} view="people" rt={rt} now={now}>
      <main className={styles.grid}>
        <div className={styles.column}>
          <p className={styles.muted}>
            Access to the Event covers every Show placed in it, in every Room.
          </p>
          <PeopleManager
            scope={{ kind: 'event', id: eventId }}
            access={rt.access}
            now={now}
            disabled={rt.status !== 'connected'}
          />
        </div>
      </main>
    </EventFrame>
  );
}
