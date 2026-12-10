import type { MetadataRoute } from 'next';
import { readSeoConfig, robotsFor } from '../lib/seo';

// Read at request time: the same image serves ACC (never indexed) and PRD.
export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  return robotsFor(readSeoConfig());
}
