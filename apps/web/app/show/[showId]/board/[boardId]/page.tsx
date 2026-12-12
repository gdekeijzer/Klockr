import type { Metadata } from 'next';
import { OperatorBoard } from './operator-board';

export const metadata: Metadata = {
  title: 'Board — KLOCKR',
  robots: { index: false, follow: false },
};

export default async function OperatorBoardPage({
  params,
}: {
  params: Promise<{ showId: string; boardId: string }>;
}) {
  const { showId, boardId } = await params;
  return <OperatorBoard showId={showId} boardId={boardId} />;
}
