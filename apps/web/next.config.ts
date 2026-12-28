import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

/**
 * The browser only ever uses same-origin relative URLs (`/api/v1`, `/realtime/`).
 *
 * - Local DEV/TST: these rewrites proxy API and realtime traffic to apps/server so browsers see
 *   one origin (cookies stay first-party, no CORS).
 * - ACC/PRD: the Cloudflare Tunnel routes `/api/v1/*` and `/realtime/*` directly to the server
 *   container (docs/DEPLOYMENT_UGREEN_ACC.md). The rewrites are only a fallback for traffic that
 *   reaches the web container anyway.
 *
 * Next.js bakes rewrite destinations into the build. The production image is built once with
 * the Docker-internal default `http://server:4000` (the Compose service name in ACC and PRD), so
 * the image stays environment-independent.
 */
const serverUrl = process.env.KLOCKR_SERVER_URL ?? 'http://127.0.0.1:4000';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Workspace packages ship TypeScript source.
  transpilePackages: ['@klockr/contracts', '@klockr/domain', '@klockr/ui'],
  poweredByHeader: false,
  // Container builds produce a self-contained server (apps/web/Dockerfile); local `next start`
  // (used by E2E) keeps the regular output.
  ...(process.env.KLOCKR_STANDALONE === '1'
    ? {
        output: 'standalone' as const,
        outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
      }
    : {}),
  // Socket.IO uses `/realtime/` with a trailing slash; do not redirect it.
  skipTrailingSlashRedirect: true,
  // M7 security review: browser hardening headers. No external origins are used, so the policy
  // is same-origin only; Next.js needs inline scripts/styles. Read-only Board links may be
  // embedded by other tools (frame-ancestors *); every other page refuses framing.
  headers() {
    const csp = (frameAncestors: string) =>
      [
        "default-src 'self'",
        `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        `frame-ancestors ${frameAncestors}`,
      ].join('; ');
    const common = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
      { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
    ];
    return Promise.resolve([
      {
        source: '/((?!b/).*)',
        headers: [
          ...common,
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Content-Security-Policy', value: csp("'none'") },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
      {
        source: '/b/:path*',
        headers: [
          ...common,
          { key: 'Content-Security-Policy', value: csp('*') },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
      // Product routes never appear in search results, even when a link (e.g. a Board share
      // token) is published somewhere. Only `/` may be indexed (lib/seo, KLOCKR_ALLOW_INDEXING).
      {
        source: '/:area(account|auth|b|demo|device|event|invite|join|login|platform|show)/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
      {
        source: '/:area(account|demo|device|invite|join|login|platform)',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
    ]);
  },
  rewrites() {
    return Promise.resolve([
      { source: '/api/v1/:path*', destination: `${serverUrl}/api/v1/:path*` },
      { source: '/realtime/', destination: `${serverUrl}/realtime/` },
      { source: '/realtime/:path*', destination: `${serverUrl}/realtime/:path*` },
    ]);
  },
};

export default nextConfig;
