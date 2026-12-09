import type { Metadata } from 'next';
import { PlatformGate } from './platform-gate';

export const metadata: Metadata = { title: 'Platform — KLOCKR' };

export default function PlatformPage() {
  return <PlatformGate />;
}
