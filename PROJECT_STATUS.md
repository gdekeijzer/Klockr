# Project status

## Phase

**V1.1 accepted on ACC and live on PRD (2026-12-10).** The product owner accepted V1.1 (slices 11a–11f + GUI pass) on ACC at `cf9590ef29d719714f66ef01b76ab906be959f76`; that SHA was promoted (`promote` workflow, tag `prd`) and installed as the first PRD deployment on `https://klockr.live` (`docs/DEPLOYMENT_UGREEN_PRD.md`; the data directory needs `chown 999:999`). Workflow: local checks → commit directly on `main` → push → verify CI + GHCR publish on `main` (PRs only on explicit request). PRD changes stay manual, by the operator.

## Next: V1.2 (scope to be decided by the product owner)

- Product decisions needed: Board corner room label (which name is public).
- Candidates before wider use: OPEN_QUESTIONS #22 (public API rate limits), #20 (Device credential rotation / offline validity), #29 (PRD RPO/RTO).
- Demo Events (ADR-0015): step 1 (template, portal page, demo page with QR codes, restart) accepted on ACC and step 2 (customer mail, new link, 48-hour reset on opening, extend, withdraw) delivered 2026-12-28; step 3 (self-service from the homepage, 48 hours, limits, switch in Settings) accepted on ACC; step 4 (English content, own Event from a demo, Event Timeline of all Rooms) delivered 2026-12-28, to be accepted on ACC; on ACC via `KLOCKR_DEMOS`, off on PRD until the product owner switches it on.
- SEO basics (2026-12-10): own robots.txt/sitemap, only `/` indexable on PRD (`KLOCKR_ALLOW_INDEXING`), product routes always noindex; operator adds the variable to the PRD/ACC Composer projects and turns off Cloudflare's managed robots.txt.
- Boards (2026-12-12): long timers fit the Board (container units, digits capped by length); a Board opens full screen in its own tab without a share link.
- PRD follow-up by the operator: bootstrap Owner set up and `KLOCKR_PLATFORM_ADMINS` cleared, restore test, off-NAS copy of the backups, SPF/DKIM for the sender domain.

## V1.0 (M0–M7)

M7 approved on ACC (2026-12-09) — V1 implementation plan (M0–M7) complete. Decisions: ADR-0013 (OPEN_QUESTIONS #10, #11, #27 resolved; #28 partly).

## V1.1 — Platform Admin & Support Portal (accepted 2026-12-10)

- V1.0 is on ACC but not yet considered MVP-ready by the product owner; PRD goes live with V1.1 or V1.2.
- Design: `docs/V1_1_PLATFORM_ADMIN.md`, ADR-0014; decisions D1–D10 accepted (OPEN_QUESTIONS #51–#60, #28).
- Planned slices 11a–11f (staff login/roles, portal shell and accounts, Shows/Events/access, abuse and audit, system and settings, V1.0 MVP details + security review).
- **11a delivered (2026-12-10):** platform staff (Support/Admin/Owner), mandatory TOTP + recovery codes, platform session with step-up, bootstrap only while no Owner exists, Platform staff panel, break-glass CLI; migration `0014_platform_staff`. ACC needs `KLOCKR_SECRET_KEY` (runbook in DEPLOYMENT_UGREEN_ACC).
- **11b delivered (2026-12-10):** portal frame with navigation rail and per-section pages, Dashboard, Accounts list/detail, sign out everywhere, block/unblock (Shows keep running; API keys pause while every owner is blocked), e-mail change with confirmation by the new address; migration `0015_account_admin`. Account deletion moved to 11c.
- **11c delivered (2026-12-10):** Shows & Events search and detail pages (live impact, grants, Devices, audit), ownership transfer, soft delete/restore of saved scopes, revoke one/all of a type, platform-wide Access page, account deletion with a decision per sole-owned scope and restore within 30 days (worker purges after); migration `0016_scope_admin`. 
- **11d delivered (2026-12-10):** abuse signals per day-salted client hash (anonymous creation, rate limits, refused handshakes, sign-in links, failed sign-ins), per account and per sign-in address, on an Abuse page and the dashboard; audit search over platform and scoped audit with CSV export (audited); worker retention (counters 14 days, platform audit 2 years); migration `0017_abuse_audit`.
- **11e delivered (2026-12-10):** System shows the last backup and restore test (written by the backup service into `backup_status`) and the e-mail outbox with retry; warnings for missing `KLOCKR_PUBLIC_URL` and mail not sent over SMTP on HTTPS; Settings with a maintenance banner (Operator/Master/Event views, never Boards) and pause anonymous creation (signed-in users still create); migration `0018_system_settings`. ACC upgrade needs the new backup service block in the Composer project (DEPLOYMENT_UGREEN_ACC).
- **11f delivered (2026-12-10):** MVP details — rundowns past midnight (#38), Event dates in the Event timezone (#49), Show Devices visible in the Event's Device list (#50), Room's current Show stays derived (#48); V1.1 security review with a per-member second-factor lockout, step-up for settings, audited step-ups and patched dev advisories; migration `0019_staff_code_lock`. **V1.1 slices complete.** Next: ACC acceptance of V1.1 by the product owner and any further MVP details from the product owner.
- **GUI pass (2026-12-10):** Master inspector in two columns with foldable sections (summary keeps effective value + source), timeline zoom (4–32 px/min) with short blocks expanding on hover/focus, People pages in two columns, Plan an Event with regular fields. Still needing a product decision: Board corner room label. (The Event-wide room timeline followed on 2026-12-28.)

## GUI / brand pass V2 (2026-12-09) — not a milestone

- V2 visual direction is the current source of truth (`docs/design/assets/*-v2.png`, V1 mockups kept as superseded); comparison and intentional differences in `docs/reviews/2026-12-09-gui-brand-pass-v2.md`, screenshots in `docs/design/screenshots/`
- design system: slate-tinted neutral tokens, `accent.blueSelected`, vector KLOCKR logo + mark (`components/brand/Logo.tsx`, `public/brand/`, favicon), outline icon family (`components/Icon.tsx`), shared `AppHeader` / offline banner / access notices for Show and Event frames, refreshed chips and links
- Operator: Current (timer + fact rail + state edge) beside Next, one full-width transport row (timer · adjust · END / END + NEXT) above the fold, rundown table, side column; no behaviour change
- Master: navigation rail, segmented List/Timeline, blue selection fills, timeline polish
- Boards: logo, blue progress in the normal phase, low-light via token overrides (no filter)
- Event dashboard and standalone pages: same chrome, button-like links, logo
- `/` is now the landing/product page (same Next.js app) with the real Quick Timer form, real product renders (`public/product/`, refreshed by `apps/web/visual/`), links only to existing routes
- no domain/API/realtime/permission/deployment change

## M7 slice 7d delivered (2026-12-09) — accessibility, regression, load

- axe-core WCAG 2.1 A/AA checks in Playwright on start, Operator, Master, Boards, Speaker Board, sign-in, Event Dashboard and Device pairing: no violations; fixed `text.muted` contrast (`#848B95`), filled primary buttons (`accent.blueAction` `#2563EB`), progress bar name, accessible names containing the visible text; token contrast unit test
- E2E: security headers and the platform System panel added; 20 Playwright tests
- rate limits keyed per real client via `CF-Connecting-IP` (behind the tunnel all clients shared one address; leftmost `X-Forwarded-For` was spoofable); realtime handshakes 120/min per client
- `apps/server/scripts/load-realtime.mjs` and report `docs/reviews/2026-12-09-m7-load-test.md`: 500 concurrent Boards, fan-out p95 84 ms, full resync after a server restart in 3.2 s, 10-minute soak without missed deliveries or memory growth
- tests: 523 unit/component (domain 254, contracts 19, application 128, ui 19, server 60, worker 7, web 36), 40 PostgreSQL integration (db 39, server 1), 20 Playwright E2E

## M7 slice 7c delivered (2026-12-09) — PRD, backups, release

- `deploy/prd/compose.yml`: Composer project `klockr-prd` on the same UGREEN NAS (ports 3200/4200, `/volume1/docker/klockr-prd`, own password, images pinned to the accepted Git SHA, `KLOCKR_PUBLIC_URL=https://klockr.live`); `docs/DEPLOYMENT_UGREEN_PRD.md`
- `backup` service in ACC and PRD: nightly 03:30 `pg_dump -Fc`, verified with `pg_restore --list`, 14 days, Sunday restore test into a scratch database, unhealthy after 26 hours without a successful backup, `klockr-backup` by hand; tested locally against PostgreSQL 18 (dump, restore test, retention, failure path, clean stop) — OPEN_QUESTIONS #27 resolved
- `.github/workflows/promote.yml`: manual promotion (SHA + `PROMOTE`), requires a green `ci` run on `main`, resolves digests, moves tag `prd` without rebuild, records a GitHub Release `prd-…` with image lines, digests and rollback reference; deploys nothing
- concrete `docs/RUNBOOK_RELEASE.md` (candidate, ACC acceptance, promote, manual PRD deploy, failure/rollback) and `docs/RUNBOOK_BACKUP_RESTORE.md`
- PRD has not been deployed; that remains a manual step by the operator

## M7 slice 7b delivered (2026-12-09) — observability, security review

- structured `command` log line per Show/Event command (request id, command, scope ids, actor kind, status, duration; never payloads)
- in-process server metrics: realtime connections per role, connects/disconnects, rejected handshakes, command results per HTTP status, p50/p95 latency
- `/health/ready` reports database and realtime; worker heartbeat row (`worker_heartbeats`) and image `HEALTHCHECK` (unhealthy after 3 minutes without a job cycle)
- `/platform` **System** panel (server, database, worker ok/stale, connections, commands)
- security review `docs/reviews/2026-12-09-m7-security-review.md`: generic 500 answers (no internals), realtime DoS advisories fixed (`engine.io`, `ws` overrides), web hardening headers (CSP, framing, nosniff, referrer, permissions, HSTS), API `Cache-Control: no-store`, Socket.IO frames ≤ 16 KiB, tolerant `SMTP_SECURE`; accepted risks documented
- migration `0013_worker_heartbeat` (additive)
- tests: 519 unit/component (domain 254, contracts 19, application 128, ui 18, server 57, worker 7, web 36), 40 PostgreSQL integration (db 39, server 1), 18 Playwright E2E

## M7 slice 7a delivered (2026-12-09) — anonymous lifecycle cleanup, housekeeping

- worker job `anonymous-cleanup` (every minute): standalone anonymous Shows and anonymous Events (with their Shows) are soft-deleted once expired for 7 days AND unused for 7 days (≥ 14 days after creation); purged after 30 days; eligibility re-checked atomically, idempotent, audited as `system:worker`
- activity = Show commands, Event mutations and open realtime connections (Operators, Event managers, Boards, Devices); the server records connected scopes on connect and every 5 minutes; Devices seen within the grace period protect their scope
- Shows in an Event are only handled with their Event (never an anonymous Show in a claimed Event); claimed scopes never expire; no manual extension without claiming
- soft-deleted Shows/Events answer "not found" and none of their credentials authenticate; `/platform` **Anonymous cleanup** panel (state, purge date) with audited **Restore…** (reason required, fresh lifetime)
- worker job `housekeeping`: expired magic links/pairings (1 day), sessions (7 days), delivered/given-up e-mail (30 days), finished invitations (30 days), idempotency records (7 days)
- worker logs failed e-mail deliveries as a warning with the transport error (never the body)
- migration `0012_lifecycle_cleanup` (additive)
- tests: 511 unit/component (domain 254, contracts 19, application 127, ui 18, server 51, worker 6, web 36), 39 PostgreSQL integration (db 38, server 1), 18 Playwright E2E

## M6 slice 6d delivered (2026-12-08) — platform support, impersonation

- Platform Admins by e-mail in `KLOCKR_PLATFORM_ADMINS` (V1; a real Platform Admin login follows in V1.1, OPEN_QUESTIONS #51); a platform role outside Show/Event RBAC
- `/platform` support portal: overview, account and Show search, Show inspection (grants without secrets, audit tail), revoke any compromised grant with a reason, support audit trail
- impersonation: explicit start with a reason, 1 hour, own cookie bound to the admin's own session, never another Platform Admin; persistent `SUPPORT · IMPERSONATING` banner on every page; Exit (or sign-out) ends it and closes its realtime connections; every action attributed (`impersonatedBy`)
- append-only platform audit trail; Show views, revocations, impersonation start/end recorded
- migration `0011_platform_support` (additive)
- tests: 488 unit/component (domain 246, contracts 19, application 117, ui 18, server 48, worker 4, web 36), 35 PostgreSQL integration (db 34, server 1), 18 Playwright E2E (support flow added)

## M6 slice 6c delivered (2026-12-08) — API credentials, public control API

- API credentials per integration on claimed Shows/Events: name, scopes from the closed list (`show.read`, `timer.control`, `item.control`, `message.send`), secret `kla_…` shown once, no expiry, immediate revocation; only Owners signed in with an Account manage them (People tab → API credentials)
- public API: `Authorization: Bearer kla_…` on `GET /api/v1/shows/:id/state` and `POST /api/v1/shows/:id/commands` (same application commands as the UI); idempotency key required; bearer requests rate-limited; no cookie fallback when a bearer header is present; Board/Device/role-link/session secrets refused
- capabilities = scopes ∩ Owner bundle: never structure edits, access management, lock override, Boards or Devices; Event credentials reach the Shows placed in the Event
- migration `0010_api_credentials` (additive)
- tests: 478 unit/component (domain 243, contracts 19, application 113, ui 18, server 45, worker 4, web 36), 34 PostgreSQL integration (db 33, server 1), 17 Playwright E2E (integration starts a timer via the API, then revoked)

## M6 slice 6b delivered (2026-12-08) — role links, members, invitations

- temporary role links (Master / Operator / Viewer, label, 24 h default up to 7 days, regenerate, revoke) for production staff without an account; anonymous owners may issue them; a link never hands out further access
- `/join#token=…` stores the link as a scoped HttpOnly cookie and opens the Show/Event; header chip `TEMPORARY <ROLE> · <time left>`
- members on claimed Shows/Events: invite by e-mail (outbox), accept by explicit click (signs the invited address in), change role, remove, withdraw invitations; at least one Owner always remains
- effective access pushed per socket (`access.state`) and via `GET …/access`; UI gates views and controls on capabilities (Master, Boards, People tabs, Operator controls, Messages, share links, claim notice, Event planning)
- live re-authorization: revoked role links and removed members are cut off at once (`access_revoked`), role changes arrive live
- Request Unlock delivered in-app (#39): live header badge for everyone holding `lock.manage`
- People tab for Shows and Events; migration `0009_collaboration` (additive)
- tests: 466 unit/component (domain 239, contracts 19, application 108, ui 18, server 42, worker 4, web 36), 33 PostgreSQL integration (db 32, server 1), 16 Playwright E2E (role link and invitation flows added)

## M6 slice 6a delivered (2026-12-08) — accounts, magic link, claiming

- own magic-link sign-in (ADR-0012): `/login` → e-mail → `/auth/verify` (token in the URL fragment, consumed only by an explicit Sign in) → 30-day session cookie; logout; `/account` lists the account's Events and Shows
- no account enumeration (always 202), 5 links per address per hour, per-client rate limits, `returnTo` relative only, link base from `KLOCKR_PUBLIC_URL` only
- e-mail via a transactional outbox; the worker sends via own SMTP (TLS required) with retry and body erasure; `MAIL_TRANSPORT=log` for development
- claiming Shows and Events (Event claim includes its anonymous Shows): needs session + anonymous owner capability, idempotent, audited; claimed scopes no longer expire; the claim notice in Master, Operator and the Event Dashboard shows the remaining lifetime
- role bundles as data (Viewer / Operator / Master / Owner; Master carries `lock.override`), grant kind `member` with account + role; sessions authorize through member grants next to the anonymous cookies
- Shows created by a signed-in user or inside a claimed Event are account-owned from the start
- migration `0008_accounts_claims` (additive), tested against an M5-filled database
- tests: 441 unit/component (domain 230, contracts 19, application 99, ui 18, server 38, worker 4, web 33), 30 PostgreSQL integration (db 29, server 1), 14 Playwright E2E (sign-in + claim flow added)

## Known limitations after M6

- Platform Admins are configured by e-mail (V1); a normal Platform Admin login is wanted for V1.1 (OPEN_QUESTIONS #51). The portal does not yet revoke Devices, show system/realtime health or the cleanup queue.
- A realtime connection opened during an impersonation that expires on its own (not exited) stays open until it reconnects; HTTP requests stop at once.
- Integrations use HTTP only (poll `GET …/state`); no realtime connection for API credentials in V1.
- Request Unlock is delivered in-app only to people who have the Show open (no e-mail in V1, by decision).
- Role link expiry is enforced on every request; an open realtime connection of an expired (not revoked) link is closed at its next reconnect, not at the exact second.
- Event-level access gating in the Room View / Devices page follows the server checks; only the Event Dashboard hides planning controls.
- ~~No cleanup job yet~~ — M7 slice 7a.
- ACC needs SMTP settings on the worker and the `edge` network (`docs/DEPLOYMENT_UGREEN_ACC.md`, "Upgrading ACC to M6").

## M5 delivered (approved 2026-12-08)

- optional Event (name, dates, IANA timezone, status) and flat Rooms / Areas (order, active/inactive); a Show is standalone, in an Event without Room, or in exactly one Room (enforced by a composite FK); Quick Timer unchanged
- Event planning: add/rename/reorder/delete (empty) Rooms; new Show in the Event (inherits its timezone); attach an existing Show (owner of both); move between Rooms / out of a Room / reorder; detach; duplicate — structural only, never touching timers or Current
- explicit Show duplication: configuration copied, runtime/actuals/Current/suggestions/Messages/locks/audit/shares/Device credentials not; the copy starts clean and idle
- Event Dashboard (`/event/<id>`) with live status per Room/Show (Current, timer, Next planned/projected, offset, anchor risk, running timers, conflicts, suggestions, locks, Devices) and Room View (`/event/<id>/room/<roomId>`) with room agenda as a view over Show data
- Event / Room locks (structure only, plus the Show lock for moving a Show), audited Emergency Override; live transport never blocked
- Event Boards (Room Agenda over a Room's Shows, Central Agenda per Room, Production) on the same Board object/renderer with `room`/`event` sources and server-side audience filtering
- persistent Devices: `/device` pairing code (10 min, one-time, hashed), manager pairs by code, permanent credential claimed once, assign/reassign/rename/revoke/remove, derived status with sparse last-seen writes, live re-routing on reassignment, `DEVICE UNPAIRED` on revocation, outage-tolerant display
- Board share management: labelled links, list, revoke (immediate HTTP + realtime cut-off), new links
- anonymous Event owner grant (ADR-0011); capabilities `event.*`, `room.manage`, `show.create/move/duplicate`, `device.*`, `board.share.manage`; persistent audit for all of it
- migration `0007_events_rooms_devices` (additive), tested against an M4-filled database and rehearsed as an ACC upgrade with Docker images
- tests: 370 unit/component (domain 183, contracts 19, application 84, ui 18, server 32, worker 2, web 32), 25 PostgreSQL integration (db 24, server 1), 13 Playwright E2E (Event, Device and share flows added; suite 3× green)

## Known limitations after M5

- Event management is bound to the creating browser (cookie with the anonymous lifetime); no accounts/claim yet (M6) — OPEN_QUESTIONS #47.
- A Room's "current Show" is derived (#48); New Event dates are entered in browser local time (#49); Show-scoped Devices stay Show-scoped after attaching (#50).
- Device presence is in memory on the single realtime server; pairing screens poll every 2 s while open.
- No Event-level audit viewer (records are persisted); no anonymous cleanup job yet.
- Images are `linux/amd64` only.

## Deployment slice (2026-11-09) — containers, GHCR, UGREEN ACC

Not a milestone; M5 not started.

- production images `ghcr.io/gdekeijzer/klockr-{web,server,worker}` (Node 24 Alpine, pnpm 12, multi-stage, non-root `node` user, OCI labels); web = Next.js standalone, server = tsup bundle + `pnpm deploy --prod` dependencies, also the one-shot migration entrypoint `node dist/migrate.js`
- GitHub Actions job `publish`: after the full `check` job on pushes to `main`, builds and pushes all three images with tags `latest` + Git SHA (GHCR via `GITHUB_TOKEN`, GHA layer cache)
- ACC Compose template `deploy/acc/compose.yml` for the UGREEN Docker Composer: `db` (PostgreSQL 18, bind mounts `/volume1/docker/klockr/db/{data,backups}`), `migrate` (one-shot), `server` (4100), `worker`, `web` (3100); internal network for the database; no reverse proxy; inline config with password placeholders
- Cloudflare Tunnel routes for `acc.klockr.live` documented: `/api/v1/*` and `/realtime/*` → 4100, rest → 3100
- runbook `docs/DEPLOYMENT_UGREEN_ACC.md` (directories, Composer, routes, update, logs, backup/restore, isolation)
- local Docker acceptance passed: empty DB → healthy → migrations → server/worker/web healthy; Quick Timer, realtime over WebSocket on `/realtime/` via path routing, Speaker Board counting, server restart, PostgreSQL restart, `down`/`up` without `-v`, multi-Queue/Boards smoke, failing migration blocks the stack, `pg_dump`/`pg_restore` round-trip
- OPEN_QUESTIONS #24-26 resolved (ACC hostname, registry, routing)

Known limitations: images are `linux/amd64` only; the worker has no health endpoint; no automated backups (#27); package visibility is set to Public manually.

## M4 delivered

- one `ShowAggregate` per Show (all Queues, relations, suggestions, Boards, Messages, locks) with one Show revision for compare-and-set and per-Queue revisions for gating/conflicts; every change through `mutateShow`
- multiple peer Queues (Program, Audio, Lighting, …): create, rename, discipline, reorder, make Primary, delete (guarded); own Current per Queue; several timers may run in parallel; changing Current never touches another Queue
- cross-Queue relations with relative offset (e.g. Headset live −00:30 to Keynote), cycle checks, multi-Queue projection, CONFLICT as a status of the item (never projected over its predecessor beyond the tolerance)
- suggested follow: a pending suggestion per related Queue when Current changes; GO (only sets Current, never starts a timer) / Ignore; stale suggestions are not executable; no auto-follow
- Move to Queue for safe items (not Current, not running, no same-Queue relation)
- audiences (stage, production, backstage, public, broadcast), item visibility and explicitly published notes
- Boards: 7 presets on one generic renderer, constrained configuration (source mode `primary` / `all` / `selected`, audience, components on/off/size/order, low light), live preview, read-only share link per Board; FOH / Production defaults to All Queues (dynamic), Speaker Confidence to Primary
- server-side scoped Board projection (sources, audience, enabled components, Messages) — hidden items never reach the display browser; a hidden Current shows STAND BY
- Messages to audiences/Boards with priority and expiry; several may be active, a Board shows one dominant Message (priority, then most recent) and falls through to the next on clear/expiry; WRAP UP / STOP / 5 MIN / THANK YOU presets
- Master: multi-Queue overview, List / Timeline (lanes, planned vs projected, LINK/CONFLICT/FIXED/SHIFT, fixed window; CONFLICT never as an overlapping block)
- realtime: `show.state` to operators, scoped `board.snapshot` per Board; Boards keep running through an outage and resync
- persistence: migrations `0005_multi_queue_boards`, `0006_board_source_mode`; whole-Show save in one transaction
- tests: 335 unit/component (domain 166, contracts 19, application 72, ui 18, server 26, worker 2, web 32), 22 PostgreSQL integration (db 21, server 1), 10 Playwright E2E (suite repeated 3× green)

## Known limitations after M4

- STAND BY is a fixed text; a per-preset configurable fallback text may follow later.
- While a Board's Current is hidden, the offset is not extrapolated locally from that item's timer (no timing of the hidden item is sent); it updates with every committed change.
- Messages can target Boards by id via the API; the Operator UI targets audiences only.
- No pending/apply step for Sliding shifts or linked shifts (#6); no auto-follow, no hard scheduled start, no automatic recovery (V1 scope).
- Events/Rooms, devices, accounts, role links and Board link revocation UI are not part of M4.
- #38-40 remain open.

## M3 delivered

- three explicit time layers: Planned (persisted, only changed by planning edits), Projected (derived by the pure engine `calculateSchedule`), Actual (`actualStartAt` on first START / becoming current without timer, `actualEndAt` on first END; never rewritten)
- timing modes Strict / Sliding: Show default + Queue override, visible source
- Show offset with ±30 s tolerance (AHEAD blue, ON TIME green, BEHIND amber, severe red above a configurable 5 min), hysteresis against flicker
- fixed anchors with recovery-to-anchor (separate from the Show offset), ANCHOR RISK / ANCHOR MISSED; nothing is shortened automatically
- soft scheduled start (`startMode = scheduled`): `SHOULD HAVE STARTED mm:ss AGO`, never auto-started
- live +/- time immediately moves the projection; calm presentation (no row reordering, shift chips, `UPDATED ±mm:ss` markers)
- Master View `/show/<id>/master`: structure tree, dense rundown (planned vs projected, duration, shift, status, anchors, locks), inspector with Planned/Projected/Actual, schedule edit, lock state, Show/Queue timing settings and audit trail; the M2 Queue Editor is integrated (`/edit` redirects)
- Operator View: schedule bar (mode, Show offset, next fixed anchor + recovery), planned/actual/projected on Current, planned/projected start and soft warning on Next
- locks on Show/Queue/Group/Item with inheritance, Request Unlock, permission-gated and audited Emergency Override; locks never block live transport
- persistent audit trail (locks, overrides, planning, anchors, timing modes)
- tests: 286 unit/component (domain 134, contracts 19, application 56, ui 18, server 25, worker 2, web 32), 16 PostgreSQL integration, 8 Playwright E2E

## Known limitations after M3

- Planned times are HH:MM on one Show date in the Show timezone (rundowns across midnight: OPEN_QUESTIONS #38).
- Request Unlock has no notification channel yet; the anonymous owner holds every lock capability (#39, #40).
- No pending/apply step for Sliding shifts; changes apply immediately and are marked calmly (#6).
- No timeline view yet (list only); one Show with one Program Queue in Master.
- Hard scheduled auto-start, automatic recovery and shortening are intentionally absent.

## M2 (approved 2026-11-09) — Queue operations

OPEN_QUESTIONS #34-37 resolved in the review.

## M2 delivered

- Program Queue as a real rundown: multiple universal Queue Items (title, subtitle, notes, tags, optional timer, active/inactive, start mode, warning override, completed lifecycle, created/updated, revision) and one-level Groups (Group -> Queue Items). No Session/Cue/Timer hierarchy; Speaker/Note/Break/Timer are UI presets of the same item
- Queue commands through `packages/application` (`executeQueueCommand`): add, edit, delete, duplicate, move/reorder (also into/out of Groups), active/inactive, set current, END, END + NEXT, Group add/rename/delete/duplicate/move, warning overrides on Show/Queue/Item
- Current persisted per Queue, Next derived (first active, not completed item after Current); inactive items skipped
- STOP vs END kept separate: STOP only stops the timer; END completes the item (stopping a live timer as part of END, no `ended` timer state); END + NEXT moves Current and starts the next timer only with start mode "On previous END"
- warning thresholds: percent or absolute; inheritance Show default -> Queue override -> Queue Item override with visible source and Reset to inherited
- Operator View: large Current (title, subtitle, timer, state, thresholds + source, notes), Timer transport, ±10/±30 s, separate END and END + NEXT, Next card (duration, notes, AUTO-START), compact Queue preview with Go to / stop controls for other running timers
- Queue Editor (`/show/<id>/edit`): presets, inspector (title, subtitle, duration, start mode, notes, tags, group, active, warning override), duplicate, two-step delete, drag & drop reorder plus ↑/↓, Groups with collapse, Show/Queue warning settings
- Speaker Board follows Current automatically; items without timer show their title only; notes never reach Boards
- persistence: migration `0002_queue_operations`; atomic aggregate save (Queue revision + per-timer compare-and-set); restart/reload keeps order, Groups, current, completed, active, timers and overrides (tested)
- realtime: `queue.state` to operators and fresh `board.snapshot` per Queue change, timer transitions unchanged; client gating by Queue revision and timer revision
- capabilities `queue.read`, `queue.manage`, `item.control`, `show.manage`; board token can never mutate
- tests: 231 unit/component tests (domain 96, contracts 19, application 43, ui 16, server 23, worker 2, web 32), 12 PostgreSQL integration tests, 6 Playwright E2E (M1's 4 unchanged + rundown flow + Group/inheritance flow)

## Known limitations after M2

- No schedule fields, planned/projected/actual times, ahead/behind or Scheduled start (M3). Only the "On previous END" start mode exists.
- Notes are operator-only by rule; per-audience visibility (e.g. "Speaker Board hidden") comes with Boards/Audiences (M4). A current item without timer shows its title on the Speaker Board; the `notes` property never reaches Boards (OPEN_QUESTIONS #35).
- Tags are stored and editable as text but not used for filtering yet.
- Group collapse state is per browser and not shared.
- No locks yet: structural edits during a live show are guarded only by the safety rules (current/running items cannot be deleted) and revisions (M3).
- Keyboard shortcuts for live control are not defined yet.
- Single Program Queue only; no parallel discipline Queues or relations (M4/M5).

## M1 delivered

- anonymous New Show -> Quick Timer: Show + Program Queue + one timed Queue Item + Speaker Board, `expiresAt` = created + 7 days (cleanup not active yet)
- Operator View (`/show/<id>`): large timer, state/phase chips, Start/Pause/Resume/Stop/Restart, ±10/±30 s, duration set while idle/stopped, connection status + offline banner, Share Speaker Board, anonymous-expiry notice
- Speaker Board (`/b/<token>`): near-black, white normal digits, amber warning, red critical/overtime, PAUSED/STOPPED labels, progress, subtle RECONNECTING, fullscreen, wake lock
- authoritative state on one server; Socket.IO read channel; transitions only, no ticks; revision-gated client state; clock-offset estimation; local projection with `deriveTimer`
- owner credential (HttpOnly cookie) and separate read-only board credential, both hashed at rest; capability-based grant authorization
- PostgreSQL persistence (migration `0001_quick_timer`); Shows survive server restart (tested)
- design tokens generated from `docs/design/tokens.json`; self-hosted Inter/Roboto Mono
- tests: 141 unit/component tests (domain 52, contracts 10, application 25, ui 15, server 19, worker 2, web 18), 6 PostgreSQL integration tests, 4 Playwright E2E incl. server outage/restart

## Known limitations after M1

- (Resolved in M2: thresholds configurable with inheritance; END/NEXT, Queue editing, multiple items, Current/Next.)
- Board links cannot be revoked from the UI yet; no PIN/expiry; no anonymous cleanup job; no "Claim Show".
- The owner credential is bound to one browser; clearing cookies loses control of the Show (by design until accounts/claim in M6).
- Rate limits and realtime state are in-process (single instance, as accepted for V1).
- Logo is a plain text label until the final SVG wordmark exists.

## M0 delivered

- pnpm 12 + Turborepo monorepo: `apps/{web,server,worker}`, `packages/{domain,application,contracts,db,ui,config}`
- strict TypeScript 6.0 everywhere; ESLint enforces domain/application framework independence
- pure timer kernel (`packages/domain`): timer states `idle | running | paused | stopped` with start (restart after stop)/pause/resume/stop/adjust/configure, derived remaining/overtime, `Clock` + `ManualClock`, branded IDs, `Result`
- application command layer (`packages/application`): command envelope (`commandId`, `idempotencyKey`, `expectedRevision`), typed `AppError`, ports (`TimerRepository` with compare-and-set, `IdempotencyStore`, `Authorizer` with capability checks, `EventPublisher`), `executeTimerCommand`, in-memory adapters
- Zod contracts (`packages/contracts`): timer command DTOs, timer snapshot with `serverTime` + `revision`, error and health responses
- Drizzle + PostgreSQL (`packages/db`): client, migrator, one infrastructure-only migration `0000_bootstrap`
- server: Fastify `/health` and `/health/ready`; worker: isolated job runner with empty job registry; web: Next.js placeholder page + `/healthz`
- local PostgreSQL via `compose.dev.yaml` (host port 54329); CI workflow in `.github/workflows/ci.yml`
- tests: 62 unit tests (domain 34, contracts 10, application 12, ui 1, server 3, worker 2) + 2 PostgreSQL integration tests
- versions and commands: `docs/TECHNICAL_ARCHITECTURE.md` (Selected versions), `docs/DEVELOPMENT.md`

## Known gaps / notes after M0

- M0 review (2026-11-09) applied: timer `ended` state and timer END command removed; END / NEXT becomes the Queue Item command `EndItem`, introduced with Queue Items. START after STOP = restart; adjustment crosses zero both ways. `OPEN_QUESTIONS.md` #31-33 resolved.
- Repository on GitHub: `gdekeijzer/Klockr`, pushed directly to `main`. The first CI run on GitHub has not been verified from here.
- Files missing from the delivered package (`.claude/commands/*`, `.github/PULL_REQUEST_TEMPLATE.md`) were recreated as thin pointers; `.env.example`, `.gitignore` and `.editorconfig` were written new in M0. `MANIFEST.md` lists M0 additions.
- Prettier ignores Markdown/docs; documentation is only edited deliberately. (The initial M0 commit had already reformatted existing docs with Prettier; formatting only.)

## Completed decisions

### Product/domain

- Product vision and complexity-is-opt-in philosophy
- Event / optional Room / Show / Queue model
- universal Queue Item model
- parallel peer Queues and relative linked items
- timer behavior, warning states and overtime
- Strict vs Sliding scheduling and fixed anchors
- Master vs focused Operator responsibilities
- Boards, audiences and ad-hoc Messages
- locks / Request Unlock / Emergency Override
- realtime/offline display behavior
- V1 vs later scope split

### UX

- KLOCKR dark-first visual direction
- semantic blue/green/amber/red usage
- calm white/light-gray default Speaker timer
- low-light behavior
- Operator, Master, Speaker and Stage Manager reference mockups
- design tokens, UI component contracts and UX patterns

### Identity/auth/lifecycle

- anonymous New Show gets temporary Owner/Master management grant
- magic-link primary account/claim flow
- social login later
- persistent member invites plus temporary scoped role links
- Board shares read-only/scoped by default
- persistent paired Device identity + revocable credential
- scoped API token per integration
- graceful 7-day anonymous expiry/cleanup
- separate Platform Admin with read-only support + audited impersonation

### Architecture/runtime

- TypeScript pnpm/Turborepo monorepo
- Next.js web
- Fastify API/realtime server
- mandatory application command layer
- PostgreSQL + Drizzle
- separate background worker
- timestamp-derived timers; no per-second server ticking
- one authoritative realtime server instance in V1
- no Redis until measured scaling requires it
- DEV/TST local/Claude + CI
- ACC and PRD as independent Docker Compose projects
- PostgreSQL container + named volume in each ACC/PRD project
- build once; promote exact images from ACC to PRD
- production deployment explicit/manual
- canonical production / public domain: `klockr.live` (configuration, never hardcoded in runtime code)

## Next milestone

No further milestone is planned in `docs/IMPLEMENTATION_PLAN.md`; M7 was the last V1 milestone.

1. First PRD install and promotion of the accepted SHA — manual, by the operator (`docs/DEPLOYMENT_UGREEN_PRD.md`, `docs/RUNBOOK_RELEASE.md`).
2. Choose the next scope. Candidate for V1.1 (not yet planned): real Platform Admin login and a richer support portal (OPEN_QUESTIONS #51), together with the small product questions #38, #48-50.
3. Open before production use at scale: audit/container log retention (#28), RPO/RTO targets (#29), Device credential rotation (#20), public API rate limits (#22).

"Explicitly later" items in `docs/MVP_SCOPE.md` stay out of scope until explicitly requested.

## Decisions that do not block V1

- object storage (only if/when uploaded Board assets enter scope);
- registry/reverse proxy details;
- off-NAS backup copy (V1 keeps 14 days locally; an off-NAS copy is the operator's responsibility, `docs/RUNBOOK_BACKUP_RESTORE.md`);
- subscription/licensing model.

See `docs/OPEN_QUESTIONS.md`.
