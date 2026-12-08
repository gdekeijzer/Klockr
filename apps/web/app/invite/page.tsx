import type { Metadata } from 'next';
import { AcceptInvite } from './accept-invite';

export const metadata: Metadata = {
  title: 'Invitation — KLOCKR',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default function InvitePage() {
  return <AcceptInvite />;
}
