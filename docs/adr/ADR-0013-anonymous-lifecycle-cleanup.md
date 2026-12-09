# ADR-0013 — Anonymous lifecycle cleanup: grace, soft delete, purge (M7)

**Status:** Accepted (M7, decided 2026-12-09)

## Context

Anonymous Shows have a nominal 7-day lifetime (`expires_at`); anonymous Events follow the same lifetime from their creation. `docs/IDENTITY_AUTH_LIFECYCLE.md` requires that expiry means eligibility, not deletion; that active use protects a scope; that cleanup is idempotent and runs in the worker (ADR-0010); and that it never deletes an anonymous Show placed in a claimed Event. OPEN_QUESTIONS #10 (grace) and #11 (manual extension) were open.

## Decision

1. **Grace after expiry (#10): 7 days.** A scope is eligible once it has been expired for 7 days AND has had no activity for 7 days: at least 14 days after creation.
2. **Activity** = management (every Show command, every Event mutation) and open realtime connections (Operators, Event managers, Board shares, Devices). The worker cannot see the server's sockets, so the realtime server records activity for every connected scope on connect and every 5 minutes (sparse writes, never per second). A Device seen within the grace period also protects its scope.
3. **Units.** Standalone anonymous Shows are handled individually. A Show placed in an Event is only ever handled with its Event: an anonymous Event is eligible only when the Event and every Show in it are anonymous, expired and inactive; it is deleted together with its Shows. Claimed scopes never expire.
4. **Soft delete, then purge.** Cleanup sets `deleted_at`. A soft-deleted Show/Event is unreachable: loaders return "not found" and none of its credentials (owner cookies, role links, Board shares, Device credentials) authenticate. Platform support can restore it within **30 days** (reason required, audited; a restored Show gets a fresh 7-day lifetime). After 30 days it is purged (hard delete, cascading).
5. **Compare-and-set.** Eligibility is re-checked in the deleting statement (Event: after locking the Event and its Shows), so activity committed meanwhile wins. Running cleanup twice is harmless.
6. **No manual extension without claiming (#11).** Claiming is the way to keep a Show/Event.
7. **Audit.** Every soft delete and purge is a platform audit record by the system actor `system:worker`; restores by the Platform Admin.

## Consequences

- An open Speaker Board or paired Device keeps an anonymous Show alive indefinitely; this is intended (live use is never interrupted).
- A connection opened in the same instant as a soft delete may stay open until it reconnects; cleanup only touches scopes without activity for 7 days, so this is theoretical.
- Short-lived records get operational retention defaults (housekeeping job): expired magic links and pairing sessions 1 day, expired/revoked sessions 7 days, delivered/given-up e-mail 30 days, finished invitations 30 days, idempotency records 7 days. Audit trails are kept (retention still open, OPEN_QUESTIONS #28).
