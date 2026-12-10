# V1.1 security review (Platform Admin & Support Portal) — 2026-12-10

Scope: slices 11a–11e (staff login with second factor, roles, platform session and step-up, account/Show/Event/access administration, account deletion, abuse signals, audit search/export, System, Settings) and the 11f changes. Checked against `docs/V1_1_PLATFORM_ADMIN.md` §8, ADR-0014, `docs/SECURITY_MODEL.md` and the M7 review (`2026-12-09-m7-security-review.md`). Method: reading every `/api/v1/platform/*` route and its application use case, the stores' SQL, the web portal, the backup script; targeted tests; `pnpm audit`.

## Result

No critical or high finding remains open. Fixed in slice 11f:

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | Wrong second-factor codes were only limited per client (10/min on sign-in and step-up), not per staff member, and not audited. Someone holding a staff member's mailbox (Account session) could spread guesses over many addresses: a 6-digit TOTP with a ±1 step window gives ~3 in a million per guess. | Medium | Per-member lockout: after 5 wrong codes in a row, sign-in and step-up answer `rate_limited` for 15 minutes, even for a correct code; a correct code resets the count; the lock is audited (`staff.code.locked`) and stored on the staff record (survives a restart; an Owner's 2FA reset or the break-glass CLI clears it). Migration `0019_staff_code_lock`. Tested. |
| 2 | ADR-0014 lists *settings* among the actions that need step-up, but slice 11e changed the maintenance banner and "pause anonymous creation" without one. | Low | Both now need a fresh second factor (10 minutes), enforced in the application layer; the Settings page uses the step-up dialog. Retrying e-mail does not (not privilege-changing). Tested. |
| 3 | ADR-0014 §8 says step-ups that authorise an action are audited; only step-ups with a recovery code were. | Low | Every step-up is audited (`staff.step_up`, or `staff.recovery_code.used` as before). |
| 4 | Three moderate dev-only advisories (`esbuild` 0.18 in drizzle-kit's loader, `minimatch` 10 in ESLint), carried over from M7. | Low | `pnpm` overrides to patched versions (`esbuild` ^0.25, `minimatch` ^11.0.8); `drizzle-kit generate` and lint verified. `pnpm audit`: no known vulnerabilities. |

## Verified (no change needed)

- **Every platform route** authenticates the Account session and then the platform session (`staffOf`), except the sign-in steps themselves (own session only) and the public e-mail-change confirmation (single-use token, 24 h, rate limited). Capabilities are checked in the application layer (`requirePlatform`), never by role name; reasons and step-up are enforced server-side.
- **Step-up** (10 minutes) on: account block/unblock, e-mail change, deletion and restore; Show/Event soft delete and ownership transfer; staff invite/role/suspend/reset/remove; recovery-code regeneration; settings (finding 2). Not on reads, revocations, sign-out-everywhere, restores of soft-deleted Shows/Events (reversing), outbox retry and audit export (audited, rate limited).
- **Second factor:** TOTP secret sealed with AES-256-GCM under `KLOCKR_SECRET_KEY`; each time step accepted once (replay); recovery codes 10 characters from a 32-letter alphabet (~50 bits), stored as hashes, single use; impersonated sessions can never open a platform session.
- **Platform session cookie:** HttpOnly, `SameSite=Strict`, `Secure` on ACC/PRD, bound to the Account session (dies with it), idle 30 min, max 12 h; blocking, suspending or deleting ends it.
- **Impersonation:** needs `platform.impersonate`; staff, blocked and deleted accounts cannot be targets; banner, 1 h, `impersonatedBy` on every action (M6).
- **SQL:** all store queries are parameterised (Drizzle `sql` templates); the only `sql.raw` uses a constant. UUID casts in the audit union are guarded.
- **Audit export:** formula-like cells neutralised, 10,000 rows max, 10/min, the export itself audited.
- **Abuse counters:** no addresses stored (day-salted hashes, salt deleted after the day), recording never fails or delays a request; signals never block (D7).
- **Settings and notice:** the banner is plain text (control characters removed, 200 max) rendered as React text, never on Boards; `GET /api/v1/notice` exposes only the active banner and the pause flag. Pausing creation never touches existing Shows; the gate trusts only a valid Account session.
- **Outbox view:** recipients and subjects only, never bodies; given-up messages cannot be resent (their body, a sign-in secret, is erased).
- **Backup status:** the backup service writes with the credentials it already has; values pass as `psql` variables (`:'var'`), never interpolated into SQL; failure to write never fails a backup.

## Accepted / open (documented, not fixed)

- **Mailbox = first factor.** Staff sign in with a magic link; whoever controls a staff mailbox still needs the authenticator (or a recovery code). An invited member who has not enrolled yet is protected by the mailbox alone until their first visit — invite only shortly before use; Owners can remove unused invitations.
- **`GET /api/v1/notice` is not rate limited** (one small read per call, also polled by open Operator views every 5 minutes). Same exposure as other public reads behind Cloudflare.
- **Direct LAN access to the host ports** (from M7): rate limits and abuse hashes trust `CF-Connecting-IP`; restrict the host ports to the tunnel.
- **CSP `'unsafe-inline'`** (from M7) unchanged.
- **Passkeys/WebAuthn** for staff remain a later option (OPEN_QUESTIONS #14).
