# Changelog

## Demo Events, step 4 — 2026-12-28 — grow on

- web: Event Timeline (`/event/{eventId}/timeline`): all Rooms on one time axis, planned and projected, for every Event;
- demo: content and mail in Dutch or English; staff chooses, the homepage follows the browser;
- demo: "Start my own Event" copies the demo as it is now to a new, clean Event on a chosen day;
- api: `language` on demos, `POST /api/v1/demos/{eventId}/own-event`, `plannedEnd`/`projectedEnd` in the Event agenda;
- db: `demos.language` (migration `0023_demo_language`).

## Demo Events, step 3 — 2026-12-28 — self-service

- web: "Step into a running demo" on the homepage: an own copy for 48 hours, no account or address; the same browser returns to its demo;
- application/server: `POST /api/v1/demos`; at most five per client per 24 hours and 50 at a time; counted on the Abuse page; staff can withdraw, not extend;
- platform: Settings switch "Self-service demos" (reason, step-up, audited); pausing anonymous creation closes it too;
- db: `demos.customer` nullable (migration `0022_self_service_demos`);
- only where `KLOCKR_DEMOS` is on (ACC; PRD still off).

## Demo Events, step 2 — 2026-12-28 — offer to customers

- domain/application: opening a demo link 48 hours after the last start begins the day again (never while someone is using it); mail the link (Dutch), new link for the same demo, extend to 14 days from now, withdraw at once; audited without the customer's address;
- db: `demos.customer_email` (migration `0021_demo_customer`), erased 30 days after the end; the cleanup leaves a running demo alone;
- web: portal page Demos with mail, new link, extend and withdraw; the open page and demo page mention the 48 hours;
- docs: how to switch demos on in PRD (still off).

## Dependencies — 2026-12-28

- dev only: `vite` (through Vitest) to 8.3.7 with an override, for GHSA-p4f5-76q4-ffq7 (critical; only with a dev server exposed to the network). Not part of the images' runtime code.

## Demo Events, step 1 — 2026-12-28 — ACC only

- domain: template "Lichtspoor 2027" (four rooms, four Shows, parallel Queues for sound, light and crew, Boards for speaker, FOH, backstage, room sign and hall; fictional names) that plans itself around the moment of opening; ADR-0015;
- application/db/server: make a demo per customer with a 14-day link, open it, "Start the day again" in place; Board links derived from the link secret; capability `platform.demo.manage`; migration `0020_demos`; only with `KLOCKR_DEMOS=true`;
- web: portal page Demos, `/demo` and the demo page with live previews and QR codes (`uqr`), demo bar on management views; all noindex;
- deploy: `KLOCKR_DEMOS` on `server` (`'true'` on ACC, `'false'` on PRD);
- tests: domain, API in memory and on PostgreSQL, E2E from portal to phone.

## Boards — 2026-12-12 — long timers fit, open a Board in its own tab

- web: the Board renderer is a CSS size container (`cqw`/`cqh` instead of `vw`/`vh`), so the Boards preview matches the real output; timer digits are capped by their character count, so long values (`136:40:42`, long overtime) no longer run off the screen;
- web: "Open Board in new tab" in the Boards view opens `/show/{showId}/board/{boardId}` full screen from the browser's own Show access, without creating a share link (no new grant); updates follow the Show's realtime revision, last state keeps running during a brief disconnect; shared display hooks in `lib/board-display`;
- tests: E2E for a 136-hour timer in preview and tab, and that opening the tab creates no share link;
- docs: UI_COMPONENTS §13, DEVICES_SHARING.

## SEO basics — 2026-12-10

- web: own `/robots.txt` and `/sitemap.xml` (`lib/seo`), indexing only with `KLOCKR_ALLOW_INDEXING=true` and a valid `KLOCKR_PUBLIC_URL` (same image on ACC and PRD; no hardcoded domain); otherwise robots.txt disallows everything and the landing page is `noindex`;
- web: only the landing page (`/`) is indexable, with a descriptive title and description, canonical link, Open Graph and Twitter card (product render); every product route (`/show`, `/b`, `/event`, `/platform`, sign-in, …) is `noindex` via meta tag and `X-Robots-Tag`, so published Board links stay out of search results;
- deploy: `KLOCKR_ALLOW_INDEXING` on the `web` service (`'true'` on PRD, `'false'` on ACC); turn off Cloudflare's managed robots.txt;
- tests: `lib/seo` unit tests;
- docs: DEPLOYMENT_UGREEN_ACC (variable, "Search engines"), DEPLOYMENT_UGREEN_PRD.

## Release — 2026-12-10 — V1.1 accepted, first PRD deployment

- V1.1 (slices 11a–11f + GUI pass) accepted on ACC at `cf9590ef29d719714f66ef01b76ab906be959f76`, promoted and installed as the first PRD deployment on `https://klockr.live`;
- docs: DEPLOYMENT_UGREEN_PRD (data directory owned by uid 999 before the first start), PROJECT_STATUS (V1.2 candidates).

## GUI pass — 2026-12-10 — Master inspector, timeline, People

- web: Master inspector in a two-column grid; Warning thresholds, Related across Queues, Visible on Boards and Audit trail fold (`InspectorSection`, native `<details>`) with a summary that keeps the effective value and its source; per-browser preferences via `usePreference` / `writePreference` (`lib/storage`);
- web: Multi-Queue timeline zoom (4/8/16/32 px per minute, remembered per browser); narrow blocks expand to their full title on hover/focus, full title as accessible name;
- web: People (Show and Event) in two columns, one-line member and role-link rows, API scopes as a grid; Plan an Event uses regular form fields with Start/End side by side;
- tests: E2E checks the folded warning summary (source visible) and timeline zoom;
- docs: UI_COMPONENTS (§10, §12), GUI review V2, V1_1_PLATFORM_ADMIN, PROJECT_STATUS.

## V1.1 slice 11f — 2026-12-10 — V1.0 MVP details and security review

- decisions: OPEN_QUESTIONS #38 (earlier `HH:MM` = next day), #48 (Room's current Show stays derived), #49 (Event dates in the Event timezone), #50 (Show Devices stay Show-scoped, listed in the Event's Device list);
- ui: `resolvePlannedTime`, `dayOffset`, `addDays`; web: Master reads past-midnight times and shows `+1`, New Event form in the Event timezone (`lib/event-time`), Event Device list shows Show Devices;
- application/contracts: `showDevices` in the Event Device list;
- security review (`docs/reviews/2026-12-10-v1-1-security-review.md`): per-member second-factor lockout (domain `afterCodeFailure`, migration `0019_staff_code_lock`), step-up for settings, every step-up audited, dev-dependency overrides (`esbuild`, `minimatch`);
- docs: OPEN_QUESTIONS, V1_1_PLATFORM_ADMIN, QUEUES_SCHEDULING, DEVICES_SHARING, EVENTS_ROOMS_MASTER, ADMIN_PORTAL, API_CONTRACT, DATA_MODEL, SECURITY_MODEL, DEPLOYMENT_UGREEN_ACC.

## V1.1 slice 11e — 2026-12-10 — System (backups, outbox, warnings) and Settings

- domain: `platform-settings` (`normalizeBannerText`, `activeBanner`, `canCreateShows`, `backupHealth`, backup/restore-test staleness);
- application: `getSystemOps`, `retryEmails`, `getPlatformSettings`, `updateMaintenanceBanner`, `setAnonymousCreationPaused`, `getPublicNotice`, `guardShowCreation`; warnings `public_url_missing`, `mail_not_sent`; ports `PlatformSettingsRepository`, `SystemOpsRepository`;
- contracts: settings, system ops, outbox retry, public notice; error code `creation_paused` (503);
- db: migration `0018_system_settings` (`platform_settings`, `backup_status`, `worker_heartbeats.mail_transport`); `PgSystemStore`;
- deploy: the ACC/PRD backup service records each backup and restore test in `backup_status`;
- server: `/api/v1/notice`, `/platform/system/ops`, `/platform/outbox/retry`, `/platform/settings…`; creation gate on `POST /shows` and `/events`;
- worker: heartbeat carries `MAIL_TRANSPORT`;
- web: System page (backups, outbox, retry), Settings page, maintenance banner in Show/Event frames;
- tests: 603 unit/component, 48 PostgreSQL integration, 20 Playwright E2E;
- docs: V1_1_PLATFORM_ADMIN, ADMIN_PORTAL, API_CONTRACT, DATA_MODEL, SECURITY_MODEL, DEPLOYMENT_UGREEN_ACC.

## V1.1 slice 11d — 2026-12-10 — abuse signals, audit search and export, retention

- domain: `abuse` (`ABUSE_KINDS`, thresholds, `abuseDay`, `abuseFlags`, `abuseRetentionStart`, `auditActorFamily`, `PLATFORM_AUDIT_RETENTION_MS`);
- application: `createAbuseRecorder` (day-salted hash, never throws), `getAbuseSignals`, `searchAudit`, `exportAudit` (CSV with formula neutralising, audited), `runSignalRetention`; ports `AbuseSignalRepository`, `AuditSearchRepository`;
- contracts: abuse response, audit search query/response;
- db: migration `0017_abuse_audit` (abuse salts and counters, audit search indexes); `PgAbuseAuditStore`;
- server: counts rate-limit refusals, refused handshakes, anonymous Show/Event creation, sign-in links and failed sign-ins per hashed client; `/api/v1/platform/abuse`, `/platform/audit/search`, `/platform/audit/export`;
- worker: job `signal-retention` (counters 14 days, salts after the day, platform audit 2 years);
- web: Abuse page, audit search page with CSV export, abuse signals on the dashboard;
- docs: V1_1_PLATFORM_ADMIN, ADMIN_PORTAL, API_CONTRACT, DATA_MODEL, SECURITY_MODEL, OPEN_QUESTIONS #28.

## V1.1 slice 11c — 2026-12-10 — Shows/Events, access view, account deletion

- domain: `scope-admin` (`checkScopeDeletion`, `checkOwnershipTransfer`, `checkAccountDeletion`); `Account.deletedAt`, `isAccountDeleted`, `canAccountSignIn`;
- application: scope-admin service (`listScopes`, `getScopeDetail`, `softDeleteScope`, `restoreScope`, `transferOwnership`, `revokeAllAccess`, `revokeDeviceAsSupport`, `listAccess`); `deleteAccount` / `restoreAccount`; deleted accounts refused at every sign-in path; worker purges deleted accounts after 30 days; event `scopes.deleted`; port `ScopeAdminRepository`;
- contracts: scope list/detail, transfer, revoke-all, access list, account deletion plan; grants carry `accountId`; lifecycle rows carry `ownership`;
- db: migration `0016_scope_admin`; `PgScopeAdminStore`; saved scopes can be soft-deleted; restore keeps a saved Show non-expiring;
- server: `/api/v1/platform/scopes…`, `/platform/devices/:id/revoke`, `/platform/access`, `/platform/accounts/:id/delete|restore`; realtime closes the connections of deleted scopes;
- web: Shows & Events list and Show/Event page, Access page, account deletion with per-scope decisions and restore, deleted accounts in Lifecycle;
- tests: 583 unit/component, 43 PostgreSQL integration, 20 Playwright E2E;
- docs: V1_1_PLATFORM_ADMIN, ADMIN_PORTAL, API_CONTRACT, DATA_MODEL, SECURITY_MODEL, IDENTITY_AUTH_LIFECYCLE, OPEN_QUESTIONS.

## V1.1 slice 11b — 2026-12-10 — portal shell, dashboard, accounts

- domain: `account-admin` (`checkAccountAction`, `normalizeStaffReason`, e-mail change request rules, `EMAIL_CHANGE_TTL_MS`); `Account.blockedAt/blockedReason`, `isAccountBlocked`;
- application: account-admin service (`listAccounts`, `getAccountDetail`, `signOutEverywhere`, `blockAccount`, `unblockAccount`, `requestEmailChange`, `confirmEmailChange`); blocked Accounts refused at magic link, sign-in, invitation, session and impersonation; API credentials paused while every owner is blocked (`GrantRepository.allOwnersBlocked`); event `account.signed_out`; port `AccountAdminRepository`; token kind `email`;
- contracts: account list query/response with `total` and `blockedAt`, account detail, reason/e-mail-change/confirm schemas;
- db: migration `0015_account_admin`; `PgAccountAdminStore`;
- server: `/api/v1/platform/accounts` (list, detail, sign-out-everywhere, block, unblock, email), public `/api/v1/account/email-change/confirm`; realtime closes a signed-out Account's connections;
- web: `/platform` frame with navigation rail and a page per section; Dashboard; Accounts list and account page with actions; `/account/email` confirmation page;
- decisions: API credentials pause only while every owner is blocked (OPEN_QUESTIONS #55 refined); account deletion moved to 11c;
- tests: 569 unit/component, 42 PostgreSQL integration, 20 Playwright E2E;
- docs: V1_1_PLATFORM_ADMIN, ADMIN_PORTAL, API_CONTRACT, DATA_MODEL, SECURITY_MODEL, IDENTITY_AUTH_LIFECYCLE, OPEN_QUESTIONS.

## V1.1 slice 11a — 2026-12-10 — platform staff login, roles, second factor

- domain: `platform-staff` (roles Support/Admin/Owner as capability bundles, `hasPlatformCapability`, platform session idle/TTL/step-up rules, `canBootstrap`, `checkStaffChange`, recovery/TOTP code formats); `checkImpersonation` now refuses staff targets; `parsePlatformAdmins`/`isPlatformAdmin` replaced by `parseBootstrapAdmins`;
- application: staff service (`getPlatformMe`, enrolment, `signInPlatform`, `authenticatePlatform`, `stepUpPlatform`, recovery codes, staff management, `resetSecondFactorFromCli`); support use cases take a `StaffContext` and check capabilities; impersonation valid only while the staff member holds `platform.impersonate`; ports `PlatformStaffRepository`, `TotpService`, `SecretBox`; token kind `platform`;
- contracts: platform staff DTOs, `SystemHealthDto.warnings`, error code `step_up_required`;
- db: migration `0014_platform_staff`; `PgPlatformStaffStore`; housekeeping purges old platform sessions;
- server: RFC 6238 TOTP and AES-256-GCM adapters, `KLOCKR_SECRET_KEY`, platform cookie, new `/api/v1/platform/*` endpoints, per-Account code limit, `dist/platform-cli.js reset-2fa`;
- web: `/platform` gate (sign in → set up authenticator → recovery codes → code), step-up dialog, Platform staff panel, role-aware panels, configuration warnings;
- deploy: `KLOCKR_SECRET_KEY` in ACC/PRD Compose (empty by default), upgrade runbook;
- tests: 556 unit/component, 41 PostgreSQL integration, 20 Playwright E2E;
- docs: ADR-0014 implementation, API_CONTRACT, SECURITY_MODEL, AUTH_RBAC, DATA_MODEL, IDENTITY_AUTH_LIFECYCLE, ADMIN_PORTAL, V1_1_PLATFORM_ADMIN, DEPLOYMENT_UGREEN_ACC/PRD.

## M6 slice 6d — 2026-12-08 — platform support, impersonation

- domain: `parsePlatformAdmins`, `isPlatformAdmin`, `checkImpersonation`, `IMPERSONATION_TTL_MS`, `PlatformAuditRecord`; `AccountSession.impersonatedBy`, `ActorRef.impersonatedBy`;
- application: support service (`platformAdminOf`, overview, account/Show search, Show inspection, `revokeGrantAsSupport`, `startImpersonation`, `endImpersonation`, `listPlatformAudit`); impersonation-aware `authenticateSession`; actor `platform_admin`; `impersonation.ended` event; `PlatformSupportRepository`;
- contracts: platform DTOs, `MeResponse.support`, `impersonatedBy` on audit actors;
- db: migration `0011_platform_support`; `PgPlatformStore`;
- server: `KLOCKR_PLATFORM_ADMINS`; `/api/v1/platform/*`; support cookie bound to the own session; `/me` support state; sign-out ends an impersonation; impersonation sockets closed on exit;
- web: `/platform` support portal, persistent support banner, Support link on `/account`;
- deploy: `KLOCKR_PLATFORM_ADMINS` on the ACC server;
- tests: 488 unit/component, 35 PostgreSQL integration, 18 Playwright E2E;
- docs: ADR-0012 consequences; M6 6d sections in API_CONTRACT, AUTH_RBAC, DATA_MODEL, SECURITY_MODEL, IDENTITY_AUTH_LIFECYCLE, REALTIME_OFFLINE, ADMIN_PORTAL, DEPLOYMENT_UGREEN_ACC.

## M6 slice 6c — 2026-12-08 — API credentials, public control API

- domain: grant kind `api_credential` with `apiScopes`, `ApiScope`/`API_SCOPES`, `normalizeApiScopes`; capabilities = scopes ∩ Owner bundle;
- application: `listApiCredentials`, `createApiCredential`, `revokeApiCredential` (user actor with `api.manage`); `authenticateToken(…, 'api')` → actor `api_token`; `describeAccess` via `api`;
- contracts: API credential DTOs and requests, `AccessSnapshot.via` adds `api`;
- db: migration `0010_api_credentials` (`api_scopes text[]`, kind check);
- server: `kla_` prefix; `…/api-credentials` routes; `Bearer kla_` on Show state and commands (no cookie fallback, idempotency key required, rate-limited);
- web: People tab section API credentials (create with scopes, secret shown once, revoke);
- tests: 478 unit/component, 34 PostgreSQL integration, 17 Playwright E2E;
- docs: ADR-0012 consequences; M6 6c sections in API_CONTRACT, AUTH_RBAC, DATA_MODEL, SECURITY_MODEL, IDENTITY_AUTH_LIFECYCLE, DEPLOYMENT_UGREEN_ACC.

## M6 slice 6b — 2026-12-08 — role links, members, invitations

- domain: grant kind `role_link` (role bundle minus access-granting capabilities), `roleLinkTtl` (24 h default, 15 min – 7 days); `MemberInvitation`, `acceptInvitation`, `checkMemberChange` (last Owner protection);
- application: `describeAccess`, `grantsOfActor`, `resolveResource`; `listMembers`, `inviteMember`, `revokeInvitation`, `acceptMemberInvitation`, `changeMemberRole`, `removeMember`, `listRoleLinks`, `createRoleLink`, `regenerateRoleLink`, `revokeRoleLink`, `redeemRoleLink`; `access.changed` event;
- contracts: collaboration DTOs, `AccessSnapshot`, realtime `access.state`, revoked reason `access_revoked`;
- db: migration `0009_collaboration` (`role_link` grants, `member_invitations`); invitation acceptance as one transaction;
- server: access, member, invitation and role link routes; role link cookies as management principals; per-socket access push, live re-authorization and cut-off;
- web: People tab (Show and Event), `/join`, `/invite`, access chip, capability-gated tabs and controls, read-only Viewer mode, Request Unlock badge;
- tests: 466 unit/component, 33 PostgreSQL integration, 16 Playwright E2E;
- docs: ADR-0012 consequences; M6 6b sections in API_CONTRACT, AUTH_RBAC, DATA_MODEL, SECURITY_MODEL, IDENTITY_AUTH_LIFECYCLE, REALTIME_OFFLINE, DEPLOYMENT_UGREEN_ACC.

## M6 slice 6a — 2026-12-08 — accounts, magic link, claiming

- domain: `Account`, `MagicLinkChallenge`, `AccountSession` with `normalizeEmail`, `consumeChallenge`, `isSessionActive`, `safeReturnTo`; Show/Event `ownership` + `claimedAt` and `claim`; role bundles as data (`ROLE_BUNDLES`, `permissionsOfRole`, `grantPermissions`), grant kind `member`, capabilities `show.claim`, `event.claim`, `member.manage`, `role_link.manage`, `api.manage`;
- application: `requestMagicLink`, `verifyMagicLink`, `authenticateSession`, `logout`, `getAccountOverview`, `claimShow`, `claimEvent`, `deliverPendingEmails`; user actors authorized through member grants; account-owned Shows when created by a user or inside a claimed Event;
- contracts: account/auth/claim schemas; `ownership`/`expiresAt`/`claimedAt` in Show and Event snapshots; error codes `unauthenticated`, `expired`, `rate_limited`, `not_configured`;
- db: migration `0008_accounts_claims` (accounts, sessions, magic links, e-mail outbox, ownership columns, member grants); `PgAccountStore`; M5 → M6 upgrade test;
- server: `/api/v1/auth/{magic-link,verify,logout}`, `/api/v1/me`, Show/Event claim routes; session cookie next to the anonymous cookies in HTTP and realtime;
- worker: outbox mail loop with SMTP (nodemailer) / log / disabled transports;
- web: `/login`, `/auth/verify`, `/account`, claim notice in Master / Operator / Event Dashboard, sign-in links on denied screens;
- deploy: ACC worker on the `edge` network with SMTP settings;
- tests: 441 unit/component, 30 PostgreSQL integration, 14 Playwright E2E;
- docs: ADR-0012; OPEN_QUESTIONS #12, #13, #15, #21, #39, #40, #47 resolved, #51 added; M6 sections in API_CONTRACT, AUTH_RBAC, DATA_MODEL, SECURITY_MODEL, IDENTITY_AUTH_LIFECYCLE, DEPLOYMENT_UGREEN_ACC.

## M5 — 2026-11-09 — Events, Rooms & Devices

- domain: `EventAggregate` (Event, Rooms, Show placement, Event Boards, Event/Room locks) with pure operations; `duplicateShow` (clean/idle copy); Devices and pairing sessions (`createDevice`, `assignBoard`, `revokeDevice`, `deviceStatus`, one-time short-lived codes); Board ownership Show XOR Event with `room`/`event` sources; grants with Event scope (`anonymous_event_owner`) and M5 capabilities;
- application: `executeEventCommand` (single Event mutation path: capability, idempotency, revision, Event/Room/Show lock gate, audited override, atomic save, `event.changed`), Show creation/attach/duplicate, Event projections (dashboard summaries, Room/Central Agenda Boards), Device pairing/management/display, Board share list/create/revoke;
- contracts: Event/Room/placement/Board commands, `EventStateSnapshot`, Device and pairing DTOs, share management, realtime `event.state`, `device.snapshot`, `devices.state`, `access.revoked`; `show.context` breadcrumb;
- db: migration `0007_events_rooms_devices` (additive; composite FK keeps Rooms inside their Event), repositories for Events, Devices, pairing, shares; M4 → M5 upgrade test;
- server: Event/Device/pairing/share routes, Event-cookie access to placed Shows, realtime roles `event` and `device`, live Device re-routing and revocation cut-off, sparse presence;
- web: Event Dashboard, Room View, Devices & Boards page, `/device` pairing/display, New Event, share-link and Device management on the Show Boards page, breadcrumb in Show views, revoked share state;
- tests: 370 unit/component, 25 PostgreSQL integration, 13 Playwright E2E (suite 3× green); local Docker build and ACC upgrade rehearsal (M4 images with data → M5 images);
- docs: ADR-0011; M5 sections in EVENTS_ROOMS_MASTER, DEVICES_SHARING, DATA_MODEL, API_CONTRACT, REALTIME_OFFLINE, SECURITY_MODEL, DEPLOYMENT_UGREEN_ACC; OPEN_QUESTIONS #47-50.

## Deployment slice — 2026-11-09 — containers, GHCR, UGREEN ACC

- images: `apps/{web,server,worker}/Dockerfile` (Node 24 Alpine, pnpm 12, multi-stage, non-root, OCI labels, Node-native healthchecks); `.dockerignore`; Next.js `standalone` output for container builds only (`KLOCKR_STANDALONE=1`) with the Docker-internal rewrite fallback `KLOCKR_SERVER_URL=http://server:4000`; turbo build env declares both;
- server: one-shot migration entrypoint `dist/migrate.js` (real Drizzle migrations, exits non-zero on failure); `KLOCKR_PUBLIC_URL` validated in config and logged at startup;
- CI: `publish` job (after `check`, pushes to `main` only) builds and pushes `ghcr.io/gdekeijzer/klockr-{web,server,worker}` with `latest` + Git SHA via official Docker actions and `GITHUB_TOKEN`;
- deploy: `deploy/acc/compose.yml` for the UGREEN Docker Composer (PostgreSQL 18 bind mounts, migrate → server/worker → web, ports 3100/4100 only, no proxy);
- docs: `DEPLOYMENT_UGREEN_ACC.md` (Cloudflare Tunnel routes, update, logs, backup/restore, ACC/PRD isolation); DEPLOYMENT_RUNTIME, CI_CD_RELEASE, OPEN_QUESTIONS #24-26 resolved;
- tests: server config test; local Docker acceptance of the full stack.

## M4 review — 2026-11-09 — OPEN_QUESTIONS #43-46 resolved

- #43: a hidden Current renders `STAND BY` on Boards; the projection carries only `standBy` (no title/metadata/timer/warning/timing of the hidden item), the next visible item is never promoted;
- #44: CONFLICT is a status of the item (dashed amber outline + label, linked time in the tooltip); the engine never projects a linked item more than the tolerance before the end of its predecessor, so no block overlaps a Current item; timeline scale 8 px/min for readable titles;
- #45: Board source modes `primary | all | selected`; FOH / Production defaults to `all` (dynamic, new Queues appear automatically); Speaker Confidence stays `primary`; migration `0006_board_source_mode` (existing explicit selections become `selected`); Boards page source selector;
- #46: several active Messages; one dominant Message per Board (priority, then most recent; clear/expiry falls through to the next), `compareMessages`, `dominantMessage`, `selectDominantMessage` (same rule client-side);
- tests: 335 unit/component, 22 PostgreSQL integration, 10 Playwright E2E (STAND BY, dynamic `all`, multiple Messages and timeline no-overlap asserted); full suite 3× green;
- docs: OPEN_QUESTIONS #43-46 closed; BOARDS_AUDIENCES, QUEUES_SCHEDULING, DATA_MODEL, API_CONTRACT, PROJECT_STATUS updated.

## M4 — 2026-11-09 — Boards + Multi-Queue

- domain: `ShowAggregate` as the single consistency boundary (one Show revision for CAS, per-Queue revisions for gating); peer Queues with discipline, position and one Primary; relations with offset, preserve-offset, cycle checks and CONFLICT; multi-Queue schedule engine (`calculateShowSchedule`); suggested follow (pending / accepted / ignored / stale, never auto-follow); `moveItemToQueue`; audiences and item visibility / published notes; Board configuration with 7 presets and a constrained component model; Messages with audiences, priority and TTL; capabilities `queue.create`, `queue.delete`, `relation.manage`, `board.manage`, `message.send`;
- application: `mutateShow` as the one mutation path for all Show/Queue/timer commands (permission → idempotency → revision → lock gate/override audit → apply → suggestion reconcile + normalisation → atomic save → events); server-side scoped `toBoardSnapshot`; Board preview; per-Board share links;
- contracts: Queue/relation/suggestion/Board/Message commands, `ShowStateSnapshot`, `BoardStateSnapshot`, `ShowCommandResponse`, realtime `show.state`;
- db: migration `0005_multi_queue_boards` (Show revision, Queue discipline/position, item visibility/notes audiences, Board configuration, Board sources, relations, suggestions, Messages, data migration of existing Boards) and `saveShowAggregate` in one transaction;
- server: new commands on the commands endpoint, Board preview endpoint, per-Board share, realtime `show.state` to operators and scoped `board.snapshot` per Board (no raw timer events to Boards);
- web: Operator Queue tabs (★ Primary, running dot, SUGGESTED), suggestion banner with GO / Ignore, running timers of other Queues, Message panel; Master multi-Queue overview, structure with Queue add/move, Queue panel (Primary, discipline, delete), List / Timeline, relations, visibility and Move to Queue in the inspector; Boards page with preview and configuration; generic `BoardView` renderer for all presets;
- tests: 325 unit/component, 22 PostgreSQL integration, 10 Playwright E2E (multi-Queue/relations/suggestions flow and Boards/audiences/Messages/outage flow added); full E2E suite 3× repeated green;
- docs: M4 sections in QUEUES_SCHEDULING, BOARDS_AUDIENCES, DATA_MODEL, API_CONTRACT, REALTIME_OFFLINE, SECURITY_MODEL; OPEN_QUESTIONS #43-46.

## M3 — 2026-11-10 — Scheduling + Master

- review: M3 approved; OPEN_QUESTIONS #41 (Strict never projects an explicitly planned item earlier) and #42 (timer duration = planned duration; live adjustments never change it) resolved.

- domain: schedule engine (`calculateSchedule`, `classifyOffset`) with Planned / Projected / Actual, Strict / Sliding, fixed anchors, recovery-to-anchor, soft scheduled start; schedule operations (`setItemSchedule`, `setQueueTimingMode`, `setShowSchedule`, `transitionItemTimer`); locks with inheritance (`effectiveLock`, `setLock`, `releaseLock`, `requestUnlock`); actual start/end recorded by START/current/END; capabilities `schedule.*`, `lock.*`, `audit.read`;
- application: `mutateQueue` as the single aggregate mutation path for Queue AND timer commands (lock gate, audited Emergency Override, audit records in the same transaction); new commands `item.setSchedule`, `queue.setTimingMode`, `show.setSchedule`, `lock.set`, `lock.release`, `lock.requestUnlock`; `getAuditTrail`;
- contracts: schedule/lock/audit DTOs, `override` envelope, error `locked`;
- db: migrations `0003_scheduling_locks`, `0004_audit_sequence`; locks, unlock requests and audit in `saveQueue`;
- server: `GET /api/v1/shows/:showId/audit`, `423 locked`;
- web: Master View (tree, rundown with planned/projected/shift/status/anchor/lock, inspector with Planned/Projected/Actual, locks, timing settings, audit), Operator schedule bar and schedule facts, `/edit` → `/master`;
- tests: 286 unit/component, 16 PostgreSQL integration, 8 Playwright E2E (M3 flow + scheduled warning);
- docs: scheduling/lock/audit implementation, API/realtime/security/data-model M3 sections, OPEN_QUESTIONS #6-8 baselines and #38-42.

## M2 — 2026-11-09 — Queue operations

- review: M2 approved; OPEN_QUESTIONS #34-37 resolved (Next skips completed items; Note title may show on the Speaker Board, `notes` never; Group collapse is local UI state; `on_previous_end` stays a Queue Item property).

- domain: Queue aggregate with one-level Groups, universal Queue Item (subtitle, notes, tags, active, completedAt, startMode, warning override, created/updated, revision), dense ordering (`layoutOf`/`orderedItems`), derived `nextItem` and lifecycle, pure operations incl. `endItem` (END / END + NEXT, stops a live timer as part of END, starts the next timer only with start mode `on_previous_end`), percent **and** absolute thresholds with `resolveItemThresholds` (Show -> Queue -> Item); capabilities `queue.read`, `queue.manage`, `item.control`, `show.manage`;
- application: `executeQueueCommand` (permission per command, idempotency, expected Queue revision, automatic re-evaluation of lost races, `queue.changed` events), `QueueRepository` port with atomic `saveQueue`, Queue/Board projections;
- contracts: Queue command DTOs, Queue/Board snapshots, `showCommandSchema` for the shared commands endpoint, `queue.state` realtime event;
- db: migration `0002_queue_operations` (queue_groups; Queue/Item/Show columns; data migration for M1 Shows) and transactional diff-based `saveQueue`;
- server: Queue commands on `/api/v1/shows/:showId/commands`, per-audience realtime rooms, Board projection pushed on every Queue change;
- web: Operator View rebuilt around Current / Next / Queue preview with separate END and END + NEXT, Queue Editor (`/show/<id>/edit`) with presets, inspector, drag & drop, Groups and inherited warning settings, Speaker Board follows Current;
- tests: 231 unit/component, 12 PostgreSQL integration (incl. atomic END + NEXT and restart reload), 6 Playwright E2E;
- docs: canonical production domain `klockr.live` recorded (CLAUDE.md, README, TECHNICAL_ARCHITECTURE, DEPLOYMENT_RUNTIME, OPEN_QUESTIONS #1/#24; `KLOCKR_PUBLIC_URL` config, no hardcoded domain in runtime code); Queue implementation notes, END-with-live-timer decision, threshold inheritance, API/realtime/security/data-model M2 sections, OPEN_QUESTIONS #34-37.

## M1 — 2026-11-09 — Anonymous Quick Timer vertical slice

- domain: `createQuickTimerShow` (anonymous Show, Program Queue, timed Queue Item, Speaker Board, 7-day expiry), access grants with capability bundles and scope (`grantPermits`), derived `timerPhase` with percentage-based KLOCKR defaults (warning <= 20 %, critical <= 5 % of configured duration; OPEN_QUESTIONS #5 resolved);
- application: `createQuickTimer`, `createBoardShare`, `getShowState`, `getBoardState`, `runShowTimerCommand`, `timer.configure`, `authenticateToken`, `GrantAuthorizer`; events carry `showId`;
- contracts: Show/Board snapshots, create/share DTOs, typed realtime event maps;
- db: migration `0001_quick_timer` (shows, queues, queue_items, item_timers, boards, access_grants, idempotency_records) and PostgreSQL repositories (compare-and-set timer writes, durable idempotency);
- server: HTTP API (`/api/v1/shows`, `/state`, `/commands`, `/board-shares`, `/board/state`), HttpOnly owner cookie, hashed type-prefixed tokens, rate limits, log redaction, Socket.IO realtime read channel with snapshot-on-connect, migrations shipped with the bundle;
- web: New Quick Timer page, Operator View, Speaker Board, revision-gated realtime client with clock-offset estimation and offline projection; tokens generated from `docs/design/tokens.json`; self-hosted fonts;
- tests: 141 unit/component, 6 PostgreSQL integration, 4 Playwright E2E (sync flow, server outage + restart, invalid board link, foreign browser); E2E added to CI;
- docs: realtime/API/security/data-model implementation sections, development guide, default thresholds documented in TIMER_ENGINE.md.

## M0 review — 2026-11-09

- timer states reduced to `idle | running | paused | stopped`; removed `ended`, `endedAt`, `endTimer` and the `item.end` command/contract (END / NEXT is a Queue Item command, added with Queue Items);
- START after STOP confirmed as restart from full duration; explicit tests that previous-run adjustments do not leak;
- adjustment contract examples across zero (`02:00 +00:30`, `+00:10 -00:30`, `+02:14 +00:30`) as tests and in `TIMER_ENGINE.md`;
- `OPEN_QUESTIONS.md` #31-33 resolved; `API_CONTRACT.md` and `REALTIME_OFFLINE.md` no longer list a timer END;
- recreated `.claude/commands/*` and `.github/PULL_REQUEST_TEMPLATE.md`; `MANIFEST.md` lists M0 additions;
- Prettier no longer formats Markdown/docs.

## M0 — 2026-11-09 — Repository bootstrap and domain/application kernel

- pnpm/Turborepo monorepo with web/server/worker apps and domain/application/contracts/db/ui/config packages;
- strict TypeScript 6.0, ESLint 10 (type-aware, architecture boundary rules), Prettier;
- timestamp-derived timer domain kernel with `Clock`/`ManualClock` and 30 deterministic tests;
- application command layer with idempotency, optimistic revisions, capability-based authorization port and event publishing that cannot block the timer;
- Zod contracts for timer commands, snapshots, errors and health;
- Drizzle/PostgreSQL setup with bootstrap migration and integration tests; local Compose PostgreSQL on port 54329;
- Fastify server and worker health/bootstrap behavior; Next.js placeholder page;
- GitHub Actions CI: frozen install, format, lint, typecheck, tests, migrations + integration tests, build;
- docs: `DEVELOPMENT.md`, selected versions, timer implementation notes, open questions #31-33.

## v1.0 — 2026-11-08 — Claude Code bootstrap baseline

- accepted TypeScript/Next.js/Fastify/PostgreSQL/Drizzle architecture boundaries;
- made `packages/application` mandatory;
- added separate `apps/worker` runtime boundary;
- accepted anonymous management grant + magic-link claim/login model;
- accepted temporary role links, read-only Board grants, persistent Device credentials and scoped API tokens;
- accepted Platform Admin read-only support + explicit audited impersonation;
- formalized graceful anonymous 7-day expiry/cleanup behavior;
- accepted one authoritative realtime server/no Redis for V1;
- accepted DEV/TST -> ACC -> PRD deployment topology;
- ACC/PRD are separate Docker Compose projects with their own PostgreSQL containers/volumes/secrets;
- formalized build-once/promote-the-same-images release rule;
- added CI/CD, deployment/runtime, release runbook and identity/lifecycle documentation;
- added ADR-0007 through ADR-0010;
- added first Claude Code M0 bootstrap prompt and `/start-m0` command.

## v0.3 — 2026-11-08 — UX/design baseline

- KLOCKR visual direction and semantic color system;
- design tokens and UI component contracts;
- UX patterns and design reference mockups;
- low-light Speaker/Confidence behavior.

## v0.2 — functional review

- incorporated linked-queue shift behavior, override visibility, lock emergency override, anonymous expiry safety, offline robustness and Board preset requirements.
