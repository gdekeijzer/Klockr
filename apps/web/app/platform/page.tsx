import type { Metadata } from 'next';
import { SupportPortal } from './support-portal';

export const metadata: Metadata = { title: 'Support — KLOCKR' };

export default function PlatformPage() {
  return <SupportPortal />;
}
