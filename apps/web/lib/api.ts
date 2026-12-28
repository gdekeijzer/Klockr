import type {
  CreateDemoResponse,
  DemoLanguageDto,
  OwnEventRequest,
  DemoState,
  ExtendDemoResponse,
  OpenDemoResponse,
  PlatformDemosResponse,
  PlatformAbuseResponse,
  PlatformSettingsDto,
  PublicNotice,
  SystemOpsDto,
  PlatformAuditSearchQuery,
  PlatformAuditSearchResponse,
  AcceptInvitationResponse,
  AccessSnapshot,
  ApiCredentialsResponse,
  LifecycleQueueResponse,
  ConfirmEnrolmentResponse,
  PlatformMeResponse,
  StaffListResponse,
  StartEnrolmentResponse,
  SystemHealthDto,
  PlatformAuditResponse,
  PlatformOverviewDto,
  StartImpersonationResponse,
  SupportAccountsResponse,
  SupportAccountDetail,
  AccountStatusFilter,
  ConfirmEmailChangeResponse,
  AccessTypeDto,
  AccountDeletionPlanItem,
  PlatformAccessQuery,
  PlatformAccessResponse,
  PlatformScopeDetail,
  PlatformScopesQuery,
  PlatformScopesResponse,
  ScopeKindDto,
  ApiScopeDto,
  CreateApiCredentialResponse,
  CreateRoleLinkResponse,
  MembersResponse,
  RedeemRoleLinkResponse,
  RoleKeyDto,
  RoleLinksResponse,
  ClaimResponse,
  MagicLinkVerifyResponse,
  MeResponse,
  AuditListResponse,
  BoardShareListResponse,
  CreatedShowResponse,
  DeviceCommandDto,
  DeviceCommandResponse,
  DeviceDisplaySnapshot,
  DeviceListResponse,
  EventCommandDto,
  EventCommandResponse,
  EventStateSnapshot,
  PairingClaimResponse,
  PairingStartResponse,
  BoardShareResponse,
  CreateQuickTimerResponse,
  ErrorResponse,
  QueueCommandDto,
  ShowCommandResponse,
  BoardCommandDto,
  BoardStateSnapshot,
  TimerCommandDto,
  TimerSnapshot,
} from '@klockr/contracts';

/** Same-origin API (reverse proxy in ACC/PRD, Next rewrites locally). */
const API = '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      ...init,
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
    });
  } catch {
    throw new ApiError(0, 'network', 'No connection to the KLOCKR server');
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ErrorResponse | null;
    throw new ApiError(
      res.status,
      body?.error.code ?? 'internal',
      body?.error.message ?? res.statusText,
      body?.error.details ?? {},
    );
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/**
 * Anonymous New Show. The creating browser's timezone and today's date become the Show's
 * schedule timezone/date (human HH:MM planning), changeable later in Master.
 */
export function createQuickTimer(durationMs: number): Promise<CreateQuickTimerResponse> {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scheduleDate = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
  return request('/shows', {
    method: 'POST',
    body: JSON.stringify({ durationMs, timeZone, scheduleDate }),
  });
}

/** New read-only share credential for one Board (default: the Show's first Board). */
export function createBoardShare(
  showId: string,
  boardId?: string,
  label?: string,
): Promise<BoardShareResponse> {
  return request(`/shows/${showId}/board-shares`, {
    method: 'POST',
    body: JSON.stringify({ ...(boardId ? { boardId } : {}), ...(label ? { label } : {}) }),
  });
}

/** Scoped Board projection for the management preview (same data a Board token receives). */
export function fetchBoardPreview(showId: string, boardId: string): Promise<BoardStateSnapshot> {
  return request<BoardStateSnapshot>(`/shows/${showId}/boards/${boardId}/preview`);
}

type CommandBody = Omit<TimerCommandDto, 'commandId' | 'idempotencyKey'>;

/**
 * Send a timer command. The command id doubles as idempotency key, so a retried request can
 * never apply twice. The UI only reflects the result after the server confirms it.
 */
export async function sendTimerCommand(
  showId: string,
  command: CommandBody,
): Promise<TimerSnapshot> {
  const commandId = crypto.randomUUID();
  const body = { ...command, commandId, idempotencyKey: commandId };
  const result = await request<{ timer: TimerSnapshot }>(`/shows/${showId}/commands`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return result.timer;
}

/** Body of a Show command (Queue, relation, suggestion, Board, Message) without envelope ids. */
export type QueueCommandBody = DistributiveOmit<
  QueueCommandDto | BoardCommandDto,
  'commandId' | 'idempotencyKey'
>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * Send a Queue command (item.*, group.*, queue.*, show.*). Same idempotency rule as timers;
 * the returned Queue is authoritative and revision-gated by the caller.
 */
export async function sendQueueCommand(
  showId: string,
  command: QueueCommandBody,
): Promise<ShowCommandResponse> {
  const commandId = crypto.randomUUID();
  return request<ShowCommandResponse>(`/shows/${showId}/commands`, {
    method: 'POST',
    body: JSON.stringify({ ...command, commandId, idempotencyKey: commandId }),
  });
}

export function fetchAudit(showId: string): Promise<AuditListResponse> {
  return request<AuditListResponse>(`/shows/${showId}/audit?limit=50`);
}

// --- M5: Events, Rooms, Show placement --------------------------------------------------------

/** Management scope of Devices and share links: a standalone Show or an Event. */
export interface Scope {
  readonly kind: 'show' | 'event';
  readonly id: string;
}
const scopePath = (scope: Scope) => `/${scope.kind === 'show' ? 'shows' : 'events'}/${scope.id}`;

export function createEvent(input: {
  name: string;
  timeZone: string;
  startsAt: number | null;
  endsAt: number | null;
}): Promise<{ eventId: string }> {
  return request('/events', { method: 'POST', body: JSON.stringify(input) });
}

export function fetchEventState(eventId: string): Promise<EventStateSnapshot> {
  return request(`/events/${eventId}/state`);
}

export type EventCommandBody = DistributiveOmit<EventCommandDto, 'commandId' | 'idempotencyKey'>;

export function sendEventCommand(
  eventId: string,
  command: EventCommandBody,
): Promise<EventCommandResponse> {
  const commandId = crypto.randomUUID();
  return request(`/events/${eventId}/commands`, {
    method: 'POST',
    body: JSON.stringify({ ...command, commandId, idempotencyKey: commandId }),
  });
}

export function createShowInEvent(
  eventId: string,
  input: { title: string; roomId: string | null; durationMs?: number },
): Promise<CreatedShowResponse> {
  return request(`/events/${eventId}/shows`, { method: 'POST', body: JSON.stringify(input) });
}

export function attachShow(eventId: string, showId: string, roomId: string | null) {
  return request<{ ok: true }>(`/events/${eventId}/shows/attach`, {
    method: 'POST',
    body: JSON.stringify({ showId, roomId }),
  });
}

export function duplicateShow(
  showId: string,
  input: { title?: string; roomId?: string | null },
): Promise<CreatedShowResponse> {
  return request(`/shows/${showId}/duplicate`, { method: 'POST', body: JSON.stringify(input) });
}

export function fetchEventBoardPreview(
  eventId: string,
  boardId: string,
): Promise<BoardStateSnapshot> {
  return request(`/events/${eventId}/boards/${boardId}/preview`);
}

// --- M5: Devices -----------------------------------------------------------------------------

export function fetchDevices(scope: Scope): Promise<DeviceListResponse> {
  return request(`${scopePath(scope)}/devices`);
}

export type DeviceCommandBody = DistributiveOmit<DeviceCommandDto, 'commandId' | 'idempotencyKey'>;

export function sendDeviceCommand(
  scope: Scope,
  command: DeviceCommandBody,
): Promise<DeviceCommandResponse> {
  const commandId = crypto.randomUUID();
  return request(`${scopePath(scope)}/devices`, {
    method: 'POST',
    body: JSON.stringify({ ...command, commandId, idempotencyKey: commandId }),
  });
}

/** Display side: ask for a pairing code (no credential needed). */
export function startPairing(): Promise<PairingStartResponse> {
  return request('/devices/pairing', { method: 'POST', body: '{}' });
}

/** Display side: pending -> paired (credential, once) -> expired. */
export async function claimPairing(
  pairingSecret: string,
): Promise<PairingClaimResponse | { status: 'expired' }> {
  let res: Response;
  try {
    res = await fetch(`${API}/devices/pairing/claim`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingSecret }),
    });
  } catch {
    return { status: 'pending' }; // offline: keep waiting
  }
  if (res.status === 410) return { status: 'expired' };
  if (!res.ok && res.status !== 202) return { status: 'pending' };
  return (await res.json()) as PairingClaimResponse;
}

/** Paired display: its identity and assigned Board (401 once revoked). */
export async function fetchDeviceDisplay(
  token: string,
): Promise<DeviceDisplaySnapshot | 'revoked'> {
  const res = await fetch(`${API}/device/state`, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 401) return 'revoked';
  if (!res.ok) throw new ApiError(res.status, 'internal', res.statusText);
  return (await res.json()) as DeviceDisplaySnapshot;
}

// --- M5: Board share links -------------------------------------------------------------------

export function fetchBoardShares(scope: Scope): Promise<BoardShareListResponse> {
  return request(`${scopePath(scope)}/board-shares`);
}

export function createScopedShare(
  scope: Scope,
  boardId: string,
  label: string,
): Promise<BoardShareResponse> {
  return request(`${scopePath(scope)}/board-shares`, {
    method: 'POST',
    body: JSON.stringify({ boardId, ...(label.trim() ? { label: label.trim() } : {}) }),
  });
}

export function revokeShare(scope: Scope, shareId: string) {
  return request<{ ok: true }>(`${scopePath(scope)}/board-shares/${shareId}/revoke`, {
    method: 'POST',
    body: '{}',
  });
}

// --- M6: accounts, login, claiming -----------------------------------------------------------

/** Ask for a magic link. The answer is the same whether or not the address has an Account. */
export function requestMagicLink(email: string, returnTo?: string): Promise<{ ok: true }> {
  return request('/auth/magic-link', {
    method: 'POST',
    body: JSON.stringify({ email, ...(returnTo ? { returnTo } : {}) }),
  });
}

/** Consume a magic link token (once) and open the session (HttpOnly cookie). */
export function verifyMagicLink(token: string): Promise<MagicLinkVerifyResponse> {
  return request('/auth/verify', { method: 'POST', body: JSON.stringify({ token }) });
}

export async function logout(): Promise<void> {
  await fetch(`${API}/auth/logout`, { method: 'POST', credentials: 'same-origin' });
}

/** The logged-in Account and its Shows/Events, or null when not logged in. */
export async function fetchMe(): Promise<MeResponse | null> {
  try {
    return await request<MeResponse>('/me');
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

export function claimScope(scope: Scope): Promise<ClaimResponse> {
  return request(`${scopePath(scope)}/claim`, { method: 'POST', body: '{}' });
}

// --- M6: collaboration (members, invitations, temporary role links) ------------------------------

/** Effective access of this browser on a Show/Event (UI gating; the server re-checks). */
export function fetchAccess(scope: Scope): Promise<AccessSnapshot> {
  return request(`${scopePath(scope)}/access`);
}

export function fetchMembers(scope: Scope): Promise<MembersResponse> {
  return request(`${scopePath(scope)}/members`);
}

export function inviteMember(scope: Scope, email: string, role: RoleKeyDto) {
  return request<{ invitationId: string }>(`${scopePath(scope)}/invitations`, {
    method: 'POST',
    body: JSON.stringify({ email, role }),
  });
}

export function revokeInvitation(scope: Scope, invitationId: string) {
  return request<{ ok: true }>(`${scopePath(scope)}/invitations/${invitationId}/revoke`, {
    method: 'POST',
    body: '{}',
  });
}

export function changeMemberRole(scope: Scope, grantId: string, role: RoleKeyDto) {
  return request<{ ok: true }>(`${scopePath(scope)}/members/${grantId}/role`, {
    method: 'POST',
    body: JSON.stringify({ role }),
  });
}

export function removeMember(scope: Scope, grantId: string) {
  return request<{ ok: true }>(`${scopePath(scope)}/members/${grantId}/remove`, {
    method: 'POST',
    body: '{}',
  });
}

export function fetchRoleLinks(scope: Scope): Promise<RoleLinksResponse> {
  return request(`${scopePath(scope)}/role-links`);
}

export function createRoleLink(
  scope: Scope,
  input: { role: 'master' | 'operator' | 'viewer'; label?: string; ttlMs?: number },
): Promise<CreateRoleLinkResponse> {
  return request(`${scopePath(scope)}/role-links`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function regenerateRoleLink(scope: Scope, id: string): Promise<CreateRoleLinkResponse> {
  return request(`${scopePath(scope)}/role-links/${id}/regenerate`, {
    method: 'POST',
    body: '{}',
  });
}

export function revokeRoleLink(scope: Scope, id: string) {
  return request<{ ok: true }>(`${scopePath(scope)}/role-links/${id}/revoke`, {
    method: 'POST',
    body: '{}',
  });
}

export function fetchApiCredentials(scope: Scope): Promise<ApiCredentialsResponse> {
  return request(`${scopePath(scope)}/api-credentials`);
}

export function createApiCredential(
  scope: Scope,
  input: { label: string; scopes: ApiScopeDto[] },
): Promise<CreateApiCredentialResponse> {
  return request(`${scopePath(scope)}/api-credentials`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function revokeApiCredential(scope: Scope, id: string) {
  return request<{ ok: true }>(`${scopePath(scope)}/api-credentials/${id}/revoke`, {
    method: 'POST',
    body: '{}',
  });
}

/** Store a role link secret as this browser's scoped HttpOnly cookie. */
export function redeemRoleLink(token: string): Promise<RedeemRoleLinkResponse> {
  return request('/role-links/redeem', { method: 'POST', body: JSON.stringify({ token }) });
}

/** Accept a member invitation: signs this browser in as the invited address. */
export function acceptInvitation(token: string): Promise<AcceptInvitationResponse> {
  return request('/invitations/accept', { method: 'POST', body: JSON.stringify({ token }) });
}

/** The shareable URL of a role link (the secret stays in the fragment, never sent to a server). */
export function roleLinkUrl(token: string): string {
  return `${window.location.origin}/join#token=${token}`;
}

// --- M6: platform support (Platform Admins only; the server checks every call) -------------------

export function fetchPlatformOverview(): Promise<PlatformOverviewDto> {
  return request('/platform/overview');
}

/** V1.1 slice 11b: accounts list (e-mail contains, or an exact id), 50 per page. */
export function fetchSupportAccounts(
  query: string,
  status: AccountStatusFilter,
  offset: number,
): Promise<SupportAccountsResponse> {
  const params = new URLSearchParams({ query, status, offset: String(offset) });
  return request(`/platform/accounts?${params.toString()}`);
}

export function fetchSupportAccount(accountId: string): Promise<SupportAccountDetail> {
  return request(`/platform/accounts/${accountId}`);
}

export function accountAction(
  accountId: string,
  action: 'sign-out-everywhere' | 'block' | 'unblock',
  reason: string,
) {
  return request<{ ok: true } | { sessions: number }>(`/platform/accounts/${accountId}/${action}`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function requestAccountEmailChange(accountId: string, email: string, reason: string) {
  return request<{ ok: true }>(`/platform/accounts/${accountId}/email`, {
    method: 'POST',
    body: JSON.stringify({ email, reason }),
  });
}

/** Public: confirm a new sign-in address with the token from the e-mailed link. */
export function confirmEmailChange(token: string): Promise<ConfirmEmailChangeResponse> {
  return request('/account/email-change/confirm', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}

// --- V1.1 slice 11c: Shows/Events, access view, account deletion -------------------------------

export function fetchPlatformScopes(query: PlatformScopesQuery): Promise<PlatformScopesResponse> {
  const params = new URLSearchParams({
    query: query.query,
    kind: query.kind,
    state: query.state,
    offset: String(query.offset),
  });
  return request(`/platform/scopes?${params.toString()}`);
}

export function fetchPlatformScope(kind: ScopeKindDto, id: string): Promise<PlatformScopeDetail> {
  return request(`/platform/scopes/${kind}/${id}`);
}

export function scopeLifecycleAction(
  kind: ScopeKindDto,
  id: string,
  action: 'delete' | 'restore',
  reason: string,
) {
  return request<{ ok: true }>(`/platform/scopes/${kind}/${id}/${action}`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function transferScopeOwnership(
  kind: ScopeKindDto,
  id: string,
  body: {
    fromAccountId: string;
    toEmail: string;
    previousOwner: 'master' | 'remove';
    reason: string;
  },
) {
  return request<{ ok: true }>(`/platform/scopes/${kind}/${id}/transfer`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function revokeAllOfType(
  kind: ScopeKindDto,
  id: string,
  type: AccessTypeDto,
  reason: string,
) {
  return request<{ revoked: number }>(`/platform/scopes/${kind}/${id}/revoke-all`, {
    method: 'POST',
    body: JSON.stringify({ type, reason }),
  });
}

export function supportRevokeDevice(deviceId: string, reason: string) {
  return request<{ ok: true }>(`/platform/devices/${deviceId}/revoke`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function fetchPlatformAccess(query: PlatformAccessQuery): Promise<PlatformAccessResponse> {
  const params = new URLSearchParams({
    type: query.type,
    status: query.status,
    query: query.query,
    offset: String(query.offset),
  });
  return request(`/platform/access?${params.toString()}`);
}

export function deleteSupportAccount(
  accountId: string,
  reason: string,
  plan: AccountDeletionPlanItem[],
) {
  return request<{ ok: true }>(`/platform/accounts/${accountId}/delete`, {
    method: 'POST',
    body: JSON.stringify({ reason, plan }),
  });
}

export function restoreSupportAccount(accountId: string, reason: string) {
  return request<{ memberships: number; scopes: number }>(
    `/platform/accounts/${accountId}/restore`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

export function supportRevokeGrant(grantId: string, reason: string) {
  return request<{ ok: true }>(`/platform/grants/${grantId}/revoke`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function startImpersonation(
  accountId: string,
  reason: string,
): Promise<StartImpersonationResponse> {
  return request('/platform/impersonation', {
    method: 'POST',
    body: JSON.stringify({ accountId, reason }),
  });
}

export function endImpersonation() {
  return request<{ ok: true }>('/platform/impersonation/end', { method: 'POST', body: '{}' });
}

export function fetchPlatformAudit(): Promise<PlatformAuditResponse> {
  return request('/platform/audit');
}

// --- M7: anonymous lifecycle (cleanup queue, restore) ------------------------------------------

export function fetchLifecycleQueue(): Promise<LifecycleQueueResponse> {
  return request('/platform/lifecycle');
}

export function restoreLifecycleScope(kind: 'show' | 'event', id: string, reason: string) {
  return request<{ ok: true }>(`/platform/lifecycle/${kind}/${id}/restore`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function fetchSystemHealth(): Promise<SystemHealthDto> {
  return request('/platform/system');
}

// --- V1.1: platform staff login and staff management (ADR-0014) --------------------------------

export function fetchPlatformMe(): Promise<PlatformMeResponse> {
  return request('/platform/me');
}

export function startPlatformEnrolment(): Promise<StartEnrolmentResponse> {
  return request('/platform/enrol/start', { method: 'POST', body: '{}' });
}

export function confirmPlatformEnrolment(code: string): Promise<ConfirmEnrolmentResponse> {
  return request('/platform/enrol/confirm', { method: 'POST', body: JSON.stringify({ code }) });
}

export function platformSignIn(code: string): Promise<void> {
  return request('/platform/session', { method: 'POST', body: JSON.stringify({ code }) });
}

export function platformSignOut(): Promise<void> {
  return request('/platform/session/end', { method: 'POST', body: '{}' });
}

export function platformStepUp(code: string): Promise<void> {
  return request('/platform/step-up', { method: 'POST', body: JSON.stringify({ code }) });
}

export function regenerateRecoveryCodes(): Promise<ConfirmEnrolmentResponse> {
  return request('/platform/recovery-codes', { method: 'POST', body: '{}' });
}

export function fetchStaff(): Promise<StaffListResponse> {
  return request('/platform/staff');
}

export type StaffRoleDto = StaffListResponse['staff'][number]['role'];

export function inviteStaff(email: string, role: StaffRoleDto) {
  return request<{ ok: true }>('/platform/staff', {
    method: 'POST',
    body: JSON.stringify({ email, role }),
  });
}

export function changeStaffRole(accountId: string, role: StaffRoleDto) {
  return request<{ ok: true }>(`/platform/staff/${accountId}/role`, {
    method: 'POST',
    body: JSON.stringify({ role }),
  });
}

export function staffAction(
  accountId: string,
  action: 'suspend' | 'reactivate' | 'reset-2fa' | 'remove',
) {
  return request<{ ok: true }>(`/platform/staff/${accountId}/${action}`, {
    method: 'POST',
    body: '{}',
  });
}

// --- V1.1 slice 11d: abuse signals and audit search ---------------------------------------------

export function fetchPlatformAbuse(): Promise<PlatformAbuseResponse> {
  return request('/platform/abuse');
}

function auditParams(query: PlatformAuditSearchQuery): URLSearchParams {
  const params = new URLSearchParams({
    source: query.source,
    actor: query.actor,
    query: query.query,
    action: query.action,
    offset: String(query.offset),
  });
  if (query.from !== undefined) params.set('from', String(query.from));
  if (query.to !== undefined) params.set('to', String(query.to));
  return params;
}

export function searchPlatformAudit(
  query: PlatformAuditSearchQuery,
): Promise<PlatformAuditSearchResponse> {
  return request(`/platform/audit/search?${auditParams(query).toString()}`);
}

/** Same-origin download link (the platform cookie goes along); the server audits the export. */
export function auditExportUrl(query: PlatformAuditSearchQuery): string {
  const params = auditParams({ ...query, offset: 0 });
  params.delete('offset');
  return `${API}/platform/audit/export?${params.toString()}`;
}

// --- V1.1 slice 11e: System (backups, outbox), Settings and the public notice -------------------

export function fetchSystemOps(): Promise<SystemOpsDto> {
  return request('/platform/system/ops');
}

export function retryOutbox(reason: string, emailId?: string): Promise<{ retried: number }> {
  return request('/platform/outbox/retry', {
    method: 'POST',
    body: JSON.stringify({ reason, ...(emailId ? { emailId } : {}) }),
  });
}

export function fetchPlatformSettings(): Promise<PlatformSettingsDto> {
  return request('/platform/settings');
}

export function updateMaintenance(
  text: string,
  endsAt: number | null,
  reason: string,
): Promise<PlatformSettingsDto> {
  return request('/platform/settings/maintenance', {
    method: 'PUT',
    body: JSON.stringify({ text, endsAt, reason }),
  });
}

export function setAnonymousCreation(
  paused: boolean,
  reason: string,
): Promise<PlatformSettingsDto> {
  return request('/platform/settings/anonymous-creation', {
    method: 'PUT',
    body: JSON.stringify({ paused, reason }),
  });
}

export function setSelfServiceDemos(paused: boolean, reason: string): Promise<PlatformSettingsDto> {
  return request('/platform/settings/self-service-demos', {
    method: 'PUT',
    body: JSON.stringify({ paused, reason }),
  });
}

/** Public: the maintenance banner and whether creating without an account is paused. */
export function fetchNotice(): Promise<PublicNotice> {
  return request('/notice');
}

// --- Demo Events (ADR-0015) ------------------------------------------------------------------------

export function fetchPlatformDemos(): Promise<PlatformDemosResponse> {
  return request('/platform/demos');
}

export function createPlatformDemo(
  customer: string,
  email: string | null,
  language: DemoLanguageDto,
): Promise<CreateDemoResponse> {
  return request('/platform/demos', {
    method: 'POST',
    body: JSON.stringify({ customer, email, language }),
  });
}

/** A new link for the same demo; the previous one stops working. */
export function renewPlatformDemoLink(
  id: string,
  email: string | null,
): Promise<CreateDemoResponse> {
  return request(`/platform/demos/${id}/link`, { method: 'POST', body: JSON.stringify({ email }) });
}

export function extendPlatformDemo(id: string): Promise<ExtendDemoResponse> {
  return request(`/platform/demos/${id}/extend`, { method: 'POST', body: '{}' });
}

export function withdrawPlatformDemo(id: string): Promise<void> {
  return request(`/platform/demos/${id}/withdraw`, { method: 'POST', body: '{}' });
}

/** The secret travels in the fragment: never sent to a server, never logged. */
export const demoUrl = (token: string): string => `${window.location.origin}/demo#token=${token}`;

/** Start a demo from the homepage, or go on with the one this browser has. */
export function startDemo(language: DemoLanguageDto): Promise<OpenDemoResponse> {
  return request('/demos', { method: 'POST', body: JSON.stringify({ language }) });
}

/** A new Event of this browser's own, begun from the demo as it is now. */
export function createOwnEvent(eventId: string, input: OwnEventRequest): Promise<OpenDemoResponse> {
  return request(`/demos/${eventId}/own-event`, { method: 'POST', body: JSON.stringify(input) });
}

export function openDemo(token: string): Promise<OpenDemoResponse> {
  return request('/demos/open', { method: 'POST', body: JSON.stringify({ token }) });
}

export function fetchDemo(eventId: string): Promise<DemoState> {
  return request(`/demos/${eventId}`);
}

export function restartDemo(eventId: string): Promise<DemoState> {
  return request(`/demos/${eventId}/restart`, { method: 'POST', body: '{}' });
}
