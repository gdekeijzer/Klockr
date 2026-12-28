import type { Metadata } from 'next';
import { OpenDemo } from './open-demo';

export const metadata: Metadata = {
  title: 'Demo — KLOCKR',
  // The demo link secret travels in the URL fragment; never leak the page URL.
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default function DemoPage() {
  return <OpenDemo />;
}
