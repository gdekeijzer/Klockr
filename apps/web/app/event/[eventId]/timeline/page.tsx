import type { Metadata } from 'next';
import { EventTimeline } from './event-timeline';

export const metadata: Metadata = {
  title: 'Event Timeline — KLOCKR',
  robots: { index: false, follow: false },
};

export default async function EventTimelinePage({
  params,
}: {
  params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await params;
  return <EventTimeline eventId={eventId} />;
}
