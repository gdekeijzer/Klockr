'use client';

import Link from 'next/link';
import { useSyncExternalStore } from 'react';
import { RestartDemo } from './RestartDemo';
import styles from './demo.module.css';

const noSubscription = () => () => undefined;

/** Set (without a secret) when this browser opened the demo link of this Event. */
const isDemo = (eventId: string) =>
  document.cookie
    .split('; ')
    .some((c) => c.startsWith(`klockr_demo_${eventId.replaceAll('-', '')}=`));

/**
 * ADR-0015: marks the management views of a demo Event, with the way back to the demo page.
 * Never on Boards. Real Events have no marker cookie and show nothing.
 */
export function DemoBar({ eventId }: { readonly eventId: string }) {
  const demo = useSyncExternalStore(
    noSubscription,
    () => isDemo(eventId),
    () => false,
  );
  if (!demo) return null;
  return (
    <div className={styles.bar} role="region" aria-label="Demo" data-testid="demo-bar">
      <strong>Demo</strong>
      <Link href={`/demo/${eventId}`}>All screens of this demo</Link>
      <RestartDemo eventId={eventId} />
    </div>
  );
}
