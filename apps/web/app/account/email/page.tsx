import type { Metadata } from 'next';
import { ConfirmEmail } from './confirm-email';

export const metadata: Metadata = {
  title: 'Confirm your address — KLOCKR',
  // The token travels in the URL fragment; never leak the page URL to other sites.
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default function ConfirmEmailPage() {
  return <ConfirmEmail />;
}
