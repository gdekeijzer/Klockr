import type { Metadata } from 'next';
import { VerifyLogin } from './verify-login';

export const metadata: Metadata = {
  title: 'Sign in — KLOCKR',
  // The token travels in the URL fragment; never leak the page URL to other sites.
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default function VerifyPage() {
  return <VerifyLogin />;
}
