import { z } from 'zod';
import { epochMsSchema, idSchema } from './common';

/**
 * M6 — Accounts, magic link login and claiming (ADR-0012).
 */

export const roleKeySchema = z.enum(['owner', 'master', 'operator', 'viewer']);
export type RoleKeyDto = z.infer<typeof roleKeySchema>;

/** POST /api/v1/auth/magic-link — always 202 with the same body (no account enumeration). */
export const magicLinkRequestSchema = z.object({
  email: z.string().trim().min(3).max(254),
  /** Same-origin relative path to return to after login (validated server-side). */
  returnTo: z.string().max(512).optional(),
});
export type MagicLinkRequest = z.infer<typeof magicLinkRequestSchema>;

/** POST /api/v1/auth/verify — consumes the token once and sets the session cookie. */
export const magicLinkVerifySchema = z.object({ token: z.string().min(20).max(200) });
export type MagicLinkVerify = z.infer<typeof magicLinkVerifySchema>;

export const accountSummarySchema = z.object({
  id: idSchema,
  email: z.string(),
  displayName: z.string().nullable(),
});
export type AccountSummary = z.infer<typeof accountSummarySchema>;

export const magicLinkVerifyResponseSchema = z.object({
  account: accountSummarySchema,
  returnTo: z.string().nullable(),
});
export type MagicLinkVerifyResponse = z.infer<typeof magicLinkVerifyResponseSchema>;

/** One Show or Event the Account has access to (through a member grant). */
export const accountScopeSchema = z.object({
  grantId: idSchema,
  role: roleKeySchema,
  kind: z.enum(['show', 'event']),
  id: idSchema,
  title: z.string(),
  /** For a Show placed in an Event. */
  event: z.object({ id: idSchema, name: z.string() }).nullable(),
  createdAt: epochMsSchema,
});
export type AccountScope = z.infer<typeof accountScopeSchema>;

/** GET /api/v1/me — 401 when not logged in. */
/** M6 support state of the browser (drives the persistent SUPPORT banner). */
export const supportStateSchema = z.object({
  /** The browser's own Account is a Platform Admin (shows the Support entry). */
  platformAdmin: z.boolean(),
  /** Set while impersonating: everything in this browser acts as `account`. */
  impersonation: z
    .object({ adminEmail: z.string(), startedAt: epochMsSchema, expiresAt: epochMsSchema })
    .nullable(),
});
export type SupportState = z.infer<typeof supportStateSchema>;

export const meResponseSchema = z.object({
  account: accountSummarySchema,
  scopes: z.array(accountScopeSchema),
  support: supportStateSchema,
});
export type MeResponse = z.infer<typeof meResponseSchema>;

/** POST /api/v1/{shows|events}/:id/claim */
export const claimResponseSchema = z.object({
  /** False when this Account had already claimed it (idempotent). */
  claimed: z.boolean(),
  /** Shows claimed together with an Event. */
  showIds: z.array(idSchema),
});
export type ClaimResponse = z.infer<typeof claimResponseSchema>;
