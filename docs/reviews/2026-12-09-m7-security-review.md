# M7 security review — 2026-12-09

Scope: the V1 code base after M6 + M7 slice 7a (web, server, worker, packages), its container/runtime configuration and dependencies, checked against `docs/SECURITY_MODEL.md` (threat list) and `CLAUDE.md` §5. Method: code reading of every HTTP route and the realtime handshake, targeted tests (`apps/server/src/http/hardening.test.ts`), `pnpm audit --prod`.

## Result

No critical or high finding remains open in runtime code. Fixed in slice 7b:

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | Unhandled server errors were answered by Fastify's default handler, which returns the error message (could expose SQL or internal details). | Medium | Central error handler: 5xx → logged with the request id, answered `{"error":{"code":"internal","message":"Internal error"}}`; 4xx keep their status in the API error envelope. Tested. |
| 2 | `engine.io` < 6.6.13 and `ws` < 8.23.0 (transitive via socket.io 4.8.4): denial-of-service advisories on the realtime server. | High | `pnpm` overrides to the patched versions (same majors); realtime tests green. |
| 3 | Web pages had no browser hardening headers (CSP, framing, sniffing, permissions). | Medium | `next.config.ts` headers: same-origin CSP (`object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `connect-src 'self'`), `frame-ancestors 'none'` + `X-Frame-Options: DENY` except read-only Board links `/b/*` (embeddable, `no-referrer`), `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS. |
| 4 | API responses had no explicit cache policy. | Low | Every server response gets `Cache-Control: no-store` (unless set) and `X-Content-Type-Options: nosniff`. |
| 5 | Socket.IO accepted messages up to 1 MB although clients only send clock pings. | Low | `maxHttpBufferSize` 16 KiB. |
| 6 | `SMTP_SECURE` with a stray space or empty value crashed the worker at start (seen on ACC). | Low (availability) | Tolerant parsing (trim, empty = default); nonsense still refused. |
| 7 | Rate limits keyed on the wrong address (found in slice 7d while preparing the load test). Behind the Cloudflare Tunnel all realtime handshakes share cloudflared's socket address, so the 60/min handshake limit applied to **all clients together** (a server restart with many Boards would throttle reconnects); HTTP limits used the leftmost `X-Forwarded-For`, which a client can set itself through Cloudflare to get a fresh budget. | Medium | Both limits key on `CF-Connecting-IP` (set by Cloudflare, not client-controllable through the tunnel), falling back to the socket/proxy address locally; realtime handshake limit 120/min per client (venues with many displays behind one NAT). Tested (`hardening.test.ts`, load test). |

## Verified (no change needed)

- **Credentials:** all secrets are 256-bit, type-prefixed, stored only as SHA-256 hashes; a token is refused on the wrong channel; Board, Device, role-link, session and API secrets never authenticate as each other (unit + server tests).
- **Cookies:** every credential cookie is `HttpOnly`, `SameSite=Strict`, `Secure` with `COOKIE_SECURE=true` (ACC/PRD). The support marker cookie is the only non-HttpOnly cookie and holds no secret.
- **CSRF:** mutating endpoints take JSON only (form posts → 415, tested) and cookies are `SameSite=Strict`; cross-site WebSocket handshakes carry no Strict cookies; Socket.IO CORS is off.
- **Authorization:** every route authenticates first and the application layer checks capabilities (no role-name checks); Board shares are read-only and server-side filtered; API credentials are scopes ∩ Owner bundle; Platform Admin is not a Show/Event capability; impersonation is explicit, time-boxed and audited.
- **Rate limits:** Show/Event creation, magic link (per client and per address), verification, role-link redemption, invitation acceptance, pairing and pairing claim, Board/Device state, impersonation start, bearer API, realtime handshakes.
- **Magic links / invitations / role links:** fragment tokens (never sent to a server or logged), consumed only by explicit POST, single use, short expiry; link origin only from `KLOCKR_PUBLIC_URL`; no account enumeration; `returnTo` relative only.
- **Content safety:** user text is rendered as React text; the only `dangerouslySetInnerHTML` is the static design-token stylesheet.
- **Logging:** cookie, authorization and set-cookie headers redacted; request URLs carry no secrets; realtime logs role, scope id and rejection reason only; new `command` log lines carry command name, scope ids, actor kind, status and duration, never payloads; the worker logs SMTP errors, never message bodies.
- **Lifecycle (threat: "expired anonymous data deleted while still live"):** ADR-0013 — open connections and Devices count as activity; eligibility is re-checked atomically.
- **Input limits:** HTTP body 16 KiB; every boundary validated with the shared Zod schemas.

## Accepted / open (documented, not fixed)

- **Board links carry the token in the path** (`/b/<token>`, M1 design): it can appear in Cloudflare/proxy logs and browser history. Mitigations: per-Board, read-only, revocable, `no-referrer`, `noindex`. A fragment-based variant can follow if needed.
- **Direct LAN access to the host ports:** rate limits trust `CF-Connecting-IP`. Host ports 3100/4100 (ACC) and 3200/4200 (PRD) are reachable on the NAS LAN; a LAN client can set that header itself to evade rate limits. Recommendation: allow only the tunnel to reach the ports (firewall), or bind them to the interface cloudflared uses.
- **CSP allows `'unsafe-inline'` scripts and styles** (Next.js inline bootstrap). Nonce-based CSP is a later hardening step.
- **Lint tooling advisories** (`minimatch` moderate, dev-only via ESLint): not in any image; not exploitable without attacker-controlled glob patterns.
- **Passkeys/MFA** (OPEN_QUESTIONS #14) and **Device credential rotation** (#20) remain post-MVP decisions.
- **Audit/log retention** (#28) remains open beyond the short-lived records of ADR-0013.
