# Authentication, authorization and RBAC

See `IDENTITY_AUTH_LIFECYCLE.md` and ADR-0007 for the accepted lifecycle and credential model.

## Anonymous first

Creating a useful Show does not require an account.

An anonymous Show receives:

- lifecycle/expiry metadata;
- a secret management grant retained by the initiating browser;
- separate Board share grants when Boards are shared.

The management grant provides temporary Owner/Master-level control and is never interchangeable with a display token.

## Accounts

Primary V1 authentication/claim flow uses email magic links. Social login may be added later.

Accounts support persistent ownership, prepared Shows/templates, Devices and collaboration.

Keep the concrete auth/email provider behind adapters so provider details do not infect domain logic.

## Collaboration

Support both:

- persistent account/member invitations;
- temporary scoped role links for production staff who should not need to create an account.

## Permission model

Authorization is capability-based. Roles are named bundles of permissions.

Initial role presets:

- Owner/Admin;
- Master;
- Operator;
- Viewer.

Possible capability families:

- `event.read`, `event.manage`;
- `show.read`, `show.edit`, `show.control`;
- `queue.edit`, `queue.reorder`;
- `timer.control`;
- `message.send`;
- `board.manage`;
- `device.manage`;
- `share.manage`;
- `lock.create`, `lock.release`, `lock.emergency_override`;
- `member.manage`;
- `api.manage`.

Exact names may evolve, but checks must remain permission-based.

## Scope

Grants may be scoped to account/event/show/Board/device as appropriate. Do not assume every role assignment is global.

## Board access != user role

A presenter/public Board works through a narrow Board share credential. It does not need a Viewer account and is read-only by default.

## API clients

API credentials are separate per integration and explicitly scoped. They are not human sessions and should be independently revocable.

## Platform support

Platform Admin is distinct from customer/product roles. Support can inspect read-only context and explicitly impersonate a user when authorized. Impersonation is visible and audited.

## Implemented in M6 — slice 6a

Decisions: ADR-0012.

- Own magic-link implementation (no auth library): `klm_` link token (15 min, single use, SHA-256 hash stored), `kls_` session token (30 days, hash stored, revocable). E-mail goes through a transactional outbox and the worker's SMTP adapter.
- Account = normalized e-mail address; created on the first successful sign-in.
- Role bundles are data (`ROLE_BUNDLES` in `packages/domain/src/access/grants.ts`); checks stay capability-based:
  - Viewer: read;
  - Operator: read + live operation (timer, items, Messages, locks);
  - Master: Operator + planning/editing, `lock.override`, `role_link.manage`;
  - Owner: Master + `member.manage`, `api.manage`.
  On an Event scope the bundle also carries the matching Event capabilities, and covers the Shows placed in that Event.
- Grant kind `member` (no token): `accountId` + `role` on a Show or Event scope. A user actor is authorized when any of its member grants permits.
- Claiming turns an anonymous Show/Event into an account-owned one with an Owner member grant; the anonymous owner cookie keeps working until it expires.
- Not yet (at 6a): invitations, role links, member management (slice 6b), API credentials (6c), platform support (6d).

## Implemented in M6 — slice 6b

- Temporary role links (`role_link` grants): Master / Operator / Viewer, label, 24 h default up to 7 days, revocable and regenerable; never Owner and never `role_link.manage`, `member.manage`, `api.manage` or claim capabilities. Anonymous owners may issue them (live staff need no account).
- Members and invitations on claimed Shows/Events (`member.manage` = Owner). Accepting an invitation signs the invited address in. A scope keeps at least one Owner.
- Cookie principals of a Show, in order: Account session (if it has access) → anonymous owner (Show, then its Event) → role link (Show, then its Event).
- The UI gates views and controls on the pushed `access.state` (capabilities, never role names): Master needs `queue.manage`, Boards `board.manage`, People `role_link.manage` or `member.manage`, Operator controls `timer.control`/`item.control`, Messages `message.send`.
- Request Unlock (#39): everyone holding `lock.manage` on the Show sees a live badge with the number of open unlock requests in the header, linking to Master.

## Implemented in M6 — slice 6c

- Grant kind `api_credential` (`kla_` secret, label = integration name, `apiScopes`, no expiry, revocable), actor kind `api_token`. Its capabilities are the union of its scopes' capabilities, intersected with the Owner bundle of its scope — so never more than an Owner, and never `queue.manage`, `board.*`, `device.*`, `lock.override`, `role_link.manage`, `member.manage`, `api.manage` or claim capabilities.
- Only a user actor holding `api.manage` (Owner of a claimed scope) creates, lists or revokes credentials. Credentials belong to the scope, not to the Owner who created them: they keep working when Owners change, until revoked.

## Implemented in M6 — slice 6d

- Platform Admin is a platform role outside Show/Event RBAC: configured by e-mail (`KLOCKR_PLATFORM_ADMINS`, V1; V1.1 brings a real login, OPEN_QUESTIONS #51), checked on every support request, never a capability. The support actor (`platform_admin`) holds no grants; a Platform Admin without membership cannot open a Show through the normal routes.
- Least privilege: read-only inspection; explicit, reasoned revocation of a grant; explicit, reasoned impersonation for one hour.
- Impersonation acts with the target user's own grants (no extra power) and every audit record carries `impersonatedBy`. Other Platform Admins cannot be impersonated.

## Implemented in V1.1 — slice 11a (ADR-0014)

- Platform staff = Accounts with a `platform_staff` record: role `support` | `admin` | `owner`, status `invited` | `active` | `suspended`. Roles are bundles of platform capabilities (`platform.read`, `platform.impersonate`, `platform.access.revoke`, `platform.lifecycle`, `platform.account.manage`, `platform.ownership.transfer`, `platform.settings`, `platform.staff.manage`); code checks capabilities. Platform capabilities never become Show/Event permissions.
- `KLOCKR_PLATFORM_ADMINS` is no longer the source of truth: it only lets a listed Account set itself up as Owner while no active Owner exists.
- An impersonation session is valid only while its staff member holds `platform.impersonate` (active, enrolled).

## Demo Events (ADR-0015)

- Platform capability `platform.demo.manage` (Admin, Owner) makes demos; `platform.read` lists them.
- A visitor acts with the Master bundle of the demo's role link; restarting the demo day needs `event.manage` on that Event.
