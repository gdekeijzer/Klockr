# ADR-0014 — Platform staff login, roles and second factor (V1.1)

**Status:** Accepted (V1.1, decided 2026-12-09; OPEN_QUESTIONS #51–#54)

## Context

V1 (ADR-0012 §10) designates Platform Admins by e-mail in `KLOCKR_PLATFORM_ADMINS`. Every listed account has every support power, there is no second factor, staff cannot be added or removed without a redeploy, and a stolen account session of a listed e-mail is a full platform session. ADR-0012 already decided that V1.1 replaces this with a real Platform Admin login and management. V1.1/V1.2 is the release that goes to PRD, so the portal will work on production data. The full portal design is in `docs/V1_1_PLATFORM_ADMIN.md`.

## Decision

1. **Staff are Accounts.** Platform staff sign in like every user (magic link). Staff status is a separate record (`platform_staff`: role, status, added by, timestamps), never a Show/Event role or capability.
2. **Roles are capability bundles.** `Support`, `Admin`, `Owner` bundle platform capabilities (`platform.read`, `platform.impersonate`, `platform.access.revoke`, `platform.lifecycle`, `platform.account.manage`, `platform.ownership.transfer`, `platform.settings`, `platform.staff.manage`). Code checks capabilities, never role names.
3. **Mandatory second factor.** TOTP with one-time recovery codes for every staff member. TOTP secrets are encrypted at rest with a per-environment server secret `KLOCKR_SECRET_KEY`; recovery codes are stored hashed. Passkeys are a later alternative (OPEN_QUESTIONS #14).
4. **Platform session.** Entering `/platform` creates a platform session after the TOTP check: its own HttpOnly SameSite=Strict cookie, bound to the account session in the same browser, idle timeout 30 minutes, absolute 12 hours. All `/api/v1/platform/*` endpoints require it.
5. **Step-up.** Destructive or privilege-changing actions (account delete/block, ownership transfer, staff changes, settings) require a TOTP confirmation when the last one is older than 10 minutes. Enforced server-side.
6. **Bootstrap / break-glass.** `KLOCKR_PLATFORM_ADMINS` becomes a bootstrap list only: while no active Owner exists, a listed account may enrol itself as Owner (with TOTP). Once an Owner exists the variable has no effect; the System panel warns while it is still set.
7. **Staff management.** Owners invite staff by e-mail (existing invitation/outbox machinery), change roles, suspend and remove. At least one active Owner must remain; nobody changes their own role. Suspending or removing ends that member's platform sessions and impersonations immediately. Staff cannot impersonate other staff.
8. **Audit.** Staff sign-in, TOTP enrolment/reset, step-ups that authorise an action, and every staff change are platform audit records.

## Consequences

- One new secret per environment (`KLOCKR_SECRET_KEY`) in ACC/PRD `.env`, documented in the deployment runbooks; losing it means staff re-enrol TOTP (no customer impact).
- Existing impersonation (ADR-0012, 6d) stays as is, now gated by `platform.impersonate` and the platform session.
- Additive migrations (`platform_staff`, `platform_sessions`); the V1 env-based check is removed after migration to the staff table.
- Recovery when all Owners lose their second factor: an operator with server access re-enables bootstrap (documented runbook), which is audited.

## Implementation (slice 11a, 2026-12-10)

Domain `account/platform-staff.ts`; application `platform/staff-service.ts`; migration `0014_platform_staff`; server adapters `infra/totp.ts` (RFC 6238) and `infra/secret-box.ts` (AES-256-GCM); routes in `http/platform-routes.ts`; break-glass `src/platform-cli.ts`; web `/platform` gate, step-up dialog and Platform staff panel. QR codes for setup and passkeys are not part of 11a.

## Alternatives considered

- **Keep the env list, add TOTP only:** no staff management without redeploy; rejected by ADR-0012.
- **Separate staff identity (own user table/IdP):** stronger isolation, but duplicates sign-in and e-mail flows for a small team; not needed in V1.1.
- **Single all-powerful admin role:** simpler, but support colleagues would get delete/transfer/staff powers they do not need (least privilege).
