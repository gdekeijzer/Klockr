import type { Metadata } from 'next';
import { landingMetadata, readSeoConfig } from '../lib/seo';
import { Landing } from './landing';

// Indexing and the canonical origin are runtime configuration (KLOCKR_ALLOW_INDEXING,
// KLOCKR_PUBLIC_URL), so the landing page is rendered per request.
export const dynamic = 'force-dynamic';

export function generateMetadata(): Metadata {
  return landingMetadata(readSeoConfig());
}

export default function HomePage() {
  return <Landing />;
}
