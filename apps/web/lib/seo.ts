import type { Metadata, MetadataRoute } from 'next';

/**
 * Search-engine policy. ACC and PRD run the same image, so whether an environment may be indexed
 * is runtime configuration, never a hardcoded domain: indexing is on only when
 * `KLOCKR_ALLOW_INDEXING=true` AND `KLOCKR_PUBLIC_URL` is a valid absolute URL (the sitemap and
 * canonical link need it). Only the public landing page (`/`) is ever indexable; every product
 * route (Shows, Boards, Events, sign-in, platform) stays out of search results, and Board links
 * carry share tokens.
 */
export interface SeoConfig {
  readonly indexing: boolean;
  /** Origin from `KLOCKR_PUBLIC_URL`, without trailing slash; null when missing or invalid. */
  readonly origin: string | null;
}

/** Product routes that are never crawled (robots.txt) and always `noindex`. */
export const PRIVATE_PATHS = [
  '/account',
  '/api/',
  '/auth/',
  '/b/',
  '/demo',
  '/device',
  '/event/',
  '/invite',
  '/join',
  '/login',
  '/platform',
  '/realtime/',
  '/show/',
] as const;

export const SITE_TITLE = 'KLOCKR — Stage timer and show control for live events';
export const SITE_DESCRIPTION =
  'Professional stage timing for live productions: start a countdown in seconds, run a full ' +
  'rundown from the Operator view and drive speaker, confidence and room Boards in real time — ' +
  'from a single timer to a multi-room event.';
const SOCIAL_IMAGE = { url: '/product/board-normal.jpg', width: 1600, height: 900 } as const;

type Env = Readonly<Record<string, string | undefined>>;

export function readSeoConfig(env: Env = process.env): SeoConfig {
  let origin: string | null = null;
  try {
    const url = env.KLOCKR_PUBLIC_URL ? new URL(env.KLOCKR_PUBLIC_URL) : null;
    if (url && (url.protocol === 'https:' || url.protocol === 'http:')) origin = url.origin;
  } catch {
    origin = null;
  }
  return { indexing: env.KLOCKR_ALLOW_INDEXING?.trim() === 'true' && origin !== null, origin };
}

export function robotsFor(config: SeoConfig): MetadataRoute.Robots {
  if (!config.indexing || !config.origin) {
    return { rules: { userAgent: '*', disallow: '/' } };
  }
  return {
    rules: { userAgent: '*', allow: '/', disallow: [...PRIVATE_PATHS] },
    sitemap: `${config.origin}/sitemap.xml`,
  };
}

export function sitemapFor(config: SeoConfig): MetadataRoute.Sitemap {
  if (!config.indexing || !config.origin) return [];
  return [{ url: `${config.origin}/`, changeFrequency: 'monthly', priority: 1 }];
}

/** Metadata of the landing page: indexable (with canonical and social cards) only when allowed. */
export function landingMetadata(config: SeoConfig): Metadata {
  const base: Metadata = {
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    ...(config.origin ? { metadataBase: new URL(config.origin) } : {}),
  };
  if (!config.indexing || !config.origin) {
    return { ...base, robots: { index: false, follow: false } };
  }
  return {
    ...base,
    robots: { index: true, follow: true },
    alternates: { canonical: '/' },
    openGraph: {
      type: 'website',
      url: '/',
      siteName: 'KLOCKR',
      title: SITE_TITLE,
      description: SITE_DESCRIPTION,
      locale: 'en',
      images: [{ ...SOCIAL_IMAGE, alt: 'KLOCKR Speaker Board showing a running countdown' }],
    },
    twitter: {
      card: 'summary_large_image',
      title: SITE_TITLE,
      description: SITE_DESCRIPTION,
      images: [SOCIAL_IMAGE.url],
    },
  };
}
