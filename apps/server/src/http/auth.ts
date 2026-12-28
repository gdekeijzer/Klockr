import {
  authenticateDevice,
  authenticateSession,
  authenticateToken,
  type AccountDeps,
  type Actor,
  type AuthenticatedAccount,
  type AuthenticatedPrincipal,
  type PlatformDeps,
  type ShowServiceDeps,
} from '@klockr/application';
import { ShowId, type Device } from '@klockr/domain';
import type { FastifyReply, FastifyRequest } from 'fastify';

type Cookies = Readonly<Record<string, string | undefined>>;

/** One HttpOnly cookie per Show holds that Show's anonymous owner credential. */
export const ownerCookieName = (showId: string): string =>
  `klockr_owner_${showId.replaceAll('-', '')}`;

/** M5: one HttpOnly cookie per Event holds that Event's anonymous owner credential. */
export const eventCookieName = (eventId: string): string =>
  `klockr_event_${eventId.replaceAll('-', '')}`;

/**
 * M6: one HttpOnly cookie per Show or Event holds a redeemed temporary role link for that scope
 * (expires with the link).
 */
export const roleLinkCookieName = (scopeId: string): string =>
  `klockr_role_${scopeId.replaceAll('-', '')}`;

export const DEMO_MARKER_PREFIX = 'klockr_demo_';

/** ADR-0015: readable marker (no secret) next to the role link cookie of a demo Event. */
export const demoMarkerCookieName = (eventId: string): string =>
  `${DEMO_MARKER_PREFIX}${eventId.replaceAll('-', '')}`;

async function roleLinkFromCookies(
  cookies: Cookies,
  scopeId: string,
  services: ShowServiceDeps,
): Promise<AuthenticatedPrincipal | null> {
  const token = cookies[roleLinkCookieName(scopeId)];
  return token ? authenticateToken(token, 'role', services) : null;
}

export function ownerTokenFromCookies(cookies: Cookies, showId: string): string | undefined {
  return cookies[ownerCookieName(showId)];
}

export async function ownerFromRequest(
  request: FastifyRequest,
  showId: string,
  services: ShowServiceDeps,
): Promise<AuthenticatedPrincipal | null> {
  const token = ownerTokenFromCookies(request.cookies, showId);
  return token ? authenticateToken(token, 'owner', services) : null;
}

export async function eventOwnerFromCookies(
  cookies: Cookies,
  eventId: string,
  services: ShowServiceDeps,
): Promise<AuthenticatedPrincipal | null> {
  const token = cookies[eventCookieName(eventId)];
  return token ? authenticateToken(token, 'event', services) : null;
}

/** M6: the Account session cookie (HttpOnly, SameSite=Strict). */
export const SESSION_COOKIE = 'klockr_session';

/** Who acts on a management request: an anonymous owner grant or (M6) a logged-in Account. */
export interface ManagementPrincipal {
  readonly actor: Actor;
}

/**
 * M6 support: an impersonation session lives in its own HttpOnly cookie next to the admin's own
 * session, so exiting returns to the admin's context. A readable marker cookie (no secret) only
 * tells the web client to show the SUPPORT banner.
 */
export const SUPPORT_COOKIE = 'klockr_support';
export const SUPPORT_MARKER_COOKIE = 'klockr_support_active';

/**
 * V1.1 (ADR-0014): the platform session (second-factor sign-in to /platform) lives in its own
 * HttpOnly SameSite=Strict cookie, valid only together with the own Account session it was
 * opened in.
 */
export const PLATFORM_COOKIE = 'klockr_platform';

export function clearPlatformCookie(reply: FastifyReply): void {
  reply.clearCookie(PLATFORM_COOKIE, { path: '/' });
}

export function clearSupportCookies(reply: FastifyReply): void {
  reply.clearCookie(SUPPORT_COOKIE, { path: '/' });
  reply.clearCookie(SUPPORT_MARKER_COOKIE, { path: '/' });
}

/** The browser's own Account session (never an impersonation session). */
export async function ownSessionFromCookies(
  cookies: Cookies,
  services: AccountDeps,
): Promise<AuthenticatedAccount | null> {
  const token = cookies[SESSION_COOKIE];
  const own = token ? await authenticateSession(token, services) : null;
  return own && own.impersonator === null ? own : null;
}

/**
 * The active impersonation of this browser: valid only together with the own session of the
 * Platform Admin who started it (a copied support cookie alone is worthless).
 */
export async function impersonationFromCookies(
  cookies: Cookies,
  services: AccountDeps,
): Promise<AuthenticatedAccount | null> {
  const token = cookies[SUPPORT_COOKIE];
  if (!token) return null;
  const acting = await authenticateSession(token, services);
  if (!acting?.impersonator) return null;
  const own = await ownSessionFromCookies(cookies, services);
  return own?.account.id === acting.impersonator.id ? acting : null;
}

/** Who the browser acts as: the impersonated Account while support is active, else its own. */
export async function sessionFromCookies(
  cookies: Cookies,
  services: AccountDeps,
): Promise<AuthenticatedAccount | null> {
  return (
    (await impersonationFromCookies(cookies, services)) ?? ownSessionFromCookies(cookies, services)
  );
}

/**
 * Anonymous management credential for a Show: its own owner cookie, or (M5) the owner cookie of
 * the Event the Show is currently placed in. What it may do is decided by the authorizer.
 */
export async function anonymousManagementFromCookies(
  cookies: Cookies,
  showId: string,
  services: ShowServiceDeps,
): Promise<AuthenticatedPrincipal | null> {
  const token = ownerTokenFromCookies(cookies, showId);
  const owner = token ? await authenticateToken(token, 'owner', services) : null;
  if (owner) return owner;
  const eventId = await services.locator.eventIdOfShow(ShowId(showId));
  return eventId ? eventOwnerFromCookies(cookies, eventId, services) : null;
}

/**
 * Cookie-held management credential of a Show without an account: the anonymous owner cookie
 * (Show or its Event) first, then (M6) a temporary role link of the Show or of its Event.
 */
async function cookieManagementForShow(
  cookies: Cookies,
  showId: string,
  services: ShowServiceDeps,
): Promise<AuthenticatedPrincipal | null> {
  const owner = await anonymousManagementFromCookies(cookies, showId, services);
  if (owner) return owner;
  const own = await roleLinkFromCookies(cookies, showId, services);
  if (own) return own;
  const eventId = await services.locator.eventIdOfShow(ShowId(showId));
  return eventId ? roleLinkFromCookies(cookies, eventId, services) : null;
}

/**
 * Management principal of a Show. A logged-in Account that has access to the Show (any member
 * grant covering it) acts as itself, so its actions are attributed to the Account; otherwise
 * the anonymous owner cookie of the Show (or its Event), else a role link cookie is used.
 */
export async function managementFromCookies(
  cookies: Cookies,
  showId: string,
  services: AccountDeps,
): Promise<ManagementPrincipal | null> {
  const session = await sessionFromCookies(cookies, services);
  if (
    session &&
    (await services.authorizer.can(session.actor, 'show.read', { kind: 'show', id: showId }))
  ) {
    return { actor: session.actor };
  }
  return cookieManagementForShow(cookies, showId, services);
}

/**
 * Management principal of an Event: a logged-in Account with access, else the Event owner
 * cookie, else (M6) a role link of the Event.
 */
export async function eventManagementFromCookies(
  cookies: Cookies,
  eventId: string,
  services: AccountDeps,
): Promise<ManagementPrincipal | null> {
  const session = await sessionFromCookies(cookies, services);
  if (
    session &&
    (await services.authorizer.can(session.actor, 'event.read', { kind: 'event', id: eventId }))
  ) {
    return { actor: session.actor };
  }
  return (
    (await eventOwnerFromCookies(cookies, eventId, services)) ??
    roleLinkFromCookies(cookies, eventId, services)
  );
}

export function managementFromRequest(
  request: FastifyRequest,
  showId: string,
  services: AccountDeps,
): Promise<ManagementPrincipal | null> {
  return managementFromCookies(request.cookies, showId, services);
}

export function eventOwnerFromRequest(
  request: FastifyRequest,
  eventId: string,
  services: AccountDeps,
): Promise<ManagementPrincipal | null> {
  return eventManagementFromCookies(request.cookies, eventId, services);
}

function bearer(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null;
}

/** True when the request presents a credential in the Authorization header. */
export function hasBearer(request: FastifyRequest): boolean {
  return bearer(request) !== null;
}

/**
 * M6 public API: a request with `Authorization: Bearer kla_…` acts only as that API credential
 * (no cookie fallback; any other bearer secret — Board, Device, role link, session — is
 * refused). Without a bearer header the browser's cookie principal applies.
 */
export async function showPrincipalFromRequest(
  request: FastifyRequest,
  showId: string,
  services: AccountDeps,
): Promise<ManagementPrincipal | null> {
  const token = bearer(request);
  if (token !== null) {
    const principal = await authenticateToken(token, 'api', services);
    return principal ? { actor: principal.actor } : null;
  }
  return managementFromRequest(request, showId, services);
}

/** Board credentials are presented as `Authorization: Bearer klb_...`, never as cookies. */
export async function boardFromRequest(
  request: FastifyRequest,
  services: ShowServiceDeps,
): Promise<AuthenticatedPrincipal | null> {
  const token = bearer(request);
  return token ? authenticateToken(token, 'board', services) : null;
}

/** M5: Device credentials (`Bearer kld_...`). Revoked Devices are rejected. */
export async function deviceFromRequest(
  request: FastifyRequest,
  services: PlatformDeps,
): Promise<Device | null> {
  const token = bearer(request);
  return token ? authenticateDevice(token, services) : null;
}
