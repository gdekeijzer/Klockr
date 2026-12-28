import { z } from 'zod';
import { accountSummarySchema, roleKeySchema } from './account';
import { apiScopeSchema } from './collaboration';
import { epochMsSchema, idSchema } from './common';
import { auditEventSchema } from './queue';

/**
 * M6 platform support (docs/ADMIN_PORTAL.md, ADR-0012 §10): read-only inspection for Platform
 * Admins, revocation of compromised access and explicit, audited impersonation. Metadata only:
 * never secrets or token hashes.
 */

/** GET /api/v1/platform/overview */
export const platformOverviewSchema = z.object({
  accounts: z.number().int(),
  shows: z.object({ anonymous: z.number().int(), account: z.number().int() }),
  events: z.object({ anonymous: z.number().int(), account: z.number().int() }),
  devices: z.number().int(),
  activeGrants: z.record(z.string(), z.number().int()),
});
export type PlatformOverviewDto = z.infer<typeof platformOverviewSchema>;

export const supportAccountSchema = z.object({
  id: idSchema,
  email: z.string(),
  createdAt: epochMsSchema,
  lastLoginAt: epochMsSchema.nullable(),
  scopes: z.number().int(),
  /** V1.1: the Account is platform staff (cannot be impersonated). */
  platformAdmin: z.boolean(),
  /** V1.1 slice 11b: blocked by platform staff (null = not blocked). */
  blockedAt: epochMsSchema.nullable(),
  /** V1.1 slice 11c: deleted by platform staff (restorable for 30 days, then purged). */
  deletedAt: epochMsSchema.nullable(),
});
export type SupportAccountDto = z.infer<typeof supportAccountSchema>;

/** V1.1 slice 11b: account list filters. */
export const accountStatusFilterSchema = z.enum(['all', 'blocked', 'staff', 'deleted']);
export type AccountStatusFilter = z.infer<typeof accountStatusFilterSchema>;

/** GET /api/v1/platform/accounts?query=&status=&offset= (e-mail contains, or an exact id) */
export const supportAccountsQuerySchema = z.object({
  query: z.string().trim().max(254).default(''),
  status: accountStatusFilterSchema.default('all'),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export const supportAccountsResponseSchema = z.object({
  accounts: z.array(supportAccountSchema),
  /** V1.1: number of matching Accounts (paging: 50 per page). */
  total: z.number().int(),
});
export type SupportAccountsResponse = z.infer<typeof supportAccountsResponseSchema>;

export const supportShowSchema = z.object({
  id: idSchema,
  title: z.string(),
  ownership: z.string(),
  eventId: idSchema.nullable(),
  createdAt: epochMsSchema,
  lastActiveAt: epochMsSchema,
  expiresAt: epochMsSchema.nullable(),
  /** M7: soft-deleted by the anonymous cleanup (restorable until purged). */
  deletedAt: epochMsSchema.nullable(),
});
export type SupportShowDto = z.infer<typeof supportShowSchema>;

/** GET /api/v1/platform/shows?query= */
export const supportShowsResponseSchema = z.object({ shows: z.array(supportShowSchema) });
export type SupportShowsResponse = z.infer<typeof supportShowsResponseSchema>;

export const supportGrantSchema = z.object({
  id: idSchema,
  kind: z.string(),
  scope: z.enum(['show', 'event']),
  label: z.string().nullable(),
  role: z.string().nullable(),
  apiScopes: z.array(apiScopeSchema).nullable(),
  /** V1.1 slice 11c: the member's Account (links to the account page). */
  accountId: idSchema.nullable(),
  accountEmail: z.string().nullable(),
  createdAt: epochMsSchema,
  expiresAt: epochMsSchema.nullable(),
  revokedAt: epochMsSchema.nullable(),
  active: z.boolean(),
});
export type SupportGrantDto = z.infer<typeof supportGrantSchema>;

/** GET /api/v1/platform/shows/:showId — viewing is recorded in the platform audit trail. */
export const supportShowDetailSchema = z.object({
  show: supportShowSchema,
  grants: z.array(supportGrantSchema),
  audit: z.array(auditEventSchema),
});
export type SupportShowDetail = z.infer<typeof supportShowDetailSchema>;

/** POST /api/v1/platform/grants/:grantId/revoke */
export const supportRevokeGrantRequestSchema = z.object({
  reason: z.string().trim().min(5).max(200),
});

/** POST /api/v1/platform/impersonation — explicit start, reason required, 1 hour. */
export const startImpersonationRequestSchema = z.object({
  accountId: idSchema,
  reason: z.string().trim().min(5).max(200),
});
export const startImpersonationResponseSchema = z.object({
  account: accountSummarySchema,
  expiresAt: epochMsSchema,
});
export type StartImpersonationResponse = z.infer<typeof startImpersonationResponseSchema>;

export const platformAuditEventSchema = z.object({
  id: idSchema,
  at: epochMsSchema,
  adminEmail: z.string(),
  action: z.string(),
  target: z.object({ kind: z.string(), id: z.string() }),
  details: z.record(z.string(), z.unknown()),
});
/** GET /api/v1/platform/audit */
export const platformAuditResponseSchema = z.object({
  events: z.array(platformAuditEventSchema),
});
export type PlatformAuditResponse = z.infer<typeof platformAuditResponseSchema>;

// --- V1.1 slice 11b: account detail and account actions ---------------------------------------

/** GET /api/v1/platform/accounts/:accountId (the view itself is audited) */
export const supportAccountDetailSchema = z.object({
  account: z.object({
    id: idSchema,
    email: z.string(),
    displayName: z.string().nullable(),
    createdAt: epochMsSchema,
    lastLoginAt: epochMsSchema.nullable(),
    blockedAt: epochMsSchema.nullable(),
    blockedReason: z.string().nullable(),
    /** V1.1 slice 11c: deleted (restorable until `purgeAt`). */
    deletedAt: epochMsSchema.nullable(),
    purgeAt: epochMsSchema.nullable(),
  }),
  staff: z.object({ role: z.string(), status: z.string() }).nullable(),
  /** Shows / Events the Account is a member of (owner or another role). */
  scopes: z.array(
    z.object({
      kind: z.enum(['show', 'event']),
      id: idSchema,
      title: z.string(),
      role: roleKeySchema,
      eventName: z.string().nullable(),
      /** V1.1 slice 11c: the Account is the only owner (deletion needs a decision for it). */
      soleOwner: z.boolean(),
    }),
  ),
  /** Active Account sessions (browsers); impersonations name the staff member. */
  sessions: z.array(
    z.object({
      id: idSchema,
      createdAt: epochMsSchema,
      expiresAt: epochMsSchema,
      impersonatedByEmail: z.string().nullable(),
    }),
  ),
  /** API credentials of the Shows / Events the Account owns (never the secret). */
  apiCredentials: z.array(
    z.object({
      id: idSchema,
      label: z.string().nullable(),
      scopeTitle: z.string(),
      apiScopes: z.array(apiScopeSchema),
      createdAt: epochMsSchema,
      active: z.boolean(),
    }),
  ),
  pendingEmailChange: z.object({ newEmail: z.string(), expiresAt: epochMsSchema }).nullable(),
  /** Platform audit records about this Account, newest first. */
  audit: z.array(platformAuditEventSchema),
});
export type SupportAccountDetail = z.infer<typeof supportAccountDetailSchema>;

/** POST …/accounts/:accountId/sign-out-everywhere | block | unblock */
export const staffReasonRequestSchema = z.object({ reason: z.string().trim().min(5).max(200) });
export const signOutEverywhereResponseSchema = z.object({ sessions: z.number().int() });

/** POST …/accounts/:accountId/email — the new address confirms with a link (24 h). */
export const changeEmailRequestSchema = z.object({
  email: z.string().trim().min(3).max(254),
  reason: z.string().trim().min(5).max(200),
});

/** POST /api/v1/account/email-change/confirm (public: the token is the credential) */
export const confirmEmailChangeRequestSchema = z.object({ token: z.string().min(10).max(200) });
export const confirmEmailChangeResponseSchema = z.object({ email: z.string() });
export type ConfirmEmailChangeResponse = z.infer<typeof confirmEmailChangeResponseSchema>;

/** M7: lifecycle state of an anonymous scope (domain `lifecycleState`). */
export const lifecycleStateSchema = z.enum([
  'owned',
  'anonymous_active',
  'anonymous_expiring',
  'expired_grace',
  'pending_cleanup',
  'deleted',
]);

export const lifecycleScopeSchema = z.object({
  kind: z.enum(['show', 'event']),
  id: idSchema,
  title: z.string(),
  /** V1.1 slice 11c: saved scopes appear here only when deleted by staff. */
  ownership: z.enum(['anonymous', 'account']),
  createdAt: epochMsSchema,
  lastActiveAt: epochMsSchema,
  /** Null for a saved scope (it never expires). */
  expiresAt: epochMsSchema.nullable(),
  deletedAt: epochMsSchema.nullable(),
  shows: z.number().int(),
  state: lifecycleStateSchema,
  purgeAt: epochMsSchema.nullable(),
});
export type LifecycleScopeDto = z.infer<typeof lifecycleScopeSchema>;

/** GET /api/v1/platform/lifecycle — the anonymous cleanup queue. */
export const lifecycleQueueResponseSchema = z.object({
  now: epochMsSchema,
  scopes: z.array(lifecycleScopeSchema),
});
export type LifecycleQueueResponse = z.infer<typeof lifecycleQueueResponseSchema>;

/** POST /api/v1/platform/lifecycle/:kind/:id/restore — undo a cleanup soft delete. */
export const restoreScopeRequestSchema = z.object({
  reason: z.string().trim().min(5).max(200),
});

/**
 * M7 observability: GET /api/v1/platform/system (Platform Admins). In-process counters of the
 * single realtime server since its start (ADR-0009) plus the worker heartbeat. No secrets and no
 * per-user data.
 */
export const systemHealthSchema = z.object({
  now: epochMsSchema,
  server: z.object({
    version: z.string(),
    startedAt: epochMsSchema,
    database: z.enum(['ok', 'fail', 'skipped']),
  }),
  realtime: z.object({
    /** Open connections per role (operator, board, event, device). */
    connections: z.record(z.string(), z.number().int()),
    connectsTotal: z.number().int(),
    disconnectsTotal: z.number().int(),
    /** Rejected handshakes per reason (unauthorized, rate_limited, invalid_auth). */
    rejected: z.record(z.string(), z.number().int()),
  }),
  commands: z.object({
    total: z.number().int(),
    /** Responses per HTTP status (409 = revision conflict or lock, 403 = permission). */
    byStatus: z.record(z.string(), z.number().int()),
    /** Latency over the most recent commands. */
    p50Ms: z.number().nullable(),
    p95Ms: z.number().nullable(),
  }),
  /**
   * V1.1 configuration warnings: `bootstrap_list_set` (KLOCKR_PLATFORM_ADMINS still set while an
   * Owner exists), `secret_key_missing` (no KLOCKR_SECRET_KEY: staff cannot enrol).
   */
  warnings: z.array(
    z.enum([
      'bootstrap_list_set',
      'secret_key_missing',
      /** V1.1 slice 11e: no KLOCKR_PUBLIC_URL, so e-mails cannot carry links. */
      'public_url_missing',
      /** V1.1 slice 11e: served over HTTPS but the worker does not send mail over SMTP. */
      'mail_not_sent',
    ]),
  ),
  worker: z
    .object({
      version: z.string(),
      startedAt: epochMsSchema,
      beatAt: epochMsSchema,
      /** `ok` when the last job cycle is recent; `stale` when the worker seems stopped. */
      status: z.enum(['ok', 'stale']),
      lastCycle: z.array(z.object({ name: z.string(), ok: z.boolean(), durationMs: z.number() })),
    })
    .nullable(),
});
export type SystemHealthDto = z.infer<typeof systemHealthSchema>;

// --- V1.1 platform staff (ADR-0014) -------------------------------------------------------------

export const staffRoleSchema = z.enum(['support', 'admin', 'owner']);
export const staffStatusSchema = z.enum(['invited', 'active', 'suspended']);
export const platformCapabilitySchema = z.enum([
  'platform.read',
  'platform.impersonate',
  'platform.access.revoke',
  'platform.lifecycle',
  'platform.account.manage',
  'platform.ownership.transfer',
  'platform.settings',
  'platform.demo.manage',
  'platform.staff.manage',
]);
export type PlatformCapabilityDto = z.infer<typeof platformCapabilitySchema>;

/**
 * GET /api/v1/platform/me — where the browser's own Account stands with the platform portal.
 * `next`: `sign_in` (no Account session), `none` (not staff), `enrol` (set up the second factor),
 * `verify` (enter a code to open a platform session), `ready` (platform session open).
 */
export const platformMeResponseSchema = z.object({
  next: z.enum(['sign_in', 'none', 'enrol', 'verify', 'ready']),
  account: accountSummarySchema.nullable(),
  staff: z
    .object({
      role: staffRoleSchema,
      status: staffStatusSchema,
      totpEnrolled: z.boolean(),
      capabilities: z.array(platformCapabilitySchema),
      recoveryCodesLeft: z.number().int(),
    })
    .nullable(),
  /** Enrolling would make this Account the first Owner (bootstrap list). */
  bootstrap: z.boolean(),
  session: z.object({ expiresAt: epochMsSchema, stepUpFresh: z.boolean() }).nullable(),
  /** False when the environment lacks KLOCKR_SECRET_KEY (enrolment impossible). */
  configured: z.boolean(),
  /** ADR-0015: whether this environment offers demo Events (KLOCKR_DEMOS). */
  demos: z.boolean(),
});
export type PlatformMeResponse = z.infer<typeof platformMeResponseSchema>;

/** POST /api/v1/platform/enrol/start — a new authenticator secret (shown once). */
export const startEnrolmentResponseSchema = z.object({
  secret: z.string(),
  otpauthUri: z.string(),
});
export type StartEnrolmentResponse = z.infer<typeof startEnrolmentResponseSchema>;

/** A 6-digit authenticator code or (sign-in/step-up only) a recovery code. */
export const platformCodeRequestSchema = z.object({ code: z.string().trim().min(6).max(20) });

/** POST /api/v1/platform/enrol/confirm — opens the first platform session. */
export const confirmEnrolmentResponseSchema = z.object({
  recoveryCodes: z.array(z.string()),
});
export type ConfirmEnrolmentResponse = z.infer<typeof confirmEnrolmentResponseSchema>;

/** POST /api/v1/platform/recovery-codes — replaces all recovery codes (shown once). */
export const recoveryCodesResponseSchema = confirmEnrolmentResponseSchema;

export const staffMemberSchema = z.object({
  accountId: idSchema,
  email: z.string(),
  role: staffRoleSchema,
  status: staffStatusSchema,
  totpEnrolled: z.boolean(),
  addedByEmail: z.string().nullable(),
  createdAt: epochMsSchema,
  lastSignInAt: epochMsSchema.nullable(),
});
export type StaffMemberDto = z.infer<typeof staffMemberSchema>;

/** GET /api/v1/platform/staff (platform.staff.manage) */
export const staffListResponseSchema = z.object({ staff: z.array(staffMemberSchema) });
export type StaffListResponse = z.infer<typeof staffListResponseSchema>;

/** POST /api/v1/platform/staff — add a staff member by e-mail (they enrol on first visit). */
export const inviteStaffRequestSchema = z.object({
  email: z.string().trim().min(3).max(254),
  role: staffRoleSchema,
});

/** POST /api/v1/platform/staff/:accountId/role */
export const changeStaffRoleRequestSchema = z.object({ role: staffRoleSchema });

// --- V1.1 slice 11c: Shows/Events, ownership, account deletion, access --------------------------

export const scopeKindSchema = z.enum(['show', 'event']);
export type ScopeKindDto = z.infer<typeof scopeKindSchema>;

/** GET /api/v1/platform/scopes?query=&kind=&state=&offset= (title/name, id or owner e-mail) */
export const platformScopesQuerySchema = z.object({
  query: z.string().trim().max(254).default(''),
  kind: z.enum(['all', 'show', 'event']).default('all'),
  state: z.enum(['all', 'claimed', 'anonymous', 'deleted']).default('all'),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type PlatformScopesQuery = z.infer<typeof platformScopesQuerySchema>;

export const platformScopeSchema = z.object({
  kind: scopeKindSchema,
  id: idSchema,
  title: z.string(),
  ownership: z.enum(['anonymous', 'account']),
  /** A Show placed in an Event. */
  eventId: idSchema.nullable(),
  eventName: z.string().nullable(),
  /** E-mail addresses of the active owners. */
  owners: z.array(z.string()),
  createdAt: epochMsSchema,
  lastActiveAt: epochMsSchema,
  expiresAt: epochMsSchema.nullable(),
  deletedAt: epochMsSchema.nullable(),
});
export type PlatformScopeDto = z.infer<typeof platformScopeSchema>;

export const platformScopesResponseSchema = z.object({
  scopes: z.array(platformScopeSchema),
  total: z.number().int(),
});
export type PlatformScopesResponse = z.infer<typeof platformScopesResponseSchema>;

export const platformDeviceSchema = z.object({
  id: idSchema,
  name: z.string(),
  boardName: z.string().nullable(),
  createdAt: epochMsSchema,
  lastSeenAt: epochMsSchema.nullable(),
  revokedAt: epochMsSchema.nullable(),
  online: z.boolean(),
});
export type PlatformDeviceDto = z.infer<typeof platformDeviceSchema>;

/** GET /api/v1/platform/scopes/:kind/:id — viewing is recorded in the platform audit trail. */
export const platformScopeDetailSchema = z.object({
  scope: platformScopeSchema,
  /** Live impact (§8): what a staff action would touch. */
  counts: z.object({
    queues: z.number().int(),
    items: z.number().int(),
    boards: z.number().int(),
    rooms: z.number().int(),
    runningTimers: z.number().int(),
  }),
  /** Shows of an Event (empty for a Show). */
  shows: z.array(z.object({ id: idSchema, title: z.string(), roomName: z.string().nullable() })),
  devices: z.array(platformDeviceSchema),
  grants: z.array(supportGrantSchema),
  audit: z.array(auditEventSchema),
  purgeAt: epochMsSchema.nullable(),
});
export type PlatformScopeDetail = z.infer<typeof platformScopeDetailSchema>;

/** POST /api/v1/platform/scopes/:kind/:id/transfer (Admin+, step-up). */
export const transferOwnershipRequestSchema = z.object({
  /** The current owner who hands the scope over. */
  fromAccountId: idSchema,
  toEmail: z.string().trim().min(3).max(254),
  /** The previous owner stays as Master, or loses access. */
  previousOwner: z.enum(['master', 'remove']),
  reason: z.string().trim().min(5).max(200),
});

/** Credential families of the access view (ADR-0007). */
export const accessTypeSchema = z.enum([
  'anonymous_owner',
  'anonymous_event_owner',
  'member',
  'role_link',
  'board_share',
  'api_credential',
  'device',
]);
export type AccessTypeDto = z.infer<typeof accessTypeSchema>;

/** POST /api/v1/platform/scopes/:kind/:id/revoke-all — every active credential of one type. */
export const revokeAllRequestSchema = z.object({
  type: accessTypeSchema,
  reason: z.string().trim().min(5).max(200),
});
export const revokeAllResponseSchema = z.object({ revoked: z.number().int() });

/** GET /api/v1/platform/access?type=&status=&query=&offset= (scope id/title or account e-mail) */
export const platformAccessQuerySchema = z.object({
  type: z.union([accessTypeSchema, z.literal('all')]).default('all'),
  status: z.enum(['all', 'active', 'revoked', 'expired']).default('active'),
  query: z.string().trim().max(254).default(''),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type PlatformAccessQuery = z.infer<typeof platformAccessQuerySchema>;

export const platformAccessRowSchema = z.object({
  type: accessTypeSchema,
  id: idSchema,
  /** Label of a share/API credential, Device name, role of a member/role link. */
  label: z.string().nullable(),
  role: z.string().nullable(),
  scope: z.object({ kind: scopeKindSchema, id: idSchema, title: z.string() }),
  accountEmail: z.string().nullable(),
  createdAt: epochMsSchema,
  expiresAt: epochMsSchema.nullable(),
  revokedAt: epochMsSchema.nullable(),
  /** Devices only. */
  lastSeenAt: epochMsSchema.nullable(),
  active: z.boolean(),
});
export type PlatformAccessRowDto = z.infer<typeof platformAccessRowSchema>;

export const platformAccessResponseSchema = z.object({
  rows: z.array(platformAccessRowSchema),
  total: z.number().int(),
});
export type PlatformAccessResponse = z.infer<typeof platformAccessResponseSchema>;

/** POST /api/v1/platform/accounts/:accountId/delete (Admin+, step-up). */
export const accountDeletionPlanItemSchema = z.discriminatedUnion('action', [
  z.object({
    kind: scopeKindSchema,
    id: idSchema,
    action: z.literal('transfer'),
    toEmail: z.string().trim().min(3).max(254),
  }),
  z.object({ kind: scopeKindSchema, id: idSchema, action: z.literal('delete') }),
]);
export type AccountDeletionPlanItem = z.infer<typeof accountDeletionPlanItemSchema>;
export const deleteAccountRequestSchema = z.object({
  reason: z.string().trim().min(5).max(200),
  /** One decision per Show/Event the Account owns alone. */
  plan: z.array(accountDeletionPlanItemSchema).max(500),
});

// --- V1.1 slice 11d: abuse signals and audit search -------------------------------------------

/** Mirrors `ABUSE_KINDS` in @klockr/domain. */
export const abuseKindSchema = z.enum([
  'anonymous_show',
  'anonymous_event',
  'self_service_demo',
  'rate_limited',
  'handshake_rejected',
  'magic_link',
  'sign_in_failed',
]);
export type AbuseKindDto = z.infer<typeof abuseKindSchema>;
const abuseCountsSchema = z.partialRecord(abuseKindSchema, z.number().int());

/** One client on one UTC day; `client` is a short form of the day-salted hash (no address). */
export const abuseClientDaySchema = z.object({
  day: z.string(),
  client: z.string(),
  counts: abuseCountsSchema,
  flags: z.array(abuseKindSchema),
});
export const abuseAccountSchema = z.object({
  accountId: idSchema,
  email: z.string(),
  blockedAt: epochMsSchema.nullable(),
  /** Shows/Events the Account created or claimed in the period. */
  last24h: z.number().int(),
  last7d: z.number().int(),
  flagged: z.boolean(),
});
export const abuseEmailSchema = z.object({
  email: z.string(),
  /** Sign-in links requested in the last 24 hours. */
  requests: z.number().int(),
  accountId: idSchema.nullable(),
  blockedAt: epochMsSchema.nullable(),
  flagged: z.boolean(),
});
/** GET /api/v1/platform/abuse */
export const platformAbuseResponseSchema = z.object({
  thresholds: z.object({
    perClientDay: abuseCountsSchema,
    magicLinksPerEmail24h: z.number().int(),
    accountCreations7d: z.number().int(),
  }),
  /** Totals per UTC day (oldest first), 14 days. */
  days: z.array(z.object({ day: z.string(), counts: abuseCountsSchema })),
  /** Busiest client-days (flagged first). */
  clients: z.array(abuseClientDaySchema),
  accounts: z.array(abuseAccountSchema),
  emails: z.array(abuseEmailSchema),
});
export type PlatformAbuseResponse = z.infer<typeof platformAbuseResponseSchema>;

export const auditActorFamilySchema = z.enum(['staff', 'account', 'system', 'other']);

/** GET /api/v1/platform/audit/search (and /export with the same filters, as CSV). */
export const platformAuditSearchQuerySchema = z.object({
  source: z.enum(['all', 'platform', 'scope']).default('all'),
  actor: z.union([auditActorFamilySchema, z.literal('all')]).default('all'),
  /** Actor e-mail or id, target id, or Show/Event id or title (contains, case-insensitive). */
  query: z.string().trim().max(254).default(''),
  /** Action prefix, e.g. `support.` or `timer.start`. */
  action: z.string().trim().max(100).default(''),
  from: z.coerce.number().int().min(0).optional(),
  to: z.coerce.number().int().min(0).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type PlatformAuditSearchQuery = z.infer<typeof platformAuditSearchQuerySchema>;

export const auditSearchRowSchema = z.object({
  source: z.enum(['platform', 'scope']),
  id: idSchema,
  at: epochMsSchema,
  actor: z.object({
    family: auditActorFamilySchema,
    kind: z.string(),
    id: z.string().nullable(),
    /** E-mail of a staff member or Account, when known. */
    label: z.string().nullable(),
    /** Staff e-mail when the action was taken while impersonating. */
    impersonatedBy: z.string().nullable(),
  }),
  action: z.string(),
  target: z.object({ kind: z.string(), id: z.string() }),
  scope: z.object({ kind: scopeKindSchema, id: idSchema, title: z.string().nullable() }).nullable(),
  details: z.record(z.string(), z.unknown()),
});
export type AuditSearchRowDto = z.infer<typeof auditSearchRowSchema>;
export const platformAuditSearchResponseSchema = z.object({
  rows: z.array(auditSearchRowSchema),
  total: z.number().int(),
});
export type PlatformAuditSearchResponse = z.infer<typeof platformAuditSearchResponseSchema>;

// --- V1.1 slice 11e: System (backups, outbox) and Settings (operational switches) ---------------

export const maintenanceBannerSchema = z.object({
  text: z.string(),
  endsAt: epochMsSchema.nullable(),
});
const settingChangeSchema = z.object({ at: epochMsSchema, by: z.string() }).nullable();

/** GET /api/v1/platform/settings */
export const platformSettingsSchema = z.object({
  maintenance: maintenanceBannerSchema.nullable(),
  anonymousCreationPaused: z.boolean(),
  selfServiceDemosPaused: z.boolean(),
  changed: z.object({
    maintenance: settingChangeSchema,
    anonymousCreation: settingChangeSchema,
    selfServiceDemos: settingChangeSchema,
  }),
});
export type PlatformSettingsDto = z.infer<typeof platformSettingsSchema>;

/** PUT /api/v1/platform/settings/maintenance — empty text clears the banner. */
export const updateMaintenanceRequestSchema = z.object({
  text: z.string().max(400),
  endsAt: epochMsSchema.nullable(),
  reason: z.string().trim().min(5).max(200),
});

/** PUT /api/v1/platform/settings/anonymous-creation */
export const setAnonymousCreationRequestSchema = z.object({
  paused: z.boolean(),
  reason: z.string().trim().min(5).max(200),
});

/** PUT /api/v1/platform/settings/self-service-demos */
export const setSelfServiceDemosRequestSchema = setAnonymousCreationRequestSchema;

/** GET /api/v1/notice — public: the active banner, and what a visitor may start here now. */
export const publicNoticeSchema = z.object({
  banner: maintenanceBannerSchema.nullable(),
  anonymousCreationPaused: z.boolean(),
  /** A visitor may start a demo from the homepage. */
  selfServiceDemos: z.boolean(),
});
export type PublicNotice = z.infer<typeof publicNoticeSchema>;

export const backupHealthSchema = z.enum(['ok', 'failed', 'stale', 'unknown']);
export const backupStatusSchema = z.object({
  health: backupHealthSchema,
  lastRunAt: epochMsSchema.nullable(),
  lastOk: z.boolean().nullable(),
  lastSuccessAt: epochMsSchema.nullable(),
  file: z.string().nullable(),
  sizeBytes: z.number().int().nullable(),
  detail: z.string().nullable(),
});
export const outboxProblemSchema = z.object({
  id: idSchema,
  recipient: z.string(),
  subject: z.string(),
  attempts: z.number().int(),
  lastError: z.string().nullable(),
  createdAt: epochMsSchema,
  nextAttemptAt: epochMsSchema,
  /** Given up after the last attempt: the body (possibly a sign-in secret) is erased. */
  givenUp: z.boolean(),
});
/** GET /api/v1/platform/system/ops */
export const systemOpsSchema = z.object({
  backups: z.object({ backup: backupStatusSchema, restoreTest: backupStatusSchema }),
  outbox: z.object({
    queued: z.number().int(),
    retrying: z.number().int(),
    givenUp24h: z.number().int(),
    sent24h: z.number().int(),
    problems: z.array(outboxProblemSchema),
  }),
});
export type SystemOpsDto = z.infer<typeof systemOpsSchema>;

/** POST /api/v1/platform/outbox/retry — one message or every message still being retried. */
export const retryEmailsRequestSchema = z.object({
  emailId: idSchema.optional(),
  reason: z.string().trim().min(5).max(200),
});
