import { z } from 'zod';
import { accountSummarySchema, roleKeySchema } from './account';
import { epochMsSchema, idSchema } from './common';

/**
 * M6 — collaboration (ADR-0012): members, invitations, temporary role links and the effective
 * access of the current principal (for UI gating; the server re-checks every command).
 */

export const scopeRefSchema = z.object({ kind: z.enum(['show', 'event']), id: idSchema });
export type ScopeRef = z.infer<typeof scopeRefSchema>;

/** Effective access of the current principal on one Show or Event. */
export const accessSnapshotSchema = z.object({
  via: z.enum(['account', 'anonymous', 'role_link', 'api']),
  role: roleKeySchema.nullable(),
  /** Role link label ("temporary access"). */
  label: z.string().nullable(),
  /** When this access ends on its own; null when it does not. */
  expiresAt: epochMsSchema.nullable(),
  permissions: z.array(z.string()),
});
export type AccessSnapshot = z.infer<typeof accessSnapshotSchema>;

// --- Members and invitations (claimed scopes, `member.manage`) ---------------------------------

export const memberSchema = z.object({
  grantId: idSchema,
  accountId: idSchema,
  email: z.string(),
  role: roleKeySchema,
  createdAt: epochMsSchema,
  /** The member is the Account making the request. */
  isYou: z.boolean(),
});
export type MemberDto = z.infer<typeof memberSchema>;

export const invitationSchema = z.object({
  id: idSchema,
  email: z.string(),
  role: roleKeySchema,
  createdAt: epochMsSchema,
  expiresAt: epochMsSchema,
});
export type InvitationDto = z.infer<typeof invitationSchema>;

/** GET /api/v1/{shows|events}/:id/members */
export const membersResponseSchema = z.object({
  members: z.array(memberSchema),
  /** Pending invitations only. */
  invitations: z.array(invitationSchema),
});
export type MembersResponse = z.infer<typeof membersResponseSchema>;

/** POST /api/v1/{shows|events}/:id/invitations */
export const inviteMemberRequestSchema = z.object({
  email: z.string().trim().min(3).max(254),
  role: roleKeySchema,
});
export type InviteMemberRequest = z.infer<typeof inviteMemberRequestSchema>;

/** POST /api/v1/{shows|events}/:id/members/:grantId/role */
export const changeMemberRoleRequestSchema = z.object({ role: roleKeySchema });
export type ChangeMemberRoleRequest = z.infer<typeof changeMemberRoleRequestSchema>;

/** POST /api/v1/invitations/accept — signs in as the invited address and joins the scope. */
export const acceptInvitationRequestSchema = z.object({ token: z.string().min(20).max(200) });
export const acceptInvitationResponseSchema = z.object({
  account: accountSummarySchema,
  scope: scopeRefSchema,
  /** False when the Account already was a member (the invitation only signed it in). */
  joined: z.boolean(),
});
export type AcceptInvitationResponse = z.infer<typeof acceptInvitationResponseSchema>;

// --- Temporary role links (`role_link.manage`) ---------------------------------------------------

export const roleLinkRoleSchema = z.enum(['master', 'operator', 'viewer']);

export const roleLinkSchema = z.object({
  id: idSchema,
  role: roleKeySchema,
  label: z.string().nullable(),
  createdAt: epochMsSchema,
  expiresAt: epochMsSchema,
  revokedAt: epochMsSchema.nullable(),
});
export type RoleLinkDto = z.infer<typeof roleLinkSchema>;

/** GET /api/v1/{shows|events}/:id/role-links */
export const roleLinksResponseSchema = z.object({ roleLinks: z.array(roleLinkSchema) });
export type RoleLinksResponse = z.infer<typeof roleLinksResponseSchema>;

/** POST /api/v1/{shows|events}/:id/role-links — default 24 h, at most 7 days. */
export const createRoleLinkRequestSchema = z.object({
  role: roleLinkRoleSchema,
  label: z.string().max(80).optional(),
  ttlMs: z.number().int().positive().optional(),
});
export type CreateRoleLinkRequest = z.infer<typeof createRoleLinkRequestSchema>;

/** The secret is returned once (on create / regenerate); only its hash is stored. */
export const createRoleLinkResponseSchema = z.object({
  roleLink: roleLinkSchema,
  roleLinkToken: z.string(),
});
export type CreateRoleLinkResponse = z.infer<typeof createRoleLinkResponseSchema>;

/** POST /api/v1/role-links/redeem — sets the scoped role link cookie. */
export const redeemRoleLinkRequestSchema = z.object({ token: z.string().min(20).max(200) });
export const redeemRoleLinkResponseSchema = z.object({
  scope: scopeRefSchema,
  role: roleKeySchema,
  label: z.string().nullable(),
  expiresAt: epochMsSchema,
});
export type RedeemRoleLinkResponse = z.infer<typeof redeemRoleLinkResponseSchema>;

// --- API credentials (`api.manage`, ADR-0012) -------------------------------------------------

export const apiScopeSchema = z.enum([
  'show.read',
  'timer.control',
  'item.control',
  'message.send',
]);
export type ApiScopeDto = z.infer<typeof apiScopeSchema>;

export const apiCredentialSchema = z.object({
  id: idSchema,
  label: z.string(),
  scopes: z.array(apiScopeSchema),
  createdAt: epochMsSchema,
  revokedAt: epochMsSchema.nullable(),
});
export type ApiCredentialDto = z.infer<typeof apiCredentialSchema>;

/** GET /api/v1/{shows|events}/:id/api-credentials */
export const apiCredentialsResponseSchema = z.object({
  apiCredentials: z.array(apiCredentialSchema),
});
export type ApiCredentialsResponse = z.infer<typeof apiCredentialsResponseSchema>;

/** POST /api/v1/{shows|events}/:id/api-credentials — Owner with an account only. */
export const createApiCredentialRequestSchema = z.object({
  label: z.string().trim().min(1).max(80),
  scopes: z.array(apiScopeSchema).min(1).max(4),
});
export type CreateApiCredentialRequest = z.infer<typeof createApiCredentialRequestSchema>;

/** The secret (`kla_…`) is returned once; only its hash is stored. */
export const createApiCredentialResponseSchema = z.object({
  apiCredential: apiCredentialSchema,
  apiToken: z.string(),
});
export type CreateApiCredentialResponse = z.infer<typeof createApiCredentialResponseSchema>;
