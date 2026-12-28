# API and command contract

## Principle

External API and internal UI converge on the same application command layer. An API-triggered START should behave like the Operator pressing START, subject to permissions and command options.

## Authentication/scoping

Each external integration uses its own revocable API credential with explicit scopes. Do not reuse browser sessions, Board shares or Device credentials as API tokens.

## API style

Recommended V1:

- REST/HTTP for commands, resources and external automation;
- realtime socket channel for snapshots/state events;
- versioned public namespace, e.g. `/api/v1`.

The exact routing can be refined during implementation.

## Write-command requirements

Each mutation should support:

- authenticated/scoped actor;
- validated payload;
- permission check;
- optional expected revision for concurrency-sensitive writes;
- idempotency key for commands likely to be retried;
- command/correlation ID in logs/result.

## Canonical command families

### Show / Queue / Item

- create anonymous Show;
- claim Show;
- create/update/duplicate/move Queue;
- create/update/duplicate/move Group;
- create/update/duplicate/move Queue Item;
- activate/deactivate/skip item;
- set current / GO item;
- END item / END+NEXT.

### Timer

- start;
- pause;
- resume;
- stop;
- adjust;
- restart/reset where product UX allows it (START on a stopped timer is a restart).

END is not a timer command; it is `END item / END+NEXT` under Queue Items above.

### Scheduling

- update planned time/duration;
- set/clear fixed anchor;
- apply/review projected Sliding shift;
- change timing mode/settings.

### Messages

- publish;
- clear;
- expire.

### Boards / Devices

- create/update Board;
- issue/revoke share;
- begin/complete device pairing;
- assign/revoke Device.

### Locks

- lock;
- unlock;
- request unlock;
- emergency override.

## Command vs timer nuance

`START TIMER` and `GO ITEM` are separate concepts.

- `START TIMER` starts a specific timer capability and does not necessarily change Queue current.
- `GO ITEM` changes operational current according to Queue semantics and may start the item's timer according to configured behavior.

This distinction is important for later Companion/OSC integration.

## Suggested result envelope

A mutation result should communicate at least:

- success/failure;
- command ID;
- new revision;
- affected object IDs;
- structured error code when rejected;
- optional warnings (e.g. linked shift pending).

## Error categories

At minimum distinguish:

- validation;
- unauthenticated;
- unauthorized;
- locked;
- conflict/stale revision;
- invalid state transition;
- not found;
- expired/revoked access;
- rate limited;
- internal failure.

## Realtime events

Recommended logical event set:

- `show.snapshot`;
- `show.changed`;
- `queue.changed`;
- `queue.current.changed`;
- `item.changed`;
- `timer.state.changed`;
- `schedule.changed`;
- `message.changed`;
- `lock.changed`;
- `device.status.changed`;
- `presence.changed`.

Keep wire events coarse enough that clients can evolve without coupling every UI component to backend internals.

## Versioning

Public API behavior is versioned. Internal code may evolve behind the application-command boundary.

## Implemented in M1

All bodies are validated with `packages/contracts`. Errors use `{ error: { code, message, details? } }` with HTTP status: `validation_failed` 400, missing/invalid credential 401, `forbidden` 403, `not_found` 404, `revision_conflict`/`invalid_transition` 409, `idempotency_conflict` 422.

| Method | Path | Credential | Purpose |
| --- | --- | --- | --- |
| POST | `/api/v1/shows` | none (rate-limited 20/min/IP) | Anonymous New Show + Quick Timer `{ durationMs }` -> `{ showId, boardShareToken }`; owner credential set as HttpOnly cookie |
| GET | `/api/v1/shows/:showId/state` | owner cookie | Operator projection of Show State |
| POST | `/api/v1/shows/:showId/commands` | owner cookie | Timer command: `timer.start` / `pause` / `resume` / `stop` / `adjust` / `configure` (+ optional `idempotencyKey`, `expectedRevision`) |
| POST | `/api/v1/shows/:showId/board-shares` | owner cookie | New read-only Speaker Board credential |
| GET | `/api/v1/board/state` | `Authorization: Bearer klb_…` (rate-limited) | Board projection |

The web client uses the command id as idempotency key, so retried requests never apply twice.

## Implemented in M2

`POST /api/v1/shows/:showId/commands` (owner cookie) also accepts Queue commands (`packages/contracts/src/queue.ts`). Same envelope (`commandId`, optional `idempotencyKey`, optional `expectedRevision` = Queue revision). Response: `{ queue: QueueSnapshot, createdId }`.

| Command | Capability | Payload |
| --- | --- | --- |
| `item.add` | `queue.manage` | `title`, optional `subtitle`, `notes`, `tags`, `durationMs` (null = no timer), `active`, `startMode`, `groupId`, `index` |
| `item.update` | `queue.manage` | `queueItemId`, `patch` {title, subtitle, notes, tags, startMode, durationMs (null removes the timer)} |
| `item.delete` / `item.duplicate` | `queue.manage` | `queueItemId` |
| `item.move` | `queue.manage` | `queueItemId`, `groupId` (null = top level), `index` |
| `item.setActive` | `queue.manage` | `queueItemId`, `active` |
| `item.setWarning` | `queue.manage` | `queueItemId`, `warning` (rule or null = reset to inherited) |
| `group.add` / `group.rename` / `group.delete` / `group.duplicate` / `group.move` | `queue.manage` | `title` / `groupId` (+ `title` / `index`) |
| `queue.setWarning` | `queue.manage` | `warning` (rule or null = reset to Show default) |
| `show.setWarning` | `show.manage` | `warning` (rule) |
| `queue.setCurrent` | `item.control` | `queueItemId` |
| `item.end` | `item.control` | `queueItemId` (must be current), `next` (false = END, true = END + NEXT) |

Presets (Timer, Speaker, Note, Break) are UI only and all send `item.add`. `GET /api/v1/shows/:showId/state` returns `{ show, board, queue }`; `GET /api/v1/board/state` returns `{ board, queueRevision, current, warning, timer, serverTime }`. Without `expectedRevision` a lost compare-and-set race is re-evaluated against the fresh state (max. 3 attempts); with it, a mismatch is `409 revision_conflict`.

## Implemented in M3

- New Queue commands on `POST /api/v1/shows/:showId/commands`: `item.setSchedule` {queueItemId, plannedStartAt?, plannedDurationMs?, fixedAnchor?} and `queue.setTimingMode` {mode|null} and `show.setSchedule` {timingMode?, timeZone?, scheduleDate?, toleranceMs?, severeBehindMs?} (`schedule.manage`); `lock.set` / `lock.release` {target} (`lock.manage`); `lock.requestUnlock` {target, reason?} (`lock.request`). `startMode` accepts `scheduled`.
- Envelope: optional `override: { reason }` = explicit Emergency Override of a lock (`lock.override`, always audited).
- Error `locked` → **HTTP 423** with `details.lock` {id, target} and `details.inheritedFrom`.
- `GET /api/v1/shows/:showId/audit?limit=` (owner cookie, `audit.read`) → `{ events: [{ id, at, actor, action, resource, details }] }`, newest first.
- `POST /api/v1/shows` accepts optional `timeZone` (IANA) and `scheduleDate` (YYYY-MM-DD); the web client sends the creating browser's values.
- Queue snapshots carry the planning inputs (`plannedStartAt`, `plannedDurationMs`, `fixedAnchor`, `actualStartAt`, `actualEndAt`, `showSchedule`, `timingMode`, `locks`, `unlockRequests`); projected values are derived by clients with the domain engine.

## Implemented in M4

- `POST /api/v1/shows/:showId/commands` accepts the new commands: `queue.create / update / move / setPrimary / delete`, `item.moveToQueue`, `item.setVisibility`, `relation.create / update / delete`, `suggestion.accept / ignore`, `board.create / update / delete`, `message.send / clear`. `item.add`, `group.add`, `queue.setWarning`, `queue.setTimingMode` take an optional `queueId` (default: Primary). The response is `ShowCommandResponse { state, createdId? }` with the full Show State snapshot.
- Board `sources` in `board.update` / snapshots: `{ kind: 'primary' } | { kind: 'all' } | { kind: 'selected', queueIds }`. Board projections carry `standBy` per Queue (hidden Current) and Messages in display order (first = dominant).
- `GET /api/v1/shows/:showId/state` returns `ShowStateSnapshot { show {id, title, revision, primaryQueueId, …}, queues[], relations[], suggestions[], boards[], messages[], serverTime }`.
- `POST /api/v1/shows/:showId/board-shares` accepts `{ boardId? }` (default: the first Board) and returns a read-only token for exactly that Board.
- `GET /api/v1/shows/:showId/boards/:boardId/preview` (management) returns the same scoped `BoardStateSnapshot` a Board token receives.
- `GET /api/v1/board/state` (Board token) returns `BoardStateSnapshot { board, version, timeZone, queues[], messages[], serverTime }`.
- New capabilities: `queue.create`, `queue.delete`, `relation.manage`, `board.manage`, `message.send`. A Board share holds only `board.read`.

## Implemented in M5

- `POST /api/v1/events` (sets the Event owner cookie) · `GET /api/v1/events/:eventId/state` · `POST /api/v1/events/:eventId/commands` (`event.update`, `room.create/update/move/delete`, `show.place`, `show.detach`, `board.create/update/delete` for Event Boards with `room`/`event` sources, `lock.set/release` on event/room) → `{ state: EventStateSnapshot, createdId }`.
- `POST /api/v1/events/:eventId/shows` (new Show in the Event; sets its own owner cookie) · `POST /api/v1/events/:eventId/shows/attach` (needs Event AND Show owner cookie) · `POST /api/v1/shows/:showId/duplicate` (clean copy; placed in the same Event when the browser manages it).
- `GET /api/v1/events/:eventId/boards/:boardId/preview`.
- Devices per scope: `GET|POST /api/v1/{shows|events}/:id/devices` (`device.pair`, `device.rename`, `device.assign`, `device.revoke`, `device.remove`).
- Pairing (display side, no credential): `POST /api/v1/devices/pairing` → `{ code, pairingSecret, expiresAt }`; `POST /api/v1/devices/pairing/claim` → 202 pending, 200 `{ deviceId, deviceToken }` once, 410 expired/used. Paired display: `GET /api/v1/device/state` (Bearer `kld_…`, 401 when revoked).
- Share links: `GET /api/v1/{shows|events}/:id/board-shares`, `POST /api/v1/shows/:showId/board-shares` and `POST /api/v1/events/:eventId/board-shares` (`{ boardId?, label? }` → `{ shareId, boardId, boardShareToken }`), `POST …/board-shares/:shareId/revoke`.
- `GET /api/v1/shows/:showId/state` and command responses carry `show.context` (Event/Room breadcrumb). Show endpoints accept the Show owner cookie OR the owner cookie of the Event the Show is placed in.
- New capabilities: `event.read`, `event.manage`, `room.manage`, `show.create`, `show.move`, `show.duplicate`, `device.read`, `device.manage`, `device.pair`, `board.share.manage`.

## Implemented in M6 — slice 6a (accounts, magic link, claiming)

- `POST /api/v1/auth/magic-link` `{ email, returnTo? }` → always `202` (no account enumeration); at most 5 links per address per hour (extra requests are dropped silently), 5 requests/min per client. `503 not_configured` when the server has no `KLOCKR_PUBLIC_URL`. The link is `${KLOCKR_PUBLIC_URL}/auth/verify#token=klm_…`; the request Host is never used.
- `POST /api/v1/auth/verify` `{ token }` → `200 { account, returnTo }` and sets the `klockr_session` cookie (HttpOnly, SameSite=Strict, 30 days); `410 expired` for an expired, used or unknown link. The token is consumed only by this explicit POST (the page shows a Sign in button), so mail scanners cannot burn it. `returnTo` accepts relative paths only.
- `POST /api/v1/auth/logout` → `204`, revokes the session and clears the cookie.
- `GET /api/v1/me` → `{ account, events, shows }` (scopes the account holds a member grant on, with role); `401 unauthenticated` without a session.
- `POST /api/v1/shows/:showId/claim` and `POST /api/v1/events/:eventId/claim` → `{ claimed: boolean, showIds }` (`claimed: false` when this account already owned it). Needs a session (`401`) AND the anonymous owner cookie with `show.claim` / `event.claim` (`403`). Idempotent for the same account; `409 invalid_transition` when another account owns it. Claiming an Event also claims its anonymous Shows.
- Show and Event endpoints accept a session whose account holds a member grant with the needed capability, next to the existing anonymous owner cookies.
- Snapshots carry `ownership: 'anonymous' | 'account'`, `expiresAt` (null once claimed) and `claimedAt` on the Show and on the Event.
- New error codes: `unauthenticated` (401), `expired` (410), `rate_limited` (429), `not_configured` (503).

## Implemented in M6 — slice 6b (members, invitations, role links)

Per scope `{shows|events}/:id` (any management principal; the use case checks the capability):

- `GET …/access` → `AccessSnapshot { via: account|anonymous|role_link, role, label, expiresAt, permissions[] }` — UI gating only; every command is re-checked.
- Members (`member.manage`, Owner of a claimed scope): `GET …/members` → `{ members[], invitations[] }` (pending only); `POST …/invitations { email, role }` → 201 (e-mail via the outbox; replaces a pending invitation for the same address; 409 for a current member; 403 for anonymous owners); `POST …/invitations/:id/revoke`; `POST …/members/:grantId/role { role }`; `POST …/members/:grantId/remove`. Demoting or removing the last Owner → 409 `invalid_transition`.
- Role links (`role_link.manage`): `GET …/role-links` (active only); `POST …/role-links { role: master|operator|viewer, label?, ttlMs? }` → 201 `{ roleLink, roleLinkToken }` (default 24 h, 15 min – 7 days; the secret is returned once); `POST …/role-links/:id/regenerate` (same role/label/lifetime, old secret stops at once); `POST …/role-links/:id/revoke`.
- `POST /api/v1/role-links/redeem { token }` → `{ scope, role, label, expiresAt }` and an HttpOnly SameSite=Strict cookie `klockr_role_<scope>` that expires with the link. The share URL is `/join#token=klr_…` (built by the client from its own origin).
- `POST /api/v1/invitations/accept { token }` → `{ account, scope, joined }` and the session cookie. The e-mailed URL is `${KLOCKR_PUBLIC_URL}/invite#token=kli_…`; it is accepted only by an explicit click.
- Realtime: management sockets receive `access.state` (their `AccessSnapshot`) on connect and when their access changes; `access.revoked` now also carries `access_revoked` (role link revoked, membership removed).

## Implemented in M6 — slice 6c (API credentials, public control API)

- Management (browser, `api.manage` = Owner signed in with an Account on a claimed Show/Event; anonymous owners and role links get 403): `GET …/api-credentials` (active only) → `{ apiCredentials: [{ id, label, scopes, createdAt, revokedAt }] }`; `POST …/api-credentials { label, scopes[] }` → 201 `{ apiCredential, apiToken }` (secret `kla_…`, returned once; rate-limited 20/min); `POST …/api-credentials/:id/revoke`. Credentials do not expire; revocation is immediate.
- Scopes (closed list): `show.read` (state, Queues, schedule; plus the Event on an Event credential), `timer.control`, `item.control` (current/next), `message.send`. A credential never edits structure, manages access, overrides locks or reads Boards/Devices.
- Public API: `GET /api/v1/shows/:showId/state` and `POST /api/v1/shows/:showId/commands` accept `Authorization: Bearer kla_…`. With a bearer header only that credential counts (no cookie fallback); Board, Device, role-link, invitation and session secrets are refused (401). An Event credential reaches the Shows placed in that Event.
- API commands must carry `idempotencyKey` (8–128 chars; 400 `validation_failed` without); a retry with the same key returns the original outcome. `expectedRevision` stays optional. Commands outside the scopes → 403 `forbidden`.
- Bearer requests on these two endpoints are rate-limited (300/min per client IP, 429 `rate_limited`); browser (cookie) requests are not.
- Example: `curl -H "Authorization: Bearer kla_…" -H "Content-Type: application/json" -d '{"commandId":"<uuid>","idempotencyKey":"companion-btn-17","type":"timer.start","payload":{"queueItemId":"<id>"}}' https://<host>/api/v1/shows/<showId>/commands`.
- Not in V1: realtime (Socket.IO) for API credentials; integrations poll `GET …/state`.

## Implemented in M6 — slice 6d (platform support)

Only the browser's own session of an Account listed in `KLOCKR_PLATFORM_ADMINS` (never an impersonation session): 401 without a session, 403 otherwise. Metadata only, never secrets.

- `GET /api/v1/platform/overview` → counts (Accounts, Shows/Events by ownership, Devices, active grants per kind).
- `GET /api/v1/platform/accounts?query=` (e-mail contains, max 50) → `{ accounts: [{ id, email, createdAt, lastLoginAt, scopes, platformAdmin }] }`.
- `GET /api/v1/platform/shows?query=` (title contains or exact Show id, max 50) → `{ shows: [...] }`.
- `GET /api/v1/platform/shows/:showId` → `{ show, grants[], audit[] }` (grants of the Show and its Event incl. revoked; audit tail 30). The view is recorded (`support.show.view`).
- `POST /api/v1/platform/grants/:grantId/revoke { reason }` → revokes any grant; recorded in the Show/Event audit trail (actor `platform_admin`) and the platform trail; open connections are closed.
- `POST /api/v1/platform/impersonation { accountId, reason }` → 201 `{ account, expiresAt }` (1 hour); sets the HttpOnly support cookie `klockr_support` next to the own session, plus a readable marker `klockr_support_active=1` (no secret). Refused for oneself and for other Platform Admins; reason 5–200 characters. One impersonation at a time (a new start ends the previous one).
- `POST /api/v1/platform/impersonation/end` → ends it (audited), clears both cookies, closes the impersonated realtime connections. `POST /api/v1/auth/logout` during impersonation only ends the impersonation.
- `GET /api/v1/platform/audit` → newest 100 platform audit records.
- `GET /api/v1/me` adds `support: { platformAdmin, impersonation: { adminEmail, startedAt, expiresAt } | null }`; while impersonating, `account` and `scopes` are the impersonated user's.
- Audit actors (`AuditEventDto.actor`, lock holders) may carry `impersonatedBy` (the Platform Admin's Account id).

## Implemented in V1.1 — slice 11a (platform staff login, ADR-0014)

All `/api/v1/platform/*` support endpoints of 6d/7a/7b now require a **platform session**: the browser's own Account session plus the `klockr_platform` cookie (HttpOnly, SameSite=Strict, bound to that Account session, idle 30 min, at most 12 h). Without it: 401 (no Account session) or 403 `forbidden` with `details.platformSignIn: true`. Each endpoint checks a platform capability (`platform.read`, `platform.access.revoke`, `platform.impersonate`, `platform.lifecycle`, `platform.staff.manage`); dangerous ones also a second-factor confirmation younger than 10 minutes: 403 `step_up_required`.

- `GET /api/v1/platform/me` → `{ next: sign_in | none | enrol | verify | ready, account, staff: { role, status, totpEnrolled, capabilities, recoveryCodesLeft } | null, bootstrap, session: { expiresAt, stepUpFresh } | null, configured }`.
- `POST /api/v1/platform/enrol/start` → `{ secret, otpauthUri }` (invited staff, or a bootstrap-listed Account while no Owner exists; 503 `not_configured` without `KLOCKR_SECRET_KEY`).
- `POST /api/v1/platform/enrol/confirm` `{ code }` → `{ recoveryCodes }` (10, shown once) and the platform cookie.
- `POST /api/v1/platform/session` `{ code }` (authenticator or recovery code) → 204 and the platform cookie. Wrong codes: 400; after 5 wrong codes per Account in 5 minutes: 429.
- `POST /api/v1/platform/session/end` → 204 (also ends an impersonation of this browser).
- `POST /api/v1/platform/step-up` `{ code }` → 204.
- `POST /api/v1/platform/recovery-codes` (step-up) → `{ recoveryCodes }` (replaces all).
- Staff (`platform.staff.manage`, mutations with step-up): `GET /api/v1/platform/staff` → `{ staff: [{ accountId, email, role, status, totpEnrolled, addedByEmail, createdAt, lastSignInAt }] }`; `POST /api/v1/platform/staff` `{ email, role }` (201, e-mail to the new member); `POST /api/v1/platform/staff/:accountId/role` `{ role }`; `POST …/suspend`, `…/reactivate`, `…/reset-2fa`, `…/remove`. Nobody changes their own staff access (400); the last active Owner cannot be demoted, suspended, reset or removed (400).
- `POST /api/v1/platform/impersonation/end` works with the own Account session alone. `GET /api/v1/platform/system` adds `warnings` (`bootstrap_list_set`, `secret_key_missing`). New error code `step_up_required` (403).

## Implemented in V1.1 — slice 11b (accounts in the platform portal)

All behind the platform session (slice 11a); every action needs a `reason` (5–200 characters) and writes a platform audit record.

- `GET /api/v1/platform/accounts?query=&status=all|blocked|staff&offset=` → `{ accounts: [{ id, email, createdAt, lastLoginAt, scopes, platformAdmin, blockedAt }], total }` (e-mail contains or exact id; newest first; 50 per page). Replaces the 6d search (`query` keeps working).
- `GET /api/v1/platform/accounts/:accountId` → `{ account: { id, email, displayName, createdAt, lastLoginAt, blockedAt, blockedReason }, staff, scopes: [{ kind, id, title, role, eventName }], sessions: [{ id, createdAt, expiresAt, impersonatedByEmail }], apiCredentials: [{ id, label, scopeTitle, apiScopes, createdAt, active }], pendingEmailChange, audit }`. Viewing is audited (`support.account.view`). Never secrets.
- `POST /api/v1/platform/accounts/:accountId/sign-out-everywhere` `{ reason }` (`platform.access.revoke`) → `{ sessions }`.
- `POST …/block` / `…/unblock` `{ reason }` (`platform.account.manage`, step-up) → `{ ok: true }`. A block ends all sessions (realtime connections closed) and pauses API credentials of Shows/Events whose every owner is blocked; Boards, Devices and role links keep working. Never oneself (400); staff only by an Owner (403); never the last active Owner (400).
- `POST …/email` `{ email, reason }` (`platform.account.manage`, step-up) → 202; a single-use link (24 h, `klc_` token in the URL fragment) goes to the new address. 400 when the address is in use.
- `POST /api/v1/account/email-change/confirm` `{ token }` (public; rate-limited) → `{ email }`; the old address is told. 403 `expired` for used, replaced or expired links.
- A blocked Account gets no magic link (silently), cannot complete a sign-in or accept an invitation (403 `forbidden`), and cannot be impersonated.

## Implemented in V1.1 — slice 11c (Shows/Events, access, account deletion)

Behind the platform session; every action needs a `reason` (5–200 characters) and is audited.

- `GET /api/v1/platform/scopes?query=&kind=all|show|event&state=all|claimed|anonymous|deleted&offset=` → `{ scopes: [{ kind, id, title, ownership, eventId, eventName, owners, createdAt, lastActiveAt, expiresAt, deletedAt }], total }` (title/name contains, exact id, or owner e-mail contains; 50 per page).
- `GET /api/v1/platform/scopes/:kind/:id` → `{ scope, counts: { queues, items, boards, rooms, runningTimers }, shows, devices: [{ id, name, boardName, createdAt, lastSeenAt, revokedAt, online }], grants, audit, purgeAt }`; the view is audited (`support.scope.view`). Grants now carry `accountId`.
- `POST …/scopes/:kind/:id/delete` · `…/restore` `{ reason }` (`platform.lifecycle`, step-up). Delete: a standalone Show or an Event with its Shows becomes unreachable at once (open connections close); 400 for a Show inside an Event. Restore within 30 days.
- `POST …/scopes/:kind/:id/transfer` `{ fromAccountId, toEmail, previousOwner: master|remove, reason }` (`platform.ownership.transfer`, step-up). Saved scopes only; the new owner must be an existing account that can sign in; 409 when the owners changed meanwhile.
- `POST …/scopes/:kind/:id/revoke-all` `{ type, reason }` (`platform.access.revoke`) → `{ revoked }`; `type` is a grant kind or `device`.
- `POST /api/v1/platform/devices/:deviceId/revoke` `{ reason }` (`platform.access.revoke`).
- `GET /api/v1/platform/access?type=&status=active|expired|revoked|all&query=&offset=` → `{ rows: [{ type, id, label, role, scope: { kind, id, title }, accountEmail, createdAt, expiresAt, revokedAt, lastSeenAt, active }], total }`. Never secrets.
- `POST /api/v1/platform/accounts/:accountId/delete` `{ reason, plan: [{ kind, id, action: 'delete' } | { kind, id, action: 'transfer', toEmail }] }` (`platform.account.manage`, step-up): one decision per Show/Event the account owns alone (400 otherwise); never oneself or staff.
- `POST /api/v1/platform/accounts/:accountId/restore` `{ reason }` → `{ memberships, scopes }`.
- `GET /api/v1/platform/accounts?status=deleted`; account detail gains `account.deletedAt`, `account.purgeAt` and `scopes[].soleOwner`. The lifecycle queue gains `ownership` (saved scopes deleted by staff) and a nullable `expiresAt`.

## Implemented in V1.1 — slice 11f

- `POST /api/v1/platform/session` and `/platform/step-up`: after five wrong codes in a row → `429 rate_limited` for 15 minutes (also for a correct code).
- `PUT /api/v1/platform/settings/maintenance` and `/anonymous-creation` now need a fresh step-up (`403 step_up_required`).
- `GET /api/v1/events/:id/devices` (and Device command responses) gain `showDevices: [{ showId, showTitle, devices }]` — Show-scoped Devices of the Event's Shows, read-only; always `[]` for a Show scope.

## Implemented in V1.1 — slice 11e (System, Settings, notice)

- `GET /api/v1/notice` (public) → `{ banner: { text, endsAt } | null, anonymousCreationPaused }`.
- `POST /api/v1/shows`, `POST /api/v1/events`: `503 creation_paused` while anonymous creation is paused and the request has no valid Account session.
- `GET /api/v1/platform/system/ops` (`platform.read`) → `{ backups: { backup, restoreTest }, outbox: { queued, retrying, givenUp24h, sent24h, problems: [{ id, recipient, subject, attempts, lastError, createdAt, nextAttemptAt, givenUp }] } }`; each backup is `{ health: ok|failed|stale|unknown, lastRunAt, lastOk, lastSuccessAt, file, sizeBytes, detail }`.
- `POST /api/v1/platform/outbox/retry` `{ emailId?, reason }` (`platform.settings`) → `{ retried }`; one message that is not being retried → `409 invalid_transition`.
- `GET /api/v1/platform/settings` (`platform.read`) → `{ maintenance, anonymousCreationPaused, changed: { maintenance, anonymousCreation } }` (each `{ at, by }` or null).
- `PUT /api/v1/platform/settings/maintenance` `{ text, endsAt, reason }` (empty text clears) and `PUT /api/v1/platform/settings/anonymous-creation` `{ paused, reason }` (`platform.settings`) → the settings.
- `GET /api/v1/platform/system` warnings may also hold `public_url_missing` and `mail_not_sent`.

## Implemented in V1.1 — slice 11d (abuse signals, audit search)

Behind the platform session, `platform.read`.

- `GET /api/v1/platform/abuse` → `{ thresholds: { perClientDay, magicLinksPerEmail24h, accountCreations7d }, days: [{ day, counts }], clients: [{ day, client, counts, flags }], accounts: [{ accountId, email, blockedAt, last24h, last7d, flagged }], emails: [{ email, requests, accountId, blockedAt, flagged }] }`. `client` is the first 12 characters of a day-salted hash; `counts` keys are `anonymous_show`, `anonymous_event`, `rate_limited`, `handshake_rejected`, `magic_link`, `sign_in_failed`. Never an address.
- `GET /api/v1/platform/audit/search?source=all|platform|scope&actor=all|staff|account|system|other&query=&action=&from=&to=&offset=` → `{ rows: [{ source, id, at, actor: { family, kind, id, label, impersonatedBy }, action, target: { kind, id }, scope: { kind, id, title } | null, details }], total }`, newest first, 50 per page. `action` is a prefix; `from`/`to` epoch ms.
- `GET /api/v1/platform/audit/export?…same filters…` → `text/csv` attachment (`klockr-audit-YYYY-MM-DD.csv`), at most 10,000 rows, headers `X-Klockr-Rows` / `X-Klockr-Total`; formula-like cells are prefixed with `'`. Audited as `support.audit.export`. Rate limit 10/min.

## Demo Events (ADR-0015, step 1; only with `KLOCKR_DEMOS=true`, otherwise `404`)

- `GET /api/v1/platform/me` also returns `demos` (whether this environment offers demos).
- `GET /api/v1/platform/demos` (`platform.read`) → `{ demos: [{ id, eventId, customer, createdAt, createdBy, expiresAt, lastOpenedAt }] }`.
- `POST /api/v1/platform/demos` `{ customer }` (`platform.demo.manage`) → `201 { demo, token }`; the token is returned once.
- `POST /api/v1/demos/open` `{ token }` → `{ eventId }` and the role link cookie; the first opening plans the day around now. Dead link → `410 expired`.
- `GET /api/v1/demos/{eventId}` (demo link cookie) → `{ eventId, name, customer, expiresAt, dayStartsAt, dayEndsAt, timeZone, mainShowId, boards: [{ key, name, token }] }`; any other Event or role link → `404`.
- `POST /api/v1/demos/{eventId}/restart` (demo link cookie) → the same state, planned around now.
- Step 2: `POST /api/v1/platform/demos` also takes `email` (optional): the link is mailed; `demo` has `customerEmail`.
- `POST /api/v1/platform/demos/{demoId}/link` `{ email? }` → `{ demo, token }`; the previous link stops. `POST …/extend` → `{ demo }`; `POST …/withdraw` → `204` (all `platform.demo.manage`). Changed meanwhile → `409 revision_conflict`.
- `POST /api/v1/demos/open` 48 hours or more after the last start begins the day again.
- Step 3: `POST /api/v1/demos` (public) → `201 { eventId }` and the cookies of an opened demo, or `200` with the self-service demo this browser already has. Paused → `503 creation_paused`; five per client per 24 hours or 50 alive → `429 rate_limited`. `customer` is `null` for a self-service demo; `…/link` and `…/extend` refuse it (`400`).
- `PUT /api/v1/platform/settings/self-service-demos` `{ paused, reason }` (`platform.settings`, step-up) → the settings, with `selfServiceDemosPaused` and `changed.selfServiceDemos`. `GET /api/v1/notice` also returns `selfServiceDemos` (offered here and now).
- Step 4: `POST /api/v1/platform/demos` takes `language` (`nl` default, `en`), `POST /api/v1/demos` takes `language` (`en` default); demo and demo state return it.
- `POST /api/v1/demos/{eventId}/own-event` `{ name, startsAt, timeZone }` (demo link cookie, `event.manage`) → `201 { eventId }` and the owner cookie of the new Event. Anonymous creation paused and not signed in → `503 creation_paused`; unknown timezone → `400`.
- Event state: `shows[].agenda[]` also has `plannedEnd` and `projectedEnd` (nullable).
