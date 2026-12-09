import type { IncomingHttpHeaders } from 'node:http';

/**
 * Client address for rate limiting (M7). Behind the Cloudflare Tunnel every connection comes
 * from cloudflared, so the socket address is the same for all clients; Cloudflare sets
 * `CF-Connecting-IP` to the real client on every request (it overwrites any client value).
 * `X-Forwarded-For` is not used for this: a client can prepend its own entries to it.
 * Without the header (local development, tests, Next rewrite fallback) the given fallback is used.
 */
export function clientAddress(headers: IncomingHttpHeaders, fallback: string): string {
  const raw = headers['cf-connecting-ip'];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return value && value.length <= 64 ? value : fallback;
}
