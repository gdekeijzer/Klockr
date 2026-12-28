# Identity, authentication and lifecycle

**Status: Accepted product/architecture behavior.**

## Goals

- zero-friction anonymous start;
- clear separation between control credentials and display credentials;
- secure persistent account/device/API access;
- no requirement that temporary production staff create an account;
- no destructive expiry during a live production.

## Actor and credential types

### 1. Anonymous Show owner

`New Show` creates an anonymous Show plus a secret management grant retained by the initiating browser. That grant gives temporary Owner/Master-level access to that Show.

Losing the secret may mean losing anonymous management access unless another recovery path has been established. Do not weaken the model by embedding control authority in a guessable Show ID.

### 2. Account user

Primary login and Show claiming use email magic links.

- first successful claim/login may create the account;
- no password is required for the initial V1 flow;
- social providers may be added later;
- passkey/password/MFA can be considered later without changing Show ownership semantics.

### 3. Persistent member/invite

Users can be invited to a Show/Event/account context and receive a role/permission bundle with a scope.

### 4. Temporary role link

A Master/authorized user may issue a temporary role grant for live production staff, such as Operator, without requiring an account.

Properties should support:

- role/permission bundle;
- scope (Event/Show as appropriate);
- expiry;
- revoke/regenerate;
- optional PIN later.

This is distinct from a Board link.

### 5. Board share grant

A Board link is read-only by default and only authorizes the intended Board/data projection. It cannot mutate the Show.

### 6. Device identity

A device first receives a short-lived pairing code. After successful pairing it receives a persistent revocable device credential bound to the Device identity and assignment scope.

Device ID by itself is never authentication.

### 7. API client

Each external integration receives its own token with explicit scopes such as:

- `show.read`;
- `timer.control`;
- `message.send`.

Do not create one all-powerful API key per account as the primary model.

### 8. Platform Admin/support

Platform Admin is separate from customer Account Admin and production Master.

Support can:

- inspect safe metadata/status in read-only support mode;
- explicitly impersonate a user when authorized;
- see a persistent SUPPORT/IMPERSONATION banner;
- produce an audit event for start/end of impersonation and sensitive actions.

There is no invisible God mode in the normal support workflow.

## Permissions

Authorization is permission/capability based. Roles are bundles of permissions. Do not code authorization as role-name branches.

Initial role presets:

- Owner/Admin;
- Master;
- Operator;
- Viewer.

The model must accept future presets without schema redesign.

## Anonymous Show lifecycle

Nominal retention: **7 days**.

Expiry means eligibility for cleanup, not immediate deletion.

Recommended lifecycle states:

```text
anonymous-active
  -> anonymous-expiring
  -> expired-pending-cleanup
  -> deleted/soft-deleted

or

claimed -> normal owned lifecycle
```

Rules:

- show a clear management warning before expiry;
- do not place administrative expiry warnings on normal Speaker/Public Boards;
- active connections/live use protect the Show from deletion;
- worker rechecks activity before cleanup;
- cleanup must be idempotent;
- exact grace period can be configured operationally, but must never be zero for an actively used Show.

## Session/security rules

- use secure, HTTP-only cookies for browser management/account sessions where appropriate;
- rotate/revoke grants where product flow requires it;
- rate-limit magic link, anonymous creation, pairing and token verification endpoints;
- never log raw secrets;
- store hashes of long-lived opaque tokens where practical;
- permission and scope checks are server-side on every mutation.

## Implemented in M6 — slice 6a

- Sign in at `/login` (e-mail → magic link → `/auth/verify` → Sign in button → `/account` or the `returnTo` page).
- Claim from the anonymous notice in Master, Operator and the Event Dashboard; a claimed Show/Event no longer expires.
- A Show created by a signed-in user, or inside a claimed Event, is account-owned from the start (Owner member grant for the creator / the Event's owners).
- A duplicated Show is anonymous with a fresh lifetime unless one of those owners applies.
- Note for the M7 cleanup job: never delete anonymous Shows that are placed in a claimed Event.

## Implemented in M6 — slice 6b

- People tab (`/show/<id>/people`, `/event/<id>/people`): role links (create, list with time left, regenerate, revoke) and, on claimed scopes, members (invite, change role, remove, withdraw invitations).
- `/join#token=…` stores the role link and opens the Show (Master for a Master link) or Event; the header shows `TEMPORARY <ROLE> · <time left>`.
- `/invite#token=…` → Accept invitation → signed in, opened on the Show/Event with the invited role.

## Implemented in M6 — slice 6c

- People tab, section API credentials (Owners of a saved Show/Event only): name the integration, tick scopes, create → the secret is shown once with the `Authorization: Bearer` hint; list with scopes; revoke.
- Lifecycle: no expiry, explicit revocation; deleting the Show/Event deletes its credentials (cascade).

## Implemented in M7 — slice 7a (ADR-0013)

- Worker job `anonymous-cleanup` (every minute): soft-deletes standalone anonymous Shows and anonymous Events (with their Shows) that have been expired for 7 days AND unused for 7 days; purges soft deletes after 30 days. Eligibility is re-checked atomically; idempotent.
- Activity: every Show command and Event mutation, plus open realtime connections (Operators, Event managers, Boards, Devices), recorded by the server on connect and every 5 minutes.
- A soft-deleted Show/Event answers "not found" everywhere; none of its credentials authenticate. Platform support can restore it (reason required, audited) within 30 days.
- Shows in an Event are only handled with their Event; claimed scopes never expire. No manual extension without claiming.
- Worker job `housekeeping`: deletes expired magic links and pairing sessions (after 1 day), expired/revoked sessions (7 days), delivered/given-up e-mail (30 days), finished invitations (30 days), idempotency records (7 days).

## Implemented in M6 — slice 6d

- `/platform` (linked from `/account` for Platform Admins): overview, account search with Impersonate… (reason required), Show search with Inspect (grants incl. revoked/expired, audit tail, Revoke… with reason), support audit trail.
- Starting impersonation opens `/account` as the user, with the banner; Exit support returns to `/platform`. Expiry after one hour; sign-out during impersonation only ends the impersonation.

## Implemented in V1.1 — slice 11a

- `/platform` walks: sign in (magic link) → set up two-factor sign-in (invited staff, or the bootstrap Owner) → recovery codes (shown once) → portal; later visits ask for an authenticator or recovery code. "Leave platform" ends the platform session only; signing out of the Account ends both.
- Owners add staff by e-mail on the Platform staff panel (the Account is created when needed; an e-mail points to `/platform`), change roles, suspend/reactivate, reset a lost second factor and remove staff.

## Implemented in V1.1 — slice 11b

- Blocked Account (staff action, D4): cannot sign in (no magic link is sent, a pending link is refused, invitations cannot be accepted), all its sessions end; its Shows/Events keep running. Unblocking restores sign-in.
- Sign-in address change by staff: the new address confirms at `/account/email#token=…`; only then the Account's address changes and the old address is told. A block or a newer request cancels a pending change.
- Account deletion: see slice 11c below.

## Implemented in V1.1 — slice 11c

- **Account deletion by staff (D5):** soft delete for 30 days — the account cannot sign in (no link is sent), its sessions end, its memberships are revoked. Every Show/Event it owns alone is first transferred to another account or soft-deleted with it. Restore within 30 days undoes the deletion (memberships, scopes deleted with it); transfers are final. The worker purges the account after 30 days.
- **Saved Shows/Events** can now be soft-deleted by staff (same 30-day restore window and purge as the anonymous cleanup); a Show inside an Event only together with its Event.
- **Ownership transfer** by staff moves the owner grant; the previous owner keeps Master or loses access; both are told by e-mail.

## Demo Events (ADR-0015, step 1)

- A demo link is an Event-scoped Master role link that the system makes with a demo; it lives 14 days (people's own role links keep the 7-day maximum). Opening it sets the normal role link cookie.
- Demo Shows and Events are anonymous and expire with the link; the normal grace, soft delete and purge follow. They cannot be claimed through the link.
- Only an Event with a `demos` marking whose grant is the presented link can be restarted.
- Step 2: opening the link 48 hours after the last start begins the day again; a demo can be extended (14 days from now), given a new link (the old one stops) or withdrawn (link revoked, Event soft-deleted). The cleanup leaves a demo alone until it has ended; the customer's address is erased 30 days after that.
- Step 3: a self-service demo has the same grant, for 48 hours; its secret is only in the visitor's HttpOnly cookie. It cannot be extended or get a new link.
- Step 4: an own Event begun from a demo is an ordinary anonymous Event with its own `anonymous_event_owner` grant; no credential of the demo works on it, or the other way round.
