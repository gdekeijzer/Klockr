'use client';

import { PeopleManager } from '../../../../components/people/PeopleManager';
import pm from '../../../../components/people/people.module.css';
import { useShowRealtime } from '../../../../lib/use-realtime';
import { useServerNow } from '../../../../lib/use-server-now';
import { ShowFrame } from '../show-frame';

/** M6: who works on this Show — temporary role links and (claimed Shows) members. */
export function PeopleView({ showId }: { showId: string }) {
  const rt = useShowRealtime(showId);
  const now = useServerNow(rt.offsetMs);
  return (
    <ShowFrame showId={showId} view="people" rt={rt} now={now}>
      <main className={pm.page}>
        <PeopleManager
          scope={{ kind: 'show', id: showId }}
          access={rt.access}
          now={now}
          disabled={rt.status !== 'connected'}
        />
      </main>
    </ShowFrame>
  );
}
