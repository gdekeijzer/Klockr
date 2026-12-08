import type { Metadata } from 'next';
import { EventPeople } from './event-people';

export const metadata: Metadata = {
  title: 'People — KLOCKR',
  robots: { index: false, follow: false },
};

export default async function EventPeoplePage({
  params,
}: {
  params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await params;
  return <EventPeople eventId={eventId} />;
}
