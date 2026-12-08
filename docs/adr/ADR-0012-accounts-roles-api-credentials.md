# ADR-0012 — Accounts, role bundles, temporary role links and API credentials (M6)

**Status:** Accepted (M6, decisions of 2026-12-08)

## Context

ADR-0007 fixes the credential families. M1–M5 implemented the anonymous Show/Event owner grants, Board shares and Devices. M6 adds account login/claim, collaboration (members, invitations, temporary role links), scoped API credentials and a platform support baseline. OPEN_QUESTIONS #12, #13, #15, #21, #39, #40 and #47 were decided before implementation.

## Decision

1. **Own authentication, no auth library (#12).** Opaque high-entropy tokens with a type prefix, only their SHA-256 hash stored in PostgreSQL, behind application ports. No dependency on Next.js or a hosted identity provider. Prefixes: `kls_` account session, `klm_` magic link, `klr_` role link, `kli_` member invitation, `kla_` API credential.
2. **Magic link login.** `POST /auth/magic-link` always answers the same (no account enumeration). A challenge is single-use (compare-and-set on `consumed_at`), expires after 15 minutes and is rate-limited per IP and per e-mail address. The link points to a web page that consumes the token only on an explicit POST (mail scanners that GET the link cannot burn it). The first successful login creates the Account. The link origin is always `KLOCKR_PUBLIC_URL`, never the request `Host` (host-header injection would leak tokens). Account sessions are HttpOnly `SameSite=Strict` cookies, valid 30 days, revocable (logout).
3. **E-mail via own SMTP (#13), sent by the worker.** The server writes an `email_outbox` row in the same transaction as the challenge; `apps/worker` delivers it via SMTP (`MAIL_TRANSPORT=smtp`, `SMTP_*`, `MAIL_FROM`) and clears the body after delivery. `MAIL_TRANSPORT=log` (local development only) prints the message instead. The provider stays an adapter.
4. **No workspace/team level in V1 (#15).** An Account owns Shows and Events directly through member grants; collaboration is per Show or per Event.
5. **Role bundles are data (#40).** A member grant or role link carries a role key; the role resolves to a permission list in `packages/domain`. Authorization never branches on role names.
   - **Owner:** everything in its scope, including `member.manage`, `role_link.manage`, `api.manage`.
   - **Master:** planning and live control including `lock.override`, Boards, shares, Devices and `role_link.manage`; not `member.manage`, `api.manage`.
   - **Operator:** live operation (`timer.control`, `item.control`, `message.send`, `lock.request`) plus read access; no structural edits.
   - **Viewer:** read only.
   - Event-scoped grants add the Event capabilities of the same bundle and cover every Show placed in the Event (as the anonymous Event owner grant does).
6. **Claiming.** Requires an authenticated Account AND a grant holding `show.claim` / `event.claim` (the anonymous owner grants). Claiming creates an Owner member grant, sets the ownership to `account` and clears the anonymous expiry. Claiming an Event also claims every anonymous Show placed in it (#47). Shows claimed by another Account stay theirs. The anonymous cookie stays valid until it expires on its own. Claiming twice by the same Account is idempotent; by another Account it is a conflict. Anonymous Events keep the 8-day cookie lifetime; claiming is the path for multi-day events (#47).
7. **Temporary role links.** Default expiry 24 hours, configurable up to 7 days, label, revocable, regenerable; no PIN in V1. A role-link session is visibly marked as temporary access. Anonymous owners may issue role links (live staff need no account); member invitations and API credentials require a claimed scope.
8. **API credentials (#21).** One token per integration, created only by an Account with `api.manage` on a claimed Show/Event. Scopes from a closed list: `show.read`, `timer.control`, `item.control`, `message.send`. Effective permissions are the intersection of the scopes and what the scope owner allows. Commands require an idempotency key; `expectedRevision` is optional. Board, Device, role-link and session credentials are never accepted as API credentials.
9. **Request Unlock (#39)** is delivered in-app to everyone holding `lock.manage` on the target (realtime + badge); no e-mail in V1.
10. **Platform Admin bootstrap.** V1: Platform Admins are the Accounts whose e-mail is listed in `KLOCKR_PLATFORM_ADMINS`. Support starts read-only; impersonation is explicit, bannered and audited. **V1.1** replaces this with a real Platform Admin login and management (not configuration-based).

## Consequences

- `access_grants` gets the kinds `member`, `role_link`, `api_credential`; member grants have no token.
- A role link never carries `role_link.manage`, `member.manage`, `api.manage` or the claim capabilities, whatever its role: temporary access cannot hand out further access.
- A member invitation is accepted by possessing its e-mailed token, which proves control of the address: accepting signs that Account in (created on first use). A scope always keeps at least one Owner.
- The authorizer resolves an Account actor to all its active grants and permits when any one of them does.
- The worker needs database access and SMTP configuration on ACC/PRD.
- ADR-0011's anonymous Event owner grant stays; claiming adds an account path next to it.
- API credentials (6c) store their scopes on the grant (`api_scopes`); they belong to the scope, not to the Owner who created them, and keep working when Owners change until revoked. A bearer header on the Show endpoints switches off the cookie fallback, so a bad token never silently acts as the browser's principal. V1 offers integrations HTTP only (state polling + commands), no realtime connection.
- Platform support (6d): impersonation is a separate Account session flagged `impersonated_by`, carried in its own cookie and bound to the admin's own session in the same browser; it lasts at most one hour, requires a reason, cannot target a Platform Admin and ends on exit or sign-out. Audit actors carry `impersonatedBy`; support actions without a Show/Event scope go to `platform_audit_events`. The support actor `platform_admin` holds no grants.
