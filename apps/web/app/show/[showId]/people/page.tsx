import type { Metadata } from 'next';
import { PeopleView } from './people-view';

export const metadata: Metadata = {
  title: 'People — KLOCKR',
  robots: { index: false, follow: false },
};

export default async function PeoplePage({ params }: { params: Promise<{ showId: string }> }) {
  const { showId } = await params;
  return <PeopleView showId={showId} />;
}
