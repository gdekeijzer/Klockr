import type { Metadata } from 'next';
import { DemoStage } from './demo-stage';

export const metadata: Metadata = {
  title: 'Demo — KLOCKR',
  robots: { index: false, follow: false },
};

export default async function DemoEventPage(props: {
  readonly params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await props.params;
  return <DemoStage eventId={eventId} />;
}
