import { describe, expect, it } from 'vitest';
import { PRIVATE_PATHS, landingMetadata, readSeoConfig, robotsFor, sitemapFor } from './seo';

const prd = { KLOCKR_PUBLIC_URL: 'https://example.test/', KLOCKR_ALLOW_INDEXING: 'true' };

describe('seo config', () => {
  it('indexes only with the flag and a valid public URL', () => {
    expect(readSeoConfig(prd)).toEqual({ indexing: true, origin: 'https://example.test' });
    expect(readSeoConfig({ ...prd, KLOCKR_ALLOW_INDEXING: 'false' }).indexing).toBe(false);
    expect(readSeoConfig({ KLOCKR_PUBLIC_URL: 'https://example.test' }).indexing).toBe(false);
    expect(readSeoConfig({ KLOCKR_ALLOW_INDEXING: 'true' })).toEqual({
      indexing: false,
      origin: null,
    });
    expect(readSeoConfig({ ...prd, KLOCKR_PUBLIC_URL: 'not a url' }).indexing).toBe(false);
    expect(readSeoConfig({ ...prd, KLOCKR_PUBLIC_URL: 'ftp://example.test' }).origin).toBeNull();
  });
});

describe('robots.txt and sitemap', () => {
  it('blocks everything when indexing is off (ACC, local)', () => {
    const off = readSeoConfig({ KLOCKR_PUBLIC_URL: 'https://acc.example.test' });
    expect(robotsFor(off)).toEqual({ rules: { userAgent: '*', disallow: '/' } });
    expect(sitemapFor(off)).toEqual([]);
  });

  it('allows the landing page and keeps product routes out when on', () => {
    const on = readSeoConfig(prd);
    const robots = robotsFor(on);
    expect(robots.sitemap).toBe('https://example.test/sitemap.xml');
    expect(robots.rules).toEqual({ userAgent: '*', allow: '/', disallow: [...PRIVATE_PATHS] });
    expect(PRIVATE_PATHS).toEqual(expect.arrayContaining(['/b/', '/show/', '/platform', '/api/']));
    expect(sitemapFor(on)).toEqual([
      { url: 'https://example.test/', changeFrequency: 'monthly', priority: 1 },
    ]);
  });
});

describe('landing metadata', () => {
  it('is noindex without social cards when indexing is off', () => {
    const meta = landingMetadata(readSeoConfig({}));
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(meta.openGraph).toBeUndefined();
    expect(meta.alternates).toBeUndefined();
  });

  it('has canonical, Open Graph and Twitter card when indexing is on', () => {
    const meta = landingMetadata(readSeoConfig(prd));
    expect(meta.robots).toEqual({ index: true, follow: true });
    expect(meta.metadataBase?.toString()).toBe('https://example.test/');
    expect(meta.alternates).toEqual({ canonical: '/' });
    expect(meta.openGraph).toMatchObject({ type: 'website', siteName: 'KLOCKR' });
    expect(meta.twitter).toMatchObject({ card: 'summary_large_image' });
  });
});
