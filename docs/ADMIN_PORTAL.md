# Platform Admin / Support Portal

The Platform Admin surface is product/platform management and is explicitly distinct from customer Account Admin and production Master.

## Separation of authority

```text
Platform Admin        KLOCKR platform/support
Account/Event Admin   customer ownership/administration
Master                live production planning/control
Operator              focused live operation
```

Platform roles must not leak into normal Event/Show RBAC.

## Support behavior

Support follows a least-privilege progression:

1. inspect platform metadata/status in read-only support mode;
2. inspect lifecycle, connectivity, grant/device status and safe diagnostics;
3. only when necessary and authorized, explicitly impersonate a user.

### Impersonation

Impersonation is never invisible normal-path God mode.

Requirements:

- explicit start action;
- persistent visible `SUPPORT / IMPERSONATING` state;
- actor and target user recorded;
- start/end timestamps audited;
- sensitive actions during impersonation remain attributable;
- easy exit back to Platform Admin context.

## Platform capabilities

The architecture must support:

- users/accounts;
- anonymous Shows;
- expiry/cleanup queue;
- Devices and credentials;
- share/temporary-role/API grant revocation;
- system/realtime health;
- abuse/rate-limit investigation;
- read-only support inspection;
- audited user impersonation;
- audit inspection;
- later licensing/subscriptions and feature flags.

## V1 architectural requirement

Even if the polished Admin Portal is staged later, services/data must allow authorized platform staff to:

- inspect anonymous Show lifecycle;
- safely clean expired unclaimed Shows;
- never delete an actively used Show;
- revoke compromised share/device/role/API access;
- diagnose operational failures using IDs/logs;
- use read-only support mode before impersonation;
- audit emergency lock overrides and support impersonation.

## Implemented in V1 (M6 slice 6d)

- Platform Admins: e-mail addresses in `KLOCKR_PLATFORM_ADMINS` (V1.1: real Platform Admin login, OPEN_QUESTIONS #51).
- `/platform`: platform overview, account and Show search, Show inspection (grants without secrets, audit tail), support revocation of any grant with a reason, platform audit trail.
- Impersonation: explicit start with a reason, 1 hour, persistent `SUPPORT · IMPERSONATING` banner, Exit back to `/platform`, start/end and every action audited (`impersonatedBy`), never another Platform Admin.
- M7 slice 7a: **Anonymous cleanup** panel in `/platform` — anonymous Shows/Events near or past expiry with their lifecycle state (active, expiring soon, expired · protected, due for cleanup, deleted) and, for soft-deleted ones, the purge date; **Restore…** with a reason (audited). Automatic soft deletes and purges appear in the support audit trail as "automatic cleanup"; Show search marks soft-deleted Shows.
- M7 slice 7b: **System** panel — server version/uptime, database readiness, worker heartbeat (`ok`/`stale`), realtime connections per role, rejected handshakes, command results per HTTP status and p50/p95 latency.
- Not yet: Device revocation in the portal, abuse/rate-limit investigation, licensing/feature flags.

## V1.1 (slices 11a–11f implemented)

The V1.1 design — staff login with mandatory second factor, staff roles, full account/Show/Event/Device/access management, abuse signals, audit search, system/backup/outbox view and operational switches — is in `docs/V1_1_PLATFORM_ADMIN.md` and ADR-0014 (decisions accepted 2026-12-09: OPEN_QUESTIONS #51–#60).

Slice 11a (2026-12-10): staff Accounts with roles Support / Admin / Owner, mandatory TOTP with recovery codes, platform session bound to the Account session, step-up for staff management, bootstrap via `KLOCKR_PLATFORM_ADMINS` only while no Owner exists, Platform staff panel, break-glass CLI. The existing panels now follow the staff role (e.g. Restore needs Admin).

Slice 11b (2026-12-10): portal frame with a navigation rail (Dashboard, Accounts, Shows, Lifecycle, Audit, System, Staff — each its own page under `/platform/…`); Dashboard with counts, "needs attention" (database, worker, configuration warnings) and the latest platform actions; Accounts list (search by e-mail or id, filter all/blocked/staff, 50 per page) and an account page (profile, Shows/Events, active sessions, API credentials of owned scopes, pending address change, audit; viewing it is audited) with the actions sign out everywhere (Support+), block/unblock and change e-mail (Admin+, fresh second factor) and impersonate. Account deletion moved to 11c.

Slice 11c (2026-12-10): **Shows & Events** list (search by title/name, id or owner e-mail; filter Shows/Events and saved/anonymous/deleted) and a page per Show/Event (owners, live impact: running timers, Devices online, Boards; Queues/items/Rooms; Shows of an Event; every grant; Devices; audit; viewing is audited) with: revoke one grant or Device, revoke all of one type (Support+), transfer ownership (Admin+, fresh second factor; previous owner stays Master or loses access; both told by e-mail), soft delete / restore (Admin+, fresh second factor; restorable 30 days). **Access** page: every credential family platform-wide (owner links, members, role links, Board shares, API credentials, Devices) with type/status filters, search by Show/Event or account e-mail, revoke one. **Account deletion** on the account page with a decision per Show/Event the account owns alone (transfer or delete with it), **restore** within 30 days; the worker purges after 30 days. Lifecycle also lists Shows/Events deleted by staff and deleted accounts.

Slice 11d (2026-12-10): **Abuse** page — busiest clients per day (day-salted hashes, no addresses; counts over their threshold in amber), Accounts creating or claiming many Shows/Events (24 h / 7 days), sign-in links per address (24 h), platform totals per day (14 days); the dashboard lists abuse signals under "needs attention". **Audit** page is now a search over the platform trail and every Show's/Event's trail (source, actor family, text, action prefix, period; impersonated actions marked) with CSV export (audited). The worker purges abuse counters (14 days) and platform audit (2 years).

Slice 11e (2026-12-10): **System** adds the last backup and weekly restore test (written by the backup service; OK / failed / overdue / never reported) and the e-mail outbox (queued, retrying, given up, sent, failing messages with their error; retry one or all, Admin+). New configuration warnings: no `KLOCKR_PUBLIC_URL`, and HTTPS while the worker does not send mail over SMTP. **Settings** (Admin+ to change, reason required, audited): a maintenance banner shown in Operator/Master/Event views — never on Boards — with an optional end time, and **pause anonymous creation** (new Quick Timers/Events need an account; running Shows are untouched).

Slice 11f (2026-12-10): changing a Setting asks for a fresh second factor; after five wrong authenticator codes in a row a staff member's code entry is locked for 15 minutes (audited, cleared by a 2FA reset); every step-up appears in the platform audit. Security review: `docs/reviews/2026-12-10-v1-1-security-review.md`.

## Demos (ADR-0015)

`/platform/demos`, only where `KLOCKR_DEMOS` is on: make a demo Event for a customer and copy its link (shown once, valid 14 days); the list shows when each demo was last opened and when its link ends.
Step 2: mail the link instead of copying it, make a new link (the old one stops), extend to 14 days from now, or withdraw at once.
Step 3: demos that visitors start from the homepage are listed as **Self-service** while they work, and can be withdrawn. **Settings** → Self-service demos pauses the offer; **Abuse** counts the demos started.
Step 4: choose Dutch or English content for a new demo; the mail follows.
