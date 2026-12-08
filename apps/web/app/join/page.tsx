import type { Metadata } from 'next';
import { JoinWithLink } from './join-with-link';

export const metadata: Metadata = {
  title: 'Join — KLOCKR',
  // The role link secret travels in the URL fragment; never leak the page URL.
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default function JoinPage() {
  return <JoinWithLink />;
}
