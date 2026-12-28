# Security model

## Threats worth designing for

- guessed/leaked Board share URLs;
- control link accidentally shared as display link;
- leaked temporary role links;
- stolen persistent Device credential;
- stolen anonymous management grant;
- magic-link abuse/replay;
- anonymous Show spam;
- replayed external API commands;
- stale concurrent Master writes;
- unauthorized emergency unlock;
- unauthorized/hidden support impersonation;
- XSS via Queue notes/messages/Board content;
- expired anonymous data being deleted while still live;
- secret leakage through logs.

## Access separation

Use distinct credentials/grants for:

- user/account session;
- anonymous Show management;
- temporary scoped role access;
- public/read-only Board share;
- paired Device;
- external API client;
- Platform support/impersonation context.

Never make a human-readable URL path itself the authority.

## Share grants

- cryptographically random opaque token;
- minimal Board/data/operation scope;
- Board shares read-only by default;
- revocable;
- optional expiry/PIN;
- preferably store hashed representation for long-lived secrets.

## Temporary role links

- explicit permission bundle/scope;
- expiry and revocation;
- visually identify temporary-access sessions;
- never reuse a Board token as a control token.

## Device pairing

Pairing code:

- short-lived;
- rate-limited;
- one-time claim;
- not the persistent credential.

After pairing, issue a revocable persistent credential bound to Device identity/scope.

## Magic links

- single-use or replay-resistant;
- short expiry;
- rate-limited requests;
- do not reveal whether arbitrary email addresses are registered more than necessary;
- consume/rotate state on successful login/claim.

## RBAC

All server-side mutations check capability and scope. UI hiding is never authorization.

Emergency lock override is a separate high-impact permission and creates an audit event.

## Platform support

Read-only support inspection should be preferred before impersonation. Impersonation must be explicit, visually persistent and audited. Do not provide an invisible normal-path God mode.

## Anonymous creation

Protect with rate limiting/abuse controls. Do not force login solely as an anti-abuse shortcut unless product policy changes.

## Content safety

Render user-entered notes/messages/titles safely:

- escape/sanitize HTML;
- do not inject arbitrary scripts/styles into Boards;
- if rich text is later supported, use an allowlist.

## API replay/idempotency

External mutation commands support idempotency keys. Sensitive API credentials are revocable and never written to normal application logs.

## Logging

Log IDs and structured metadata, not secret tokens. Redact Authorization headers and share/device/role-link credentials.

## Cleanup

Anonymous cleanup verifies expiry, active-use protection and grace/safety policy before deletion. Worker cleanup is idempotent and must never remove an actively live Show.

## Implemented in M1

- **Credentials:** 256-bit CSPRNG secrets, base64url, type-prefixed (`klo_` owner, `klb_` board). Only SHA-256 hashes are stored (`access_grants.token_hash`); appropriate because the secrets are high-entropy. A token presented on the wrong channel (board token as owner credential or vice versa) is rejected.
- **Grants** (`access_grants`): `anonymous_owner` scoped to one Show (`show.read`, `timer.control`, `board.share`) and `board_share` scoped to one Board (`board.read` only). Authorization is the pure domain rule `grantPermits` (capabilities + scope), never grant/role names.
- **Owner credential in the browser:** HttpOnly, `SameSite=Strict`, `Path=/` cookie per Show (`Secure` when `COOKIE_SECURE=true`). The Show id in the operator URL grants nothing; other browsers get a "no control access" page. Commands require JSON bodies, which together with SameSite=Strict blocks cross-site request forgery.
- **Board link:** `/b/<board token>`; the page sets `referrer: no-referrer` and `noindex`. The Board has no management data, no expiry warnings and cannot reach any mutating endpoint.
- **Cross-Show probing:** a command for another Show's item via your own Show id returns `not_found`.
- **Rate limits:** Show creation 20/min/IP, board state 120/min/IP, realtime handshakes 120/min per client (in-process; one server instance; M7: 60 → 120). Since M7 the client is identified by `CF-Connecting-IP` (Cloudflare), falling back to the socket/proxy address; the server must only be reachable through the tunnel.
- **Logging:** cookie, authorization and set-cookie headers are redacted; realtime logs contain role, Show id and rejection reason only.
- Not yet: credential revocation UI, PIN/expiry on board links, cleanup of expired anonymous Shows (worker), CSP headers.

## Implemented in M2

- New capabilities: `queue.read`, `queue.manage` (structure, content, overrides), `item.control` (current, END / NEXT), `show.manage` (Show defaults). `anonymous_owner` bundles all of them for its own Show; `board_share` still has only `board.read`. Each Queue command declares its capability (`permissionFor()` in `packages/application/src/queue/queue-commands.ts`); no role-name checks.
- A board token can never send commands: the commands endpoint only accepts the owner cookie (a bearer board token gets 401), and the application layer denies board actors independently (tested at unit, server and PostgreSQL level).
- Board projections contain only the current item's title/subtitle, effective thresholds and timer — never notes, tags, other items or management data. User text is rendered as React text (escaped), never as HTML.

## Implemented in M3

- Capabilities `schedule.read`, `schedule.manage`, `lock.manage`, `lock.request`, `lock.override`, `audit.read` (bundled in `anonymous_owner`; never in `board_share`).
- Locks are enforced in the application layer before the domain operation, atomically with the change (same aggregate). Emergency Override is never implicit: the client must resend the command with an explicit reason, the server checks `lock.override`, and the audit record is written in the same transaction as the overridden change.
- The audit trail is only readable with `audit.read` via the owner credential; board tokens get 401/403.

## Implemented in M4

- Board projection is filtered **server-side** before anything reaches the display browser: source Queues only, audience visibility, notes only when explicitly published to the audience *and* the Notes component is enabled, data only for enabled components, Messages only for the Board's audience/id. No audit, lock details, unrelated Queues or management metadata are sent. The React UI is not the security boundary (E2E asserts the raw token response does not contain hidden items).
- Board share tokens are per Board (hashed at rest) and grant `board.read` only; a Board token cannot read Show State or mutate anything.
- Message text is plain text (≤ 120 chars), rendered as text, never HTML.
- New management commands are permission-gated by capability (`queue.create`, `queue.delete`, `relation.manage`, `board.manage`, `message.send`) and go through the same lock gate and audit as earlier commands.

## Implemented in M5

- Event scope: `anonymous_event_owner` grant (hashed token in an HttpOnly cookie) covers the Event and Shows placed in it; attaching a Show requires owner access to both. See ADR-0011.
- Devices: separate credential (`kld_`, SHA-256 hash), never accepted as owner/Board-share credential, read-only access to the assigned Board inside its scope (re-checked on every read); revocation is final and cuts live connections. Pairing codes: 10 min, one-time, hashed, redeemable only by an authenticated manager; the display claims with a separate 256-bit secret, once. Pairing endpoints are rate limited.
- Share links: labelled, listable, revocable; revocation is immediate for HTTP and realtime.
- Event/Room Boards use the same server-side scoped projection as Show Boards (audience filtering, no hidden items, no management metadata).
- All new management actions are capability-checked and audited (Event, Room, Show move/duplicate, Device pair/assign/revoke, share create/revoke).

## Implemented in M6 — slice 6a

- Magic links: 15 min, single use, hashed at rest, consumed only by an explicit POST (link scanners do not burn them), token in the URL fragment (never sent to the server by the browser or in a Referer; the verify page uses `no-referrer` and removes it from the address bar).
- Link base comes from `KLOCKR_PUBLIC_URL`, never from the request Host (no Host-header poisoning).
- No account enumeration: the request endpoint always answers 202; per-address limit (5/hour) plus per-client rate limits on request and verify.
- `returnTo` is restricted to relative paths (no `//`, backslashes or control characters).
- Session cookie HttpOnly, SameSite=Strict, Secure in production; sessions hashed and revocable (logout).
- Claim requires both a session and the anonymous owner capability; a Show/Event owned by another account cannot be claimed (409).
- SMTP requires TLS (STARTTLS) unless implicit TLS is configured; credentials only in the runtime environment.

## Implemented in M6 — slice 6b

- Role link and invitation secrets travel in the URL fragment only; the landing pages use `no-referrer` and remove the token from the address bar. Only hashes are stored.
- A redeemed role link lives in an HttpOnly, SameSite=Strict cookie scoped by name to its Show/Event and expiring with the link. Revocation closes open realtime connections at once (`access_revoked`); a removed or downgraded member's open connections are re-authorized immediately.
- Role links cannot escalate: no Owner role and none of the capabilities that hand out access.
- Invitations are single use (compare-and-set), expire after 7 days, are accepted only on an explicit click (mail scanners) and sign in only the invited address.
- Invitation e-mails use `KLOCKR_PUBLIC_URL`, never the request Host.

## Implemented in M6 — slice 6c

- API credentials: 256-bit `kla_` secrets, SHA-256 hash only, shown once, never logged; one per integration; revocation takes effect on the next request.
- Channel separation: a bearer header on the Show endpoints is authenticated only as an API credential (no cookie fallback), and an API credential is never accepted as a cookie, Board, Device or role-link credential — tested at application, server, PostgreSQL and E2E level.
- Replay: API commands require an idempotency key; bearer requests are rate-limited per client.
- Bearer credentials are not ambient (no CSRF exposure); management of credentials is cookie-only, SameSite=Strict.

## Implemented in M6 — slice 6d

- No invisible God mode: support is read-only by default; revocation and impersonation need an explicit action with a reason and are written to an append-only platform audit trail (`platform_audit_events`) as well as, for actions inside a Show/Event, its own audit trail.
- Impersonation session: separate HttpOnly SameSite=Strict cookie, valid only together with the admin's own session in the same browser (a stolen support cookie alone is worthless), only while the admin is still configured, at most 1 hour, ended explicitly or by sign-out; open realtime connections of the impersonation are closed on exit.
- A persistent `SUPPORT · IMPERSONATING` banner names the target, the admin and the end time on every page.
- Support inspection never returns secrets or token hashes; viewing a Show is itself audited.

## Implemented in V1.1 — slice 11f (security review)

- Review: `docs/reviews/2026-12-10-v1-1-security-review.md`.
- Per-member second-factor lockout: five wrong codes in a row lock sign-in and step-up for 15 minutes (on top of the per-client limit), audited `staff.code.locked`, persisted, cleared by a 2FA reset.
- Settings changes need step-up (ADR-0014); every step-up is audited (`staff.step_up`).
- Dev-only advisories (`esbuild`, `minimatch`) patched by overrides; `pnpm audit` clean.

## Implemented in V1.1 — slice 11e (System, Settings)

- Operational switches and outbox retry need `platform.settings` (Admin+) and a reason, and are audited (switches also need step-up since 11f). Pausing anonymous creation never touches existing Shows, grants or connections; signed-in users can still create.
- The maintenance banner is plain text (control characters removed, max 200), rendered as text — never HTML — and never on Speaker/Public Boards. The public notice endpoint exposes only the active banner and the pause flag.
- Given-up e-mails cannot be resent: their body (a sign-in secret) is erased after the last attempt. The outbox view shows recipients and subjects, never bodies.
- The backup service writes its status with the database credentials it already has; values go in as psql variables (no string interpolation into SQL).

## Implemented in V1.1 — slice 11d (abuse signals, audit search)

- Abuse counters never store an address: `sha256(daySalt:address)` with a random salt per UTC day that the worker deletes after the day, so stored hashes cannot be reversed or linked across days. Counters are kept 14 days. Signals never block anything by themselves (D7).
- Counter writes are fire-and-forget: a database problem is logged and never fails or delays the request (rate-limit refusals, handshakes, sign-in, Quick Timer creation).
- The audit search and CSV export are `platform.read`; the export is audited with its filters, capped at 10,000 rows, rate limited, and neutralises spreadsheet formulas (CSV injection). Audit details hold no secrets.
- Retention: platform audit two years, scoped audit with its scope (D8).

## Implemented in V1.1 — slice 11c (Shows/Events, access, account deletion)

- Soft delete, ownership transfer and account deletion/restore need a fresh second factor; bulk revoke and single revokes need `platform.access.revoke`. Every action carries a reason and lands in the platform audit (and, for transfers and revocations, in the scope's own audit with actor `platform_admin`).
- A soft-deleted Show/Event is unreachable for every credential (owners, role links, Board shares, Devices, API credentials); its open realtime connections are closed at once.
- A deleted account cannot sign in or be impersonated; no sign-in link is sent (no account enumeration). Its address stays reserved until purge; after purge platform audit records about it keep the id only.
- The access view and Show/Event pages never show secrets or token hashes.

## Implemented in V1.1 — slice 11b (account actions)

- Account actions need a reason and are audited; block/unblock and e-mail change also a fresh second factor. Staff never act on their own account; restricting staff needs `platform.staff.manage`; the last active Owner cannot be blocked.
- A block is enforced at every entry: no magic link (silently, no account enumeration), no sign-in or invitation acceptance, existing sessions rejected, realtime connections closed, API credentials paused while every owner of their scope is blocked.
- E-mail change: the new address must confirm with a single-use 256-bit link (hash stored, 24 h, fragment only, explicit click), the old address is told; the unique address is re-checked atomically on confirmation.
- Viewing an account's details is itself audited.

## Implemented in V1.1 — slice 11a (platform staff login, ADR-0014)

- Platform staff need a second factor: TOTP (RFC 6238, SHA-1, 6 digits, ±1 step) or a one-time recovery code, on top of the magic-link Account session. Each TOTP time step is accepted once (replay protection).
- TOTP secrets are sealed with AES-256-GCM under `KLOCKR_SECRET_KEY` (per environment, never in the repository; a malformed key stops the server at startup). Recovery codes are stored as SHA-256 hashes; codes and secrets are shown once and never logged or returned by any list.
- Platform session: own HttpOnly SameSite=Strict cookie (`klx_` secret, hash only), valid only together with the Account session it was opened in, idle timeout 30 minutes, absolute 12 hours; signing out of the Account ends it.
- Step-up: staff management (and regenerating recovery codes) needs a second-factor confirmation younger than 10 minutes, enforced server-side.
- Brute force: per-client rate limit on code endpoints plus a pause after 5 wrong codes per Account in 5 minutes.
- Least privilege: Support / Admin / Owner capability bundles; staff cannot change their own access; the last active Owner is protected; suspension or removal ends platform sessions and impersonations at once; staff cannot be impersonated.
- `KLOCKR_PLATFORM_ADMINS` only bootstraps the first Owner; the System panel warns while it stays set. Break-glass: `node dist/platform-cli.js reset-2fa <email>` with server access, audited as `system:cli`.
- Not yet: passkeys (OPEN_QUESTIONS #14), QR code for setup (the key is shown as text and as an `otpauth://` link).

## Implemented in M7 — slice 7b (security review 2026-12-09)

Review: `docs/reviews/2026-12-09-m7-security-review.md`.

- Central server error handler: unexpected errors are logged with the request id and answered generically (`internal`), never with internals; client errors keep their status in the API error envelope.
- Realtime DoS advisories fixed (`engine.io` ≥ 6.6.13, `ws` ≥ 8.23.0 via pnpm overrides); Socket.IO frames capped at 16 KiB.
- Web hardening headers: same-origin CSP, `frame-ancestors 'none'` / `X-Frame-Options: DENY` (read-only Board links `/b/*` may be embedded), `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS. API responses `Cache-Control: no-store`.
- Form-encoded or malformed bodies on commands are refused (415/400), covered by tests (CSRF boundary).
- Rate limits (HTTP and realtime handshakes) are keyed per real client via `CF-Connecting-IP`, not the tunnel's socket address or the client-controllable `X-Forwarded-For` (slice 7d).
- Accepted risks: Board token in the URL path, rate-limit header trusted on LAN-reachable ports (restrict to the tunnel), inline scripts in the CSP (Next.js), dev-only lint advisories.

## Demo Events (ADR-0015, step 1)

- Off unless `KLOCKR_DEMOS=true`: the routes are not registered.
- The link secret is in the URL fragment, stored as a hash, and shown once. Board links are derived from it with HMAC-SHA256 per Board; only their hashes are stored. QR codes are drawn in the browser, without another service.
- A restart is refused for every Event without a demo marking and for every other role link; it never deletes a Show and never writes to one outside the Event.
- Open and restart are limited to 30 requests a minute per client. The marker cookie `klockr_demo_…` is readable and holds no secret. Demo pages are noindex.
- Self-service (step 3): anyone may make a demo Event where demos are on. Limits: five per client address per 24 hours, 50 alive in total; counted as abuse signal `self_service_demo` (hashed client, no address stored). Two switches close it: "Self-service demos" and "Pause anonymous creation". The audit record has no visitor data.
- Own Event (step 4): needs the live demo link and `event.manage`, copies only that demo, and obeys "Pause anonymous creation" and 20 requests a minute per client. The audit of the new Event records `event.create_from_demo` without the demo's customer.
- Step 2: a new link revokes the previous secret and the Board links derived from it, and cuts off their connections; withdrawing does the same and deletes the Event. The mail with the link goes through the outbox (body erased on delivery). The customer's address is not in the audit trail.
