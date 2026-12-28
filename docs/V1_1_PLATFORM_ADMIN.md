# V1.1 — Platform Admin & Support Portal (design)

Status: **Accepted design** (decisions D1–D10 taken 2026-12-09). Slices **11a–11f implemented** (2026-12-10). Decisions are tracked in §10 and OPEN_QUESTIONS #51–#60 (D1–D9 = #52–#60, D10 = #54/#51); the login/roles decision is recorded in `docs/adr/ADR-0014-platform-staff-login-roles.md`.

Builds on: `docs/ADMIN_PORTAL.md` (principles, what V1 delivered), `docs/SECURITY_MODEL.md` (platform support), ADR-0007 (grant families), ADR-0012 (accounts, V1 admin bootstrap), ADR-0013 (lifecycle). Product source: `FUNCTIONAL_DESIGN.md` §45 ("De precieze invulling wordt later ontworpen" — this document is that design).

## 1. Goal

One place where KLOCKR platform staff can **see and manage everything on the platform** — accounts, Shows, Events, Devices, every kind of access, lifecycle, abuse, audit and system health — with a real staff login instead of an e-mail list in configuration, and with support work that is least-privilege, visible and audited.

V1.1 (or V1.2) is the release that goes to PRD; the portal must therefore be safe to use on production data.

### Non-goals (V1.1)

- billing, subscriptions, invoices, plans (FEATURE `later`; architecture stays prepared);
- customer-facing account/team administration (Accounts own Shows/Events directly, OPEN_QUESTIONS #15);
- generic feature-flag framework (only the two operational switches in §5.9);
- IP blocking inside KLOCKR (edge protection stays with Cloudflare);
- editing Show content as staff (that is impersonation or the customer's own Master).

## 2. Principles (unchanged, now made concrete)

1. **Separation of authority.** Platform staff roles are not Show/Event roles and never appear in Show/Event RBAC. A staff member's own Shows work exactly like any customer's.
2. **Least privilege, step by step.** Read-only inspection → reasoned action on access/lifecycle → impersonation as last resort.
3. **No invisible God mode.** Every staff action that changes something needs a reason and is written to the append-only platform audit trail; impersonation keeps its permanent banner.
4. **Capabilities, not role names.** Staff roles are bundles of platform capabilities (CLAUDE.md §5); code checks capabilities.
5. **Never break a live show silently.** Staff actions that would affect a running Show (blocking its owner, revoking a Board share/Device, deleting) show the live impact first and require an explicit confirmation.
6. **No secrets on screen.** Tokens, hashes and TOTP secrets are never displayed or exported.

## 3. Staff roles and capabilities (proposal)

| Capability                                                          | Support | Admin | Owner |
| ------------------------------------------------------------------- | :-----: | :---: | :---: |
| `platform.read` — dashboard, search, inspect, audit, system         |    ✓    |   ✓   |   ✓   |
| `platform.impersonate` — impersonate an account (reason, 1 h)        |    ✓    |   ✓   |   ✓   |
| `platform.access.revoke` — revoke shares, role links, API keys, Devices, sessions |    ✓    |   ✓   |   ✓   |
| `platform.lifecycle` — restore / soft-delete Shows & Events          |         |   ✓   |   ✓   |
| `platform.account.manage` — block/unblock, change e-mail, delete     |         |   ✓   |   ✓   |
| `platform.ownership.transfer` — move a Show/Event to another account |         |   ✓   |   ✓   |
| `platform.settings` — maintenance banner, emergency switches         |         |   ✓   |   ✓   |
| `platform.demo.manage` — make demo Events (ADR-0015)                 |         |   ✓   |   ✓   |
| `platform.staff.manage` — invite/remove staff, change staff roles    |         |       |   ✓   |

Rules: there is always at least one active Owner; staff cannot change their own role; staff cannot impersonate other staff (as today); a staff member who is blocked as a customer loses staff access too.

## 4. Staff login (see ADR-0014)

- **Identity:** staff are normal Accounts (same magic-link sign-in) with a row in `platform_staff` (role, status, who added them, when).
- **Second factor, mandatory for staff:** TOTP (authenticator app) with one-time recovery codes. Entering `/platform` requires a **platform session**: own session cookie, bound to the account session, short lifetime (idle 30 min, absolute 12 h), created after the TOTP check.
- **Step-up:** dangerous actions (delete, ownership transfer, staff changes, block) need a TOTP confirmation if the last one is older than 10 minutes.
- **Bootstrap / break-glass:** `KLOCKR_PLATFORM_ADMINS` stops being the source of truth. It becomes a bootstrap list: while the platform has **no active Owner**, a listed account can enrol itself as Owner (with TOTP). Once an Owner exists the variable has no effect (and the System panel warns while it is still set).
- **Staff management:** Owners invite staff by e-mail (existing invitation/outbox machinery); the invitee signs in, enrols TOTP and becomes active. Remove/suspend ends all platform sessions and impersonations immediately.
- **Secrets:** TOTP secrets encrypted at rest with a new server secret `KLOCKR_SECRET_KEY` (32 bytes, per environment, never in the repo); recovery codes stored as hashes.
- **Later (not V1.1):** passkeys/WebAuthn as an alternative second factor (OPEN_QUESTIONS #14).

## 5. Portal information architecture

`/platform` keeps its URL, gets the V2 app chrome (logo, header, clock) and a **left navigation rail** instead of one long page. Every list has search, filters and paging; every detail page has an "Audit" tab scoped to that object.

### 5.1 Dashboard

Counts (accounts, claimed/anonymous Shows and Events, Devices online, live Shows now), system status summary, open items needing attention (worker stale, backup older than 26 h, failed e-mails, abuse signals), latest staff actions.

### 5.2 Accounts

- List/search by e-mail, id; filters: blocked, deleted, staff, created/last-seen range.
- Detail: profile (e-mail, created, last sign-in), owned Shows/Events, memberships, active sessions, API credentials of owned scopes, recent activity, audit.
- Actions: **sign out everywhere** · **block / unblock** (reason) · **change e-mail** (confirmation link to the new address, old address notified) · **delete account** (see §6; slice 11c, together with ownership transfer) · **impersonate** (unchanged rules).

### 5.3 Shows and Events

- Search across Shows **and Events** (title/name, id, owner, anonymous/claimed, deleted, live now).
- Show detail (today's inspect, plus): Queues/items count, Boards, Devices, all grants, live status (running timers, connected clients), lifecycle, audit.
- Event detail: Rooms, Shows per Room, Event Boards, Devices, grants, members, lifecycle, audit.
- Actions: **revoke access** (per grant or in bulk), **transfer ownership** to another account (§6), **soft-delete / restore** (reason; restore within 30 days as ADR-0013), open the customer view via impersonation.

### 5.4 Devices & access

One cross-platform view of every credential family (ADR-0007): owner cookies (anonymous), member grants, role links, invitations, Board shares, Devices, API credentials, account sessions. Filters: type, scope, account, status (active/expired/revoked), last used. Actions: revoke one, revoke all of a type for a scope or an account. Devices show name, scope, assigned Board, last seen, online.

### 5.5 Lifecycle

Today's Anonymous cleanup panel, plus manually soft-deleted scopes and deleted accounts in their 30-day window, with purge dates and Restore.

### 5.6 Abuse

Signals, not automation:

- top creators in the last 24 h / 7 days (anonymous Shows/Events per client, Shows per account);
- rate-limit and handshake rejections per client over time;
- accounts with failed sign-in/magic-link floods.

Client identity is the `CF-Connecting-IP` **hashed with a rotating daily salt** (no raw IP stored), counters kept 14 days. Actions available from a signal: block the account, revoke its access, flip the emergency switch "pause anonymous creation" (§5.9).

**As implemented (11d):** the salt is random per UTC day and stored in `abuse_salts`; the worker deletes it once the day is over, after which that day's hashes match no address any more. Consequence: a client can only be followed **within one day** — per-client tops are per day, not "7 days"; per-account tops are over 24 h and 7 days. Counted kinds: anonymous Shows, anonymous Events, rate-limited requests (429), refused realtime handshakes, sign-in links requested, failed sign-ins. Sign-in link floods per e-mail address come from the magic-link records (24 h). Thresholds that mark a signal (per client per day: 30 anonymous Shows, 10 anonymous Events, 100 rate limited, 500 handshakes refused, 20 sign-in links, 20 failed sign-ins; 10 links per address in 24 h; 50 Shows/Events per account in 7 days) only colour the view and raise a dashboard item — nothing is blocked automatically. Recording never fails or slows the request that caused it. "Pause anonymous creation" arrives with 11e; until then act from the account page.

### 5.7 Audit

Search the platform audit trail and per-scope audit together: filters on actor (staff, account, system), target, action, period; impersonated actions marked; CSV export of a filtered result (no secrets). Retention per §10 decision D8.

**As implemented (11d):** filters source (platform / Shows & Events), actor family (staff, accounts, system, other = links, shares, Devices, API credentials), text (actor e-mail/id, target id, Show/Event id or title), action prefix, period; 50 per page. CSV export of at most 10,000 records, cells that would start a spreadsheet formula are prefixed with `'`; every export is itself audited (`support.audit.export` with its filters). Retention job: platform audit older than two years is deleted; a scope's own audit lives as long as the scope and is purged with it (which already lies 30 days after its soft delete).

### 5.8 System

Today's System panel, plus: **backups** (last successful backup and restore test, size, age — read from a status the backup service writes), **e-mail outbox** (queued, sent, failed with transport error; retry failed), configuration warnings (bootstrap admin list still set, missing `KLOCKR_PUBLIC_URL`, SMTP in `log` mode on PRD).

**As implemented (11e):** after every run the backup service upserts its result into `backup_status` with `psql` (one row per kind, `backup` and `restore_test`: last run, ok, last success, file, size, detail); a missing table only prints a note, so an old database never fails a backup. The page rates each as OK, failed, overdue (backup older than 26 h — the container healthcheck's limit — or restore test older than 8 days) or never reported. Outbox: queued, retrying, given up (24 h), sent (24 h) and the undelivered messages that failed at least once with their transport error. **Retry** (`platform.settings`) only makes messages that are still being retried due now; messages that were given up cannot be resent, because their body (often a sign-in link) is erased — the recipient requests a new link. Warnings: `public_url_missing`, and `mail_not_sent` when the public URL is HTTPS but the worker's `MAIL_TRANSPORT` (reported in its heartbeat) is not `smtp` — this covers "log mode on PRD" without the server knowing which environment it is.

### 5.9 Settings (operational switches only)

- **Maintenance banner:** a short text shown in Operator/Master/Event views (never on Speaker/Public Boards), with optional end time.
- **Pause anonymous creation:** temporarily refuse new anonymous Quick Timers/Events (abuse emergency); existing Shows keep working; signed-in users can still create.
- **Self-service demos** (ADR-0015, step 3; only where demos are on): temporarily stop offering visitors a demo on the homepage; running demos continue. Audited as `settings.self_service_demos.pause|resume`.

**As implemented (11e, step-up added in 11f):** both live in `platform_settings` with who changed them and when; every change needs `platform.settings` (Admin+), a reason and a fresh second factor (ADR-0014), and is audited (`settings.maintenance.set|clear`, `settings.anonymous_creation.pause|resume`). Banner text is 1–200 characters, control characters removed, rendered as plain text; the end time must lie in the future. The public `GET /api/v1/notice` serves the active banner; the Show and Event frames fetch it on load and every 5 minutes (Boards never do). While creation is paused `POST /shows` and `POST /events` answer `503 creation_paused` unless the request carries a valid Account session.

### 5.10 Staff (Owner only)

List of staff with role, status, 2FA enrolled, last platform sign-in; invite, change role, suspend, remove; guard "at least one Owner".

## 6. Account and ownership rules (proposal)

- **Block:** the account cannot sign in; its sessions and platform sessions end; API credentials of its Shows/Events stop authenticating while every owner of that Show/Event is blocked (refined 2026-12-10: credentials belong to the scope, not the person). **Its Shows/Events keep running**: Board shares, Devices and existing role links keep working, so a live production is never cut off by a support action. The block screen shows which live scopes are affected. (Decision D4, accepted.)
- **Delete:** soft delete for 30 days (restorable), then purge. Before deleting, staff choose per owned Show/Event: **transfer** to another account or **delete with the account**. Memberships in other scopes are removed. Audit records keep the account id, not the e-mail, after purge.
- **Delete — as implemented (11c):** a Show placed in an Event is never deleted on its own (delete the Event, or transfer the Show); platform staff must be removed from staff before their account can be deleted; nobody deletes their own account here. The address stays reserved during the 30 days (sign-in links are not sent). **Restore** brings back the account, the memberships the deletion removed and the Shows/Events deleted with it; transfers made by the deletion are final. After purge, platform audit records about the account keep its id but no e-mail address.
- **Ownership transfer:** target must be an existing account; the previous owner becomes Master member (or is removed — option in the dialog); both are notified by e-mail; audited.
- **E-mail change:** new address must confirm; both addresses are notified.

## 7. Data model (additive, sketch)

- `platform_staff` (account_id, role, status, totp_secret_encrypted, totp_enrolled_at, recovery_codes_hashed, added_by, timestamps)
- `platform_sessions` (hash, account_id, created/last_used/expires, last_step_up_at)
- `accounts`: `blocked_at`, `blocked_reason`, `deleted_at`
- `platform_settings` (key, value, updated_by, updated_at)
- `abuse_counters` (day, client_hash, kind, count) — 14-day retention by the worker
- `backup_status` written by the backup service (or a status file the server reads)
- indexes on audit tables for actor/target/time search

All migrations additive; the worker gets purge jobs for deleted accounts and abuse counters.

## 8. Security notes

- Platform endpoints keep their own rate limit and are only reachable with a platform session.
- Step-up and reasons are enforced server-side, not only in the UI.
- Impersonation unchanged (bound cookie, 1 h, banner, `impersonatedBy`), now gated by `platform.impersonate`.
- Staff actions on a live scope show live impact before confirming.
- Security review of the slice set before PRD (as M7).

## 9. Proposed slices

| Slice    | Content                                                                                      |
| -------- | -------------------------------------------------------------------------------------------- |
| **11a** ✓ | Staff model, roles/capabilities, TOTP + recovery codes, platform session, step-up, bootstrap, Staff page |
| **11b** ✓ | Portal shell (rail, V2 chrome), Dashboard, Accounts list/detail and account actions (sign out everywhere, block/unblock, e-mail change, impersonate) |
| **11c** ✓ | Shows/Events search + detail, ownership transfer, manual soft-delete/restore, **account deletion** (moved from 11b: it needs transfer and soft-delete per owned scope), Devices & access view, bulk revoke |
| **11d** ✓ | Abuse signals, audit search/export, retention job                                             |
| **11e** ✓ | System (backups, outbox, warnings), Settings (maintenance banner, pause anonymous creation)   |
| **11f** ✓ | "MVP details" from V1.0 (§11), security review, E2E/a11y, docs                                |

Each slice: domain/application first, tests, docs, ACC acceptance — same working pattern as M0–M7.

## 10. Decisions (accepted 2026-12-09)

| #   | Question                                     | Decision                                                                                  |
| --- | -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| D1  | Staff second factor                          | TOTP mandatory for all staff in V1.1; passkeys later                                       |
| D2  | Staff roles                                  | Support / Admin / Owner as in §3                                                           |
| D3  | One portal or separate Admin and Support     | One portal `/platform`, sections gated by capability                                       |
| D4  | Effect of blocking an account on live Shows  | Sign-in, sessions and API keys stop; Boards, Devices and role links keep running           |
| D5  | Account deletion and owned scopes            | Soft delete 30 days; per scope transfer or delete; no orphaned scopes                       |
| D6  | Ownership transfer by staff                  | Allowed (Admin+), both parties notified                                                    |
| D7  | Abuse tooling depth                          | Signals + account actions + "pause anonymous creation"; hashed client ids, 14 days; no IP blocking |
| D8  | Audit retention (#28)                        | Platform audit 2 years; per-scope audit for the scope's lifetime (+30 days after purge window); container logs 14 days |
| D9  | Licensing / feature flags                    | Out of V1.1; only the two switches in §5.9                                                 |
| D10 | Bootstrap via `KLOCKR_PLATFORM_ADMINS`       | Only while no Owner exists; warn when still set                                            |

## 11. V1.0 "MVP details" to include

The product owner considers V1.0 not yet MVP-ready because of small details. Collect them here before slice 11f is planned. Already known candidates:

- OPEN_QUESTIONS #38 (rundowns past midnight), #48 (explicit current Show of a Room), #49 (Event dates in the Event timezone), #50 (Device scope when a Show joins an Event);
- remaining GUI points from `docs/reviews/2026-12-09-gui-brand-pass-v2.md` (Master inspector density, short timeline blocks, People pages);
- three moderate dev-dependency advisories.

_(Product owner: add the details you have in mind.)_

**Done in 11f (2026-12-10):** #38 rundowns past midnight (an earlier `HH:MM` reads as the next day, `+1` in Master), #49 Event dates in the Event timezone, #50 Show Devices listed (read-only) in the Event's Device list, #48 kept derived; the dev-dependency advisories are patched. Security review: `docs/reviews/2026-12-10-v1-1-security-review.md` (per-member second-factor lockout, step-up for settings, every step-up audited). The GUI points followed in the GUI pass of 2026-12-10 (denser Master inspector with foldable sections, timeline zoom and expanding short blocks, People and Plan an Event layout).
