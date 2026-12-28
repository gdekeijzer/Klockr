import type { DemoState, OwnEventRequest, PlatformDemo } from '@klockr/contracts';
import {
  BoardId,
  canStartDemo,
  ANONYMOUS_SHOW_TTL_MS,
  buildDemo,
  commitEvent,
  createEvent as createEventAggregate,
  DEMO_CUSTOMER_MAX,
  DEMO_SHARE_LABEL,
  DEMO_DAY_MS,
  DEMO_TTL_MS,
  demoBoardKey,
  demoDayStart,
  demoShowPrefix,
  EventId,
  GrantId,
  isDemoExpired,
  isDemoResetDue,
  LICHTSPOOR,
  normalizeDemoCustomer,
  normalizeEmail,
  ok,
  ownEventFromDemo,
  restartEvent,
  SELF_SERVICE_DEMO_LIMIT,
  SELF_SERVICE_DEMO_TTL_MS,
  restartShow,
  ShowId,
  type AccessGrant,
  type BuiltDemo,
  type Demo,
  type DemoIds,
  type DemoLanguage,
  type EpochMs,
  type EventAggregate,
  type PlatformAuditRecord,
  type Show,
  type ShowAggregate,
} from '@klockr/domain';
import { authenticateToken } from '../auth';
import type { Actor } from '../command';
import { appError, type AppError, type CommandResult } from '../errors';
import { loadEventView, type PlatformDeps } from '../event';
import { guardShowCreation } from '../platform/system-service';
import { newGrant } from '../show';
import { platformAuditRecord } from '../platform/platform-audit';
import { requirePlatform, type StaffContext, type StaffDeps } from '../platform/staff-service';
import type {
  ApplicationEvent,
  DemoRepository,
  NewGrantRecord,
  OutgoingEmail,
  PlatformSettingsRepository,
} from '../ports';

/**
 * Demo Events (ADR-0015). A demo is an ordinary anonymous Event with four Shows plus a marking
 * (`Demo`). The customer's link is an Event-scoped Master role link that lives as long as the
 * demo; the Board links behind the QR codes are derived from that secret, so nothing but hashes
 * is stored. Opening a demo for the first time, or restarting it, plans the day around now.
 */
export interface DemoDeps extends StaffDeps, PlatformDeps {
  readonly demos: DemoRepository;
  readonly settings: PlatformSettingsRepository;
}

const LIST_LIMIT = 200;
const SAVE_ATTEMPTS = 3;
const GONE = 'This demo link is invalid or has expired';

/** Ids for template keys: known ones are reused, new ones are added to `known`. */
const idsFrom =
  (known: Record<string, string>, deps: DemoDeps): DemoIds =>
  (key) =>
    (known[key] ??= deps.ids.uuid());

const toPlatformDemo = (d: Demo): PlatformDemo => ({
  id: d.id,
  eventId: d.eventId,
  customer: d.customer,
  customerEmail: d.customerEmail,
  language: d.language,
  createdAt: d.createdAt,
  createdBy: d.createdBy,
  expiresAt: d.expiresAt,
  lastOpenedAt: d.lastOpenedAt,
});

/** Where each Board of the template lives. */
const BOARDS = [
  ...LICHTSPOOR.shows.flatMap((s) => s.boards.map((b) => ({ show: s.key, board: b }))),
  ...LICHTSPOOR.eventBoards.map((b) => ({ show: null, board: b })),
];

const shareToken = (secret: string, key: string, deps: DemoDeps) =>
  deps.tokens.derive(secret, `demo-board:${key}`, 'board');

function shareRecords(demo: Demo, secret: string, deps: DemoDeps): NewGrantRecord[] {
  const now = deps.clock.now();
  return BOARDS.flatMap(({ show, board }) => {
    const key = demoBoardKey(show, board.key);
    const boardId = demo.ids[key];
    const showId = show === null ? null : demo.ids[demoShowPrefix(show)];
    if (!boardId || showId === undefined) return [];
    return [
      {
        tokenHash: shareToken(secret, key, deps).hash,
        grant: {
          id: GrantId(deps.ids.uuid()),
          kind: 'board_share' as const,
          showId: showId === null ? null : ShowId(showId),
          eventId: showId === null ? demo.eventId : null,
          boardId: BoardId(boardId),
          label: DEMO_SHARE_LABEL,
          accountId: null,
          role: null,
          createdAt: now,
          expiresAt: demo.expiresAt,
          revokedAt: null,
        },
      },
    ];
  });
}

/** A template Show as a new, standalone anonymous Show that lives as long as the demo. */
const newShow = (aggregate: ShowAggregate, expiresAt: EpochMs, now: EpochMs): Show => ({
  id: aggregate.showId,
  title: aggregate.title,
  ownership: 'anonymous',
  primaryQueueId: aggregate.primaryQueueId,
  createdAt: now,
  lastActiveAt: now,
  expiresAt,
  claimedAt: null,
  warning: aggregate.showWarning,
  schedule: aggregate.showSchedule,
  eventId: null,
  roomId: null,
});

// --- Staff -------------------------------------------------------------------------------------

/** The mail that brings a customer their demo, in the language of its content. */
function demoMail(
  demo: Pick<Demo, 'expiresAt' | 'language'> & { readonly customer: string },
  to: string,
  token: string,
  publicUrl: string,
  deps: DemoDeps,
): OutgoingEmail {
  const english = demo.language === 'en';
  const until = new Date(demo.expiresAt).toLocaleDateString(english ? 'en-GB' : 'nl-NL', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: LICHTSPOOR.timeZone,
  });
  return {
    id: deps.ids.uuid(),
    to,
    subject: english ? 'Your KLOCKR demo is ready' : 'Je KLOCKR-demo staat klaar',
    text: (english
      ? [
          'Hello,',
          '',
          `A demo event is ready for ${demo.customer}: a trade day with four rooms, speakers and`,
          'workshops. The show is already running when you come in.',
          '',
          'Open the demo:',
          `${publicUrl}/demo#token=${token}`,
          '',
          'You can change everything; nothing can break. Open the link again after 48 hours and',
          `the demo starts afresh. The link works until ${until}. Everyone with this link can`,
          'open your demo.',
          '',
          'Tip: open the Speaker Board on your phone and run the timer on your laptop.',
        ]
      : [
          'Hallo,',
          '',
          `Voor ${demo.customer} staat een demo-event klaar: een vakdag met vier zalen, sprekers en`,
          'workshops. De show loopt al als je binnenkomt.',
          '',
          'Open de demo:',
          `${publicUrl}/demo#token=${token}`,
          '',
          'Je kunt alles aanpassen, er gaat niets stuk. Open je de link na 48 uur opnieuw, dan begint',
          `de demo weer schoon. De link werkt tot ${until}. Iedereen met deze link kan`,
          'jullie demo openen.',
          '',
          'Tip: open het sprekersbord op je telefoon en bedien de timer op je laptop.',
        ]
    ).join('\n'),
    createdAt: deps.clock.now(),
  };
}

/** Where to mail the link: null = nowhere. */
function mailTarget(
  raw: string | null | undefined,
  deps: DemoDeps,
): { readonly to: string; readonly publicUrl: string } | AppError | null {
  if (!raw?.trim()) return null;
  const to = normalizeEmail(raw);
  if (!to) return { code: 'validation_failed', message: 'Enter a valid e-mail address' };
  if (!deps.publicUrl) {
    return { code: 'validation_failed', message: 'E-mail needs KLOCKR_PUBLIC_URL on the server' };
  }
  return { to, publicUrl: deps.publicUrl.replace(/\/+$/, '') };
}

const auditOf = (
  ctx: StaffContext,
  demo: Pick<Demo, 'eventId'>,
  action: string,
  details: Record<string, unknown>,
  deps: DemoDeps,
) =>
  platformAuditRecord(
    deps,
    { id: ctx.account.id, email: ctx.account.email },
    action,
    { kind: 'event', id: demo.eventId },
    details,
  );

/** Build the template Event with its Shows, link and Board shares, and mark it as a demo. */
async function storeDemo(
  input: Pick<Demo, 'customer' | 'customerEmail' | 'language' | 'createdBy' | 'openedAt'> & {
    readonly ttlMs: number;
    readonly issued: { readonly token: string; readonly hash: string };
  },
  records: (demo: Demo) => {
    readonly audit: PlatformAuditRecord;
    readonly email: OutgoingEmail | null;
  },
  deps: DemoDeps,
): Promise<CommandResult<Demo>> {
  const now = deps.clock.now();
  const eventId = EventId(deps.ids.uuid());
  const expiresAt = now + input.ttlMs;
  const ids: Record<string, string> = {};
  const dayStartsAt = demoDayStart(now);
  const built = buildDemo(eventId, dayStartsAt, now, idsFrom(ids, deps), input.language);

  const grant: AccessGrant = {
    id: GrantId(deps.ids.uuid()),
    kind: 'role_link',
    showId: null,
    eventId,
    boardId: null,
    label: 'Demo',
    accountId: null,
    role: 'master',
    createdAt: now,
    expiresAt,
    revokedAt: null,
  };
  const demo: Demo = {
    id: deps.ids.uuid(),
    eventId,
    grantId: grant.id,
    customer: input.customer,
    customerEmail: input.customerEmail,
    language: input.language,
    createdAt: now,
    createdBy: input.createdBy,
    expiresAt,
    dayStartsAt,
    openedAt: input.openedAt,
    lastOpenedAt: input.openedAt,
    revision: 0,
    ids,
  };

  // Rooms first, then the Shows, then placement and Event Boards (they refer to both).
  const empty: EventAggregate = { ...built.event, shows: [], boards: [] };
  await deps.eventStore.createEvent(empty, [{ grant, tokenHash: input.issued.hash }]);
  for (const { show } of built.shows) {
    await deps.shows.createShow(newShow(show, expiresAt, now), show, []);
  }
  const placed = await deps.eventStore.saveEvent(empty, commitEvent(built.event, now));
  if (!placed.ok) return placed;
  // The marking comes last: until it exists nothing can be opened or restarted. A half-made
  // Event is unreachable and is removed by the anonymous cleanup.
  const { audit, email } = records(demo);
  await deps.demos.createDemo(demo, audit, email);
  await deps.demos.putDemoShares(shareRecords(demo, input.issued.token, deps));
  return ok(demo);
}

/** Make a demo for a customer. The link secret is returned once, and mailed when asked. */
export async function createDemo(
  ctx: StaffContext,
  input: {
    readonly customer: string;
    readonly email?: string | null | undefined;
    readonly language?: DemoLanguage | undefined;
  },
  deps: DemoDeps,
): Promise<CommandResult<{ demo: PlatformDemo; token: string }>> {
  const refused = requirePlatform(ctx, 'platform.demo.manage', deps);
  if (refused) return appError(refused.code, refused.message);
  const customer = normalizeDemoCustomer(input.customer);
  if (!customer) {
    return appError('validation_failed', `Name: 1–${String(DEMO_CUSTOMER_MAX)} characters`);
  }
  const target = mailTarget(input.email, deps);
  if (target && 'code' in target) return appError(target.code, target.message);
  const issued = deps.tokens.issue('role');
  const stored = await storeDemo(
    {
      customer,
      customerEmail: target?.to ?? null,
      language: input.language ?? 'nl',
      createdBy: ctx.account.email,
      ttlMs: DEMO_TTL_MS,
      // The day is planned at the first opening.
      openedAt: null,
      issued,
    },
    (d) => ({
      // The customer's address stays out of the audit trail, which is kept longer.
      audit: auditOf(
        ctx,
        d,
        'demo.create',
        { customer, expiresAt: d.expiresAt, mailed: target !== null },
        deps,
      ),
      email: target
        ? demoMail({ ...d, customer }, target.to, issued.token, target.publicUrl, deps)
        : null,
    }),
    deps,
  );
  if (!stored.ok) return stored;
  return ok({ demo: toPlatformDemo(stored.value), token: issued.token });
}

export async function listDemos(
  ctx: StaffContext,
  deps: DemoDeps,
): Promise<CommandResult<{ demos: PlatformDemo[] }>> {
  const refused = requirePlatform(ctx, 'platform.read', deps);
  if (refused) return appError(refused.code, refused.message);
  return ok({
    demos: (await deps.demos.listDemos(LIST_LIMIT, deps.clock.now())).map(toPlatformDemo),
  });
}

/** A demo that staff may still change: known, and its Event not deleted. */
async function manageable(
  ctx: StaffContext,
  id: string,
  deps: DemoDeps,
): Promise<CommandResult<Demo>> {
  const refused = requirePlatform(ctx, 'platform.demo.manage', deps);
  if (refused) return appError(refused.code, refused.message);
  const demo = await deps.demos.findDemo(id);
  if (!demo || !(await deps.eventStore.loadEvent(demo.eventId))) {
    return appError('not_found', 'Demo not found');
  }
  return ok(demo);
}

const SELF_SERVICE_ONLY = appError(
  'validation_failed',
  'A visitor started this demo: it can only be withdrawn',
);

/** Fourteen days from now, for the link, its Boards and its Shows. Never earlier than it was. */
export async function extendDemo(
  ctx: StaffContext,
  id: string,
  deps: DemoDeps,
): Promise<CommandResult<{ demo: PlatformDemo }>> {
  const found = await manageable(ctx, id, deps);
  if (!found.ok) return found;
  const demo = found.value;
  if (demo.customer === null) return SELF_SERVICE_ONLY;
  const next: Demo = {
    ...demo,
    expiresAt: Math.max(demo.expiresAt, deps.clock.now() + DEMO_TTL_MS),
    revision: demo.revision + 1,
  };
  const audit = auditOf(
    ctx,
    demo,
    'demo.extend',
    { customer: demo.customer, from: demo.expiresAt, to: next.expiresAt },
    deps,
  );
  if (!(await deps.demos.extendDemo(demo, next, audit))) return conflict();
  return ok({ demo: toPlatformDemo(next) });
}

/**
 * A new link for the same demo, to copy or to mail: for a link that got lost or never arrived.
 * The secret is not stored, so the previous link and its QR codes stop working.
 */
export async function renewDemoLink(
  ctx: StaffContext,
  id: string,
  input: { readonly email?: string | null | undefined },
  deps: DemoDeps,
): Promise<CommandResult<{ demo: PlatformDemo; token: string }>> {
  const found = await manageable(ctx, id, deps);
  if (!found.ok) return found;
  const demo = found.value;
  const { customer } = demo;
  if (customer === null) return SELF_SERVICE_ONLY;
  const now = deps.clock.now();
  if (isDemoExpired(demo, now)) {
    return appError('validation_failed', 'This demo has ended. Extend it first.');
  }
  const target = mailTarget(input.email, deps);
  if (target && 'code' in target) return appError(target.code, target.message);
  const issued = deps.tokens.issue('role');
  const next: Demo = {
    ...demo,
    customerEmail: target?.to ?? demo.customerEmail,
    revision: demo.revision + 1,
  };
  const revoked = await deps.demos.renewDemoLink({
    prev: demo,
    next,
    tokenHash: issued.hash,
    at: now,
    audit: auditOf(
      ctx,
      demo,
      'demo.link',
      { customer: demo.customer, mailed: target !== null },
      deps,
    ),
    email: target
      ? demoMail({ ...next, customer }, target.to, issued.token, target.publicUrl, deps)
      : null,
  });
  if (!revoked) return conflict();
  await deps.demos.putDemoShares(shareRecords(next, issued.token, deps));
  for (const grantId of revoked) {
    await publish({ type: 'access.revoked', grantId, occurredAt: now }, deps);
  }
  return ok({ demo: toPlatformDemo(next), token: issued.token });
}

/** Stop a demo now: the link and every screen end, and the Event goes to the clean-up. */
export async function withdrawDemo(
  ctx: StaffContext,
  id: string,
  deps: DemoDeps,
): Promise<CommandResult<null>> {
  const found = await manageable(ctx, id, deps);
  if (!found.ok) return found;
  const demo = found.value;
  const now = deps.clock.now();
  const audit = auditOf(ctx, demo, 'demo.withdraw', { customer: demo.customer }, deps);
  const effect = await deps.demos.withdrawDemo(demo, now, audit);
  if (effect) await publish({ type: 'scopes.deleted', effect, occurredAt: now }, deps);
  return ok(null);
}

// --- Visitor -----------------------------------------------------------------------------------

/** The demo a link secret opens. Only the demo's own link counts, never another role link. */
async function demoOf(
  token: string | undefined,
  deps: DemoDeps,
  eventId?: string,
): Promise<{ demo: Demo; actor: Actor; token: string } | null> {
  const principal = token ? await authenticateToken(token, 'role', deps) : null;
  if (!token || !principal?.grant.eventId) return null;
  if (eventId !== undefined && principal.grant.eventId !== eventId) return null;
  const demo = await deps.demos.findDemoByEvent(principal.grant.eventId);
  if (demo?.grantId !== principal.grant.id) return null;
  if (isDemoExpired(demo, deps.clock.now())) return null;
  return { demo, actor: principal.actor, token };
}

async function publish(event: ApplicationEvent, deps: DemoDeps): Promise<void> {
  try {
    await deps.events.publish(event);
  } catch (error) {
    deps.onPublishError?.(error);
  }
}

/**
 * Put every template Show back in place. A Show the visitor took out of the Event is left alone
 * and replaced by a new one, so nothing outside the demo Event is ever written.
 */
async function claimRestart(
  demo: Demo,
  now: EpochMs,
  deps: DemoDeps,
): Promise<{ demo: Demo; built: BuiltDemo; missing: ReadonlySet<string> } | null> {
  const missing = new Set<string>();
  for (const { key } of LICHTSPOOR.shows) {
    const id = demo.ids[demoShowPrefix(key)];
    const show = id ? await deps.shows.getShow(ShowId(id)) : null;
    if (show?.eventId !== demo.eventId) missing.add(key);
  }
  const ids = Object.fromEntries(
    Object.entries(demo.ids).filter(
      ([key]) =>
        ![...missing].some((m) => {
          const prefix = demoShowPrefix(m);
          return key === prefix || key.startsWith(`${prefix}/`);
        }),
    ),
  );
  const dayStartsAt = demoDayStart(now);
  const built = buildDemo(demo.eventId, dayStartsAt, now, idsFrom(ids, deps), demo.language);
  const next: Demo = {
    ...demo,
    ids,
    dayStartsAt,
    openedAt: demo.openedAt ?? now,
    lastOpenedAt: now,
    revision: demo.revision + 1,
  };
  return (await deps.demos.saveDemo(demo, next)) ? { demo: next, built, missing } : null;
}

const conflict = () =>
  appError('revision_conflict', 'The demo is being changed right now. Try again.');

/** Plan the day around now and put the whole Event back to its start (in place). */
async function restart(
  demo: Demo,
  actor: Actor,
  token: string,
  deps: DemoDeps,
): Promise<CommandResult<Demo>> {
  const now = deps.clock.now();
  const claimed = await claimRestart(demo, now, deps);
  // Someone else restarted it a moment ago: that restart is as good as this one.
  if (!claimed) return ok((await deps.demos.findDemoByEvent(demo.eventId)) ?? demo);
  const { built, missing, demo: next } = claimed;

  for (const { key, show: fresh } of built.shows) {
    if (missing.has(key)) {
      await deps.shows.createShow(newShow(fresh, demo.expiresAt, now), fresh, []);
      continue;
    }
    let saved = false;
    for (let i = 0; i < SAVE_ATTEMPTS && !saved; i++) {
      const prev = await deps.state.loadShowAggregate(fresh.showId);
      if (!prev) return appError('not_found', GONE);
      saved = (await deps.state.saveShowAggregate(prev, restartShow(prev, fresh, now))).ok;
    }
    if (!saved) return conflict();
  }

  let left: readonly ShowId[] = [];
  let saved = false;
  for (let i = 0; i < SAVE_ATTEMPTS && !saved; i++) {
    const prev = await deps.eventStore.loadEvent(demo.eventId);
    if (!prev) return appError('not_found', GONE);
    const target = restartEvent(prev, built.event);
    left = prev.shows
      .map((p) => p.showId)
      .filter((id) => !target.shows.some((p) => p.showId === id));
    const result = await deps.eventStore.saveEvent(prev, target, [
      {
        id: deps.ids.uuid(),
        showId: null,
        eventId: demo.eventId,
        actor: { kind: actor.kind, id: actor.id },
        at: now,
        action: 'demo.restart',
        resource: { kind: 'event', id: demo.eventId },
        details: { dayStartsAt: next.dayStartsAt },
      },
    ]);
    saved = result.ok;
  }
  if (!saved) return conflict();
  await deps.demos.putDemoShares(shareRecords(next, token, deps));

  for (const { show } of built.shows) {
    const current = await deps.state.loadShowAggregate(show.showId);
    if (!current) continue;
    await publish(
      {
        type: 'show.changed',
        commandId: deps.ids.uuid(),
        commandType: 'demo.restart',
        showId: show.showId,
        show: current,
        occurredAt: now,
      },
      deps,
    );
  }
  await publish(
    {
      type: 'event.changed',
      eventId: demo.eventId,
      showIds: [...built.shows.map((s) => s.show.showId), ...left],
      occurredAt: now,
    },
    deps,
  );
  return ok(next);
}

export interface OpenedDemo {
  readonly eventId: EventId;
  readonly expiresAt: EpochMs;
}

/** Follow a demo link. The first opening, and one after 48 hours, plans the day around now. */
export async function openDemo(token: string, deps: DemoDeps): Promise<CommandResult<OpenedDemo>> {
  const found = await demoOf(token, deps);
  if (!found) return appError('expired', GONE);
  const { demo, actor } = found;
  if (!(await deps.eventStore.loadEvent(demo.eventId))) return appError('expired', GONE);
  if (isDemoResetDue(demo, deps.clock.now())) {
    const restarted = await restart(demo, actor, token, deps);
    if (!restarted.ok) return restarted;
  } else {
    await deps.demos.touchDemo(demo.id, deps.clock.now());
  }
  return ok({ eventId: demo.eventId, expiresAt: demo.expiresAt });
}

const stateOf = (demo: Demo, event: EventAggregate, token: string, deps: DemoDeps): DemoState => ({
  eventId: demo.eventId,
  name: event.event.name,
  customer: demo.customer,
  language: demo.language,
  expiresAt: demo.expiresAt,
  dayStartsAt: demo.dayStartsAt,
  dayEndsAt: demo.dayStartsAt + DEMO_DAY_MS,
  timeZone: event.event.timeZone,
  mainShowId: demo.ids[demoShowPrefix(LICHTSPOOR.mainShow)] ?? '',
  boards: BOARDS.filter(({ show }) => show === null || show === LICHTSPOOR.mainShow).map(
    ({ show, board }) => ({
      key: board.key,
      name: board.name,
      token: shareToken(token, demoBoardKey(show, board.key), deps).token,
    }),
  ),
});

/**
 * A demo that a visitor starts from the homepage: no account, no address, once 48 hours. The
 * secret only goes into this browser's cookie. The caller limits how many one client starts.
 */
export async function startSelfServiceDemo(
  language: DemoLanguage,
  deps: DemoDeps,
  allowClient: () => boolean,
): Promise<CommandResult<OpenedDemo & { readonly token: string }>> {
  if (!canStartDemo(await deps.settings.loadSettings())) {
    return appError('creation_paused', 'Starting a demo is paused right now');
  }
  const now = deps.clock.now();
  if ((await deps.demos.countSelfServiceDemos(now)) >= SELF_SERVICE_DEMO_LIMIT) {
    return appError('rate_limited', 'All demos are in use right now. Try again later.');
  }
  if (!allowClient()) {
    return appError('rate_limited', 'You started several demos today. Try again tomorrow.');
  }
  const issued = deps.tokens.issue('role');
  const stored = await storeDemo(
    {
      customer: null,
      customerEmail: null,
      language,
      createdBy: 'self-service',
      ttlMs: SELF_SERVICE_DEMO_TTL_MS,
      openedAt: now,
      issued,
    },
    (d) => ({
      audit: platformAuditRecord(
        deps,
        { id: null, email: 'system:self-service' },
        'demo.self_service',
        { kind: 'event', id: d.eventId },
        { expiresAt: d.expiresAt },
      ),
      email: null,
    }),
    deps,
  );
  if (!stored.ok) return stored;
  const { eventId, expiresAt } = stored.value;
  return ok({ eventId, expiresAt, token: issued.token });
}

/** The self-service demo this browser already has, if it still works. */
export async function resumeSelfServiceDemo(
  tokens: readonly string[],
  deps: DemoDeps,
): Promise<OpenedDemo | null> {
  for (const token of tokens) {
    const found = await demoOf(token, deps);
    if (found?.demo.customer !== null) continue;
    if (!(await deps.eventStore.loadEvent(found.demo.eventId))) continue;
    await deps.demos.touchDemo(found.demo.id, deps.clock.now());
    return { eventId: found.demo.eventId, expiresAt: found.demo.expiresAt };
  }
  return null;
}

/** The demo page: what there is to open, with the Board links of this demo. */
export async function getDemoState(
  eventId: string,
  token: string | undefined,
  deps: DemoDeps,
): Promise<CommandResult<DemoState>> {
  const found = await demoOf(token, deps, eventId);
  const event = found ? await deps.eventStore.loadEvent(found.demo.eventId) : null;
  if (!found || !event) return appError('not_found', GONE);
  return ok(stateOf(found.demo, event, found.token, deps));
}

/** "Start the day again": everything back to the start, planned around now. */
export async function restartDemo(
  eventId: string,
  token: string | undefined,
  deps: DemoDeps,
): Promise<CommandResult<DemoState>> {
  const found = await demoOf(token, deps, eventId);
  if (!found) return appError('not_found', GONE);
  const resource = { kind: 'event' as const, id: eventId };
  if (!(await deps.authorizer.can(found.actor, 'event.manage', resource))) {
    return appError('forbidden', 'Not permitted to restart this demo');
  }
  const restarted = await restart(found.demo, found.actor, found.token, deps);
  if (!restarted.ok) return restarted;
  return getDemoState(eventId, token, deps);
}

/**
 * The demo as the beginning of a real Event (step 4): a new anonymous Event for this browser,
 * with everything as it is in the demo now, clean and on another day. The demo itself does not
 * change, and nothing connects the two afterwards.
 */
export async function ownEventOfDemo(
  eventId: string,
  token: string | undefined,
  input: OwnEventRequest,
  signedIn: boolean,
  deps: DemoDeps,
): Promise<CommandResult<{ readonly eventId: EventId; readonly ownerToken: string }>> {
  const found = await demoOf(token, deps, eventId);
  const source = found ? await loadEventView(eventId, deps) : null;
  if (!found || !source) return appError('not_found', GONE);
  const resource = { kind: 'event' as const, id: eventId };
  if (!(await deps.authorizer.can(found.actor, 'event.manage', resource))) {
    return appError('forbidden', 'Not permitted to copy this demo');
  }
  const allowed = await guardShowCreation(signedIn, deps);
  if (!allowed.ok) return allowed;

  const now = deps.clock.now();
  const ownId = EventId(deps.ids.uuid());
  const base = createEventAggregate(
    ownId,
    {
      name: input.name,
      description: null,
      startsAt: input.startsAt,
      endsAt: null,
      timeZone: input.timeZone,
    },
    now,
  );
  if (!base.ok) return appError('validation_failed', base.error.reason);
  const own = ownEventFromDemo(source.agg, source.shows, {
    event: base.value,
    dayStartsAt: found.demo.dayStartsAt,
    startsAt: input.startsAt,
    newId: () => deps.ids.uuid(),
    now,
  });
  // Same order as a demo: Rooms, Shows, then placement and Event Boards.
  const owner = newGrant(deps, 'anonymous_event_owner', { showId: null, eventId: ownId }, null);
  const empty: EventAggregate = { ...own.event, shows: [], boards: [] };
  await deps.eventStore.createEvent(empty, [owner.record]);
  for (const show of own.shows) {
    await deps.shows.createShow(newShow(show, now + ANONYMOUS_SHOW_TTL_MS, now), show, []);
  }
  const placed = await deps.eventStore.saveEvent(empty, commitEvent(own.event, now), [
    {
      id: deps.ids.uuid(),
      showId: null,
      eventId: ownId,
      actor: { kind: found.actor.kind, id: found.actor.id },
      at: now,
      action: 'event.create_from_demo',
      resource: { kind: 'event', id: ownId },
      details: { name: own.event.event.name },
    },
  ]);
  if (!placed.ok) return placed;
  return ok({ eventId: ownId, ownerToken: owner.token });
}
