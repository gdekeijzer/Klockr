import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { PlatformGate } from './platform-gate';

export const metadata: Metadata = { title: 'Platform — KLOCKR' };

/** Every `/platform` page sits behind the platform sign-in (ADR-0014) in the portal frame. */
export default function PlatformLayout({ children }: { children: ReactNode }) {
  return <PlatformGate>{children}</PlatformGate>;
}
