import type { MetadataRoute } from 'next';
import { readSeoConfig, sitemapFor } from '../lib/seo';

// Read at request time: the same image serves ACC (empty sitemap) and PRD.
export const dynamic = 'force-dynamic';

export default function sitemap(): MetadataRoute.Sitemap {
  return sitemapFor(readSeoConfig());
}
