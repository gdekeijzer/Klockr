import '@fontsource-variable/inter';
import '@fontsource/roboto-mono/500.css';
import '@fontsource/roboto-mono/600.css';
import '@fontsource/roboto-mono/700.css';
import { tokensCss } from '@klockr/ui';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { SupportBanner } from '../components/support/SupportBanner';
import './globals.css';

// Product pages are never indexed; only the landing page (`/`) opts in (lib/seo).
export const metadata: Metadata = {
  title: 'KLOCKR',
  description: 'Stage timer and show control',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: '#07090D',
  colorScheme: 'dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        {/* Design tokens generated from docs/design/tokens.json (repository content only). */}
        <style dangerouslySetInnerHTML={{ __html: tokensCss() }} />
      </head>
      <body>
        <SupportBanner />
        {children}
      </body>
    </html>
  );
}
