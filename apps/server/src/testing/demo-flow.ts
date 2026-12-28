import {
  createDemo,
  extendDemo,
  listDemos,
  renewDemoLink,
  withdrawDemo,
  type StaffContext,
} from '@klockr/application';
import {
  boardStateSnapshotSchema,
  demoStateSchema,
  eventStateSnapshotSchema,
  openDemoResponseSchema,
  showStateSnapshotSchema,
} from '@klockr/contracts';
import { AccountId, type ManualClock } from '@klockr/domain';
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { nextEvent, type startTestServer } from './harness';

type Server = Awaited<ReturnType<typeof startTestServer>>;
const MIN = 60_000;

/** A staff member with an open platform session, for calling the use case directly. */
export function staffContext(
  now: number,
  role: 'admin' | 'support' = 'admin',
  accountId: string = randomUUID(),
): StaffContext {
  const id = AccountId(accountId);
  return {
    account: { id, email: 'staff@klockr.example' },
    staff: { accountId: id, role, status: 'active', totpEnrolledAt: now },
    session: { stepUpAt: now },
  } as unknown as StaffContext;
}

const cookies = (headers: string | string[] | undefined) =>
  [headers ?? []].flat().map((h) => h.split(';')[0]);

/** The audit trail refers to a real Account. */
const staffAccount = (server: Server, clock: ManualClock) =>
  server.services.staff.ensureAccount({
    id: AccountId(randomUUID()),
    email: `demo-staff-${randomUUID()}@klockr.example`,
    displayName: null,
    createdAt: clock.now(),
    lastLoginAt: null,
  });

/**
 * Step 2, against any persistence: mail the link, replace it, begin again after 48 hours,
 * extend and withdraw.
 */
export async function runDemoOffer(
  server: Server,
  clock: ManualClock,
  mailsTo: (address: string) => Promise<readonly string[]>,
): Promise<void> {
  const { app, services } = server;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const staff = await staffAccount(server, clock);
  const as = () => staffContext(clock.now(), 'admin', staff.id);
  const to = `techniek-${randomUUID()}@dekade.example`;
  const made = await createDemo(as(), { customer: 'Theater De Kade', email: ` ${to} ` }, services);
  if (!made.ok) throw new Error(made.error.message);
  const { demo } = made.value;
  expect(demo.customerEmail).toBe(to);
  const [mail] = await mailsTo(to);
  expect(mail).toContain(`/demo#token=${made.value.token}`);
  expect(mail).toContain('Theater De Kade');

  const open = async (token: string) => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/demos/open', payload: { token } });
    return {
      status: res.statusCode,
      cookie: cookies(res.headers['set-cookie']).join('; '),
    };
  };
  const stateWith = async (cookie: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/demos/${demo.eventId}`,
      headers: { cookie },
    });
    return res.statusCode === 200 ? demoStateSchema.parse(res.json()) : null;
  };
  const boardStatus = async (token: string | undefined) =>
    (
      await app.inject({
        method: 'GET',
        url: '/api/v1/board/state',
        headers: { authorization: `Bearer ${token ?? ''}` },
      })
    ).statusCode;

  const first = await open(made.value.token);
  expect(first.status).toBe(200);
  const oldState = await stateWith(first.cookie);
  expect(await boardStatus(oldState?.boards[0]?.token)).toBe(200);

  // A new link: everything of the previous one ends, open screens included.
  const screen = server.connect(
    { role: 'operator', showId: oldState?.mainShowId ?? '' },
    first.cookie,
  );
  await nextEvent(screen, 'show.snapshot');
  const cut = nextEvent(screen, 'access.revoked');
  const renewed = await renewDemoLink(as(), demo.id, { email: to }, services);
  if (!renewed.ok) throw new Error(renewed.error.message);
  await cut;
  expect(await mailsTo(to)).toHaveLength(2);
  expect((await open(made.value.token)).status).toBe(410);
  expect(await stateWith(first.cookie)).toBeNull();
  expect(await boardStatus(oldState?.boards[0]?.token)).toBe(401);
  const second = await open(renewed.value.token);
  const state = await stateWith(second.cookie);
  expect(state?.dayStartsAt).toBe(oldState?.dayStartsAt);
  expect(state?.boards).toHaveLength(5);
  for (const b of state?.boards ?? []) expect(await boardStatus(b.token)).toBe(200);

  // 48 hours: looking does nothing, opening the link begins again.
  clock.advance(47 * HOUR);
  await open(renewed.value.token);
  expect((await stateWith(second.cookie))?.dayStartsAt).toBe(oldState?.dayStartsAt);
  clock.advance(2 * HOUR);
  expect((await stateWith(second.cookie))?.dayStartsAt).toBe(oldState?.dayStartsAt);
  await open(renewed.value.token);
  const fresh = await stateWith(second.cookie);
  expect(fresh?.dayStartsAt).toBeGreaterThan((oldState?.dayStartsAt ?? 0) + 2 * DAY - 10 * MIN);
  expect(fresh?.boards).toEqual(state?.boards);

  // After the end the same link works again once staff extends the demo.
  clock.advance(13 * DAY);
  expect((await open(renewed.value.token)).status).toBe(410);
  expect(await renewDemoLink(as(), demo.id, {}, services)).toMatchObject({ ok: false });
  const extended = await extendDemo(as(), demo.id, services);
  expect(extended).toMatchObject({
    ok: true,
    value: { demo: { expiresAt: clock.now() + 14 * DAY } },
  });
  const third = await open(renewed.value.token);
  expect(third.status).toBe(200);
  expect(await boardStatus(state?.boards[4]?.token)).toBe(200);

  // Withdrawn: link, page, Boards and open screens end, and it leaves the list.
  const last = server.connect({ role: 'board', boardShareToken: state?.boards[0]?.token ?? '' });
  await nextEvent(last, 'board.snapshot');
  const ended = nextEvent(last, 'access.revoked');
  expect(await withdrawDemo(as(), demo.id, services)).toMatchObject({ ok: true });
  await ended;
  expect((await open(renewed.value.token)).status).toBe(410);
  expect(await stateWith(third.cookie)).toBeNull();
  expect(await boardStatus(state?.boards[4]?.token)).toBe(401);
  const left = await listDemos(as(), services);
  expect(left.ok && left.value.demos.map((d) => d.id)).not.toContain(demo.id);
  expect(await extendDemo(as(), demo.id, services)).toMatchObject({
    ok: false,
    error: { code: 'not_found' },
  });
}

/** Step 3, against any persistence: a visitor starts a demo, comes back to it, and it ends. */
export async function runSelfServiceDemo(server: Server, clock: ManualClock): Promise<string> {
  const { app, services } = server;
  const HOUR = 60 * MIN;
  const start = async (cookie = '') => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/demos', headers: { cookie } });
    return {
      status: res.statusCode,
      body: res.json<{ eventId: string }>(),
      cookie: cookies(res.headers['set-cookie']).join('; '),
    };
  };
  const before = await services.demos.countSelfServiceDemos(clock.now());
  const first = await start();
  expect(first.status).toBe(201);
  expect(await services.demos.countSelfServiceDemos(clock.now())).toBe(before + 1);
  const page = () =>
    app.inject({
      method: 'GET',
      url: `/api/v1/demos/${first.body.eventId}`,
      headers: { cookie: first.cookie },
    });
  const state = demoStateSchema.parse((await page()).json());
  expect(state).toMatchObject({ customer: null, expiresAt: clock.now() + 48 * HOUR });
  // Already under way, and complete.
  expect(Math.abs(clock.now() - state.dayStartsAt - 72 * MIN)).toBeLessThanOrEqual(2.5 * MIN);
  expect(state.boards).toHaveLength(5);

  // Step 4: an own Event from the demo, with what the visitor changed, on another day.
  const startsAt = clock.now() + 30 * 24 * HOUR;
  const copy = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: `/api/v1/demos/${first.body.eventId}/own-event`,
      headers: { cookie },
      payload,
    });
  const wish = { name: 'Techniekdag', startsAt, timeZone: 'Europe/London' };
  expect((await copy('', wish)).statusCode).toBe(404);
  expect((await copy(first.cookie, { ...wish, timeZone: 'Mars/Base' })).statusCode).toBe(400);
  const made = await copy(first.cookie, wish);
  expect(made.statusCode).toBe(201);
  const ownId = made.json<{ eventId: string }>().eventId;
  const ownCookie = cookies(made.headers['set-cookie']).join('; ');
  const own = eventStateSnapshotSchema.parse(
    (
      await app.inject({
        method: 'GET',
        url: `/api/v1/events/${ownId}/state`,
        headers: { cookie: ownCookie },
      })
    ).json(),
  );
  expect(own.event).toMatchObject({ name: 'Techniekdag', startsAt, ownership: 'anonymous' });
  expect(own.rooms).toHaveLength(4);
  expect(own.shows).toHaveLength(4);
  expect(own.boards).toHaveLength(2);
  expect(own.shows.every((s) => s.current === null && s.runningTimers === 0)).toBe(true);
  expect(own.shows[0]?.agenda[0]?.plannedStart).toBe(startsAt);
  // Not a demo: the demo cookie does not open it, and it cannot be restarted.
  for (const cookie of [first.cookie, ownCookie]) {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/demos/${ownId}/restart`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  }
  // Its owner manages the Shows in it.
  const ownShow = await app.inject({
    method: 'GET',
    url: `/api/v1/shows/${own.shows[0]?.id ?? ''}/state`,
    headers: { cookie: ownCookie },
  });
  expect(ownShow.statusCode).toBe(200);

  // The same browser goes on with its demo; another one gets its own.
  clock.advance(HOUR);
  const again = await start(first.cookie);
  expect(again).toMatchObject({ status: 200, body: { eventId: first.body.eventId } });
  const other = await start();
  expect(other.body.eventId).not.toBe(first.body.eventId);

  // Staff sees it without a name, and can only withdraw it.
  const staff = await staffAccount(server, clock);
  const as = () => staffContext(clock.now(), 'admin', staff.id);
  const listed = async () => {
    const list = await listDemos(as(), services);
    return list.ok ? list.value.demos : [];
  };
  const row = (await listed()).find((d) => d.eventId === first.body.eventId);
  expect(row).toMatchObject({ customer: null, customerEmail: null });
  const second = (await listed()).find((d) => d.eventId === other.body.eventId);
  if (!row || !second) throw new Error('self-service demos not listed');
  for (const result of [
    await extendDemo(as(), row.id, services),
    await renewDemoLink(as(), row.id, {}, services),
  ]) {
    expect(result).toMatchObject({ ok: false, error: { code: 'validation_failed' } });
  }
  expect(await withdrawDemo(as(), second.id, services)).toMatchObject({ ok: true });
  expect(await services.demos.countSelfServiceDemos(clock.now())).toBe(before + 1);

  // After 48 hours it is over, and the same browser may start a new one.
  clock.advance(47 * HOUR + MIN);
  expect((await page()).statusCode).toBe(404);
  expect((await listed()).map((d) => d.id)).not.toContain(row.id);
  const fresh = await start(first.cookie);
  expect(fresh.status).toBe(201);
  expect(fresh.body.eventId).not.toBe(first.body.eventId);
  return first.body.eventId;
}

/**
 * The whole life of a demo through the public API, against any persistence: open it later than
 * it was made, look at the Boards, change and break things as the visitor, start the day again.
 */
export async function runDemoFlow(server: Server, clock: ManualClock): Promise<void> {
  const { app, services } = server;
  const staff = await staffAccount(server, clock);
  const made = await createDemo(
    staffContext(clock.now(), 'admin', staff.id),
    { customer: 'Theater De Kade' },
    services,
  );
  if (!made.ok) throw new Error(made.error.message);
  const { token, demo } = made.value;

  // Opened two days later: the day is planned around the opening, not around the making.
  clock.advance(2 * 24 * 60 * MIN);
  const opened = await app.inject({
    method: 'POST',
    url: '/api/v1/demos/open',
    payload: { token },
  });
  expect(opened.statusCode).toBe(200);
  const { eventId } = openDemoResponseSchema.parse(opened.json());
  expect(eventId).toBe(demo.eventId);
  const cookie = cookies(opened.headers['set-cookie']).join('; ');

  const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
    const res = await app.inject({
      method,
      url,
      headers: { cookie },
      ...(payload ? { payload } : {}),
    });
    return { status: res.statusCode, body: res.json<unknown>() };
  };
  const board = async (boardToken: string) => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/board/state',
      headers: { authorization: `Bearer ${boardToken}` },
    });
    return { status: res.statusCode, body: res.json<unknown>() };
  };

  const state = demoStateSchema.parse((await call('GET', `/api/v1/demos/${eventId}`)).body);
  expect(state.boards.map((b) => b.key)).toEqual([
    'speaker',
    'foh',
    'backstage',
    'room-sign',
    'hall',
  ]);
  expect(Math.abs(clock.now() - state.dayStartsAt - 72 * MIN)).toBeLessThanOrEqual(2.5 * MIN);
  for (const b of state.boards) {
    const seen = await board(b.token);
    expect(seen.status).toBe(200);
    expect(boardStateSnapshotSchema.parse(seen.body).queues.length).toBeGreaterThan(0);
  }
  const hall = boardStateSnapshotSchema.parse((await board(state.boards[4]?.token ?? '')).body);
  expect(hall.queues.map((q) => q.name)).toEqual([
    'Grote Zaal',
    'Kleine Zaal',
    'Werkplaats',
    'Foyer',
  ]);

  // Opening again changes nothing.
  clock.advance(5 * MIN);
  await app.inject({ method: 'POST', url: '/api/v1/demos/open', payload: { token } });
  expect(
    demoStateSchema.parse((await call('GET', `/api/v1/demos/${eventId}`)).body).dayStartsAt,
  ).toBe(state.dayStartsAt);

  // The visitor may run and change everything, but not hand out access.
  const showUrl = `/api/v1/shows/${state.mainShowId}`;
  const readShow = async () =>
    showStateSnapshotSchema.parse((await call('GET', `${showUrl}/state`)).body);
  const command = (url: string, type: string, payload: object) =>
    call('POST', `${url}/commands`, { commandId: services.ids.uuid(), type, payload });
  const before = await readShow();
  const program = before.queues[0];
  const [first, , keynote] = program?.items ?? [];
  if (!program || !first || !keynote) throw new Error('incomplete demo');
  expect((await command(showUrl, 'timer.stop', { queueItemId: keynote.id })).status).toBe(200);
  expect((await command(showUrl, 'item.delete', { queueItemId: first.id })).status).toBe(200);
  const speakerId = before.boards.find((b) => b.name === 'Sprekersbord')?.id;
  expect((await command(showUrl, 'board.delete', { boardId: speakerId })).status).toBe(200);
  expect((await board(state.boards[0]?.token ?? '')).status).not.toBe(200);
  expect(
    (await call('POST', `/api/v1/events/${eventId}/role-links`, { role: 'operator' })).status,
  ).toBe(403);

  // Two Shows leave the Event, and one of the visitor's own joins it.
  const eventUrl = `/api/v1/events/${eventId}`;
  const readEvent = async () =>
    eventStateSnapshotSchema.parse((await call('GET', `${eventUrl}/state`)).body);
  const detached = (await readEvent()).shows.find((s) => s.title === 'Workshops')?.id ?? '';
  expect((await command(eventUrl, 'show.detach', { showId: detached })).status).toBe(200);
  const own = await call('POST', `${eventUrl}/shows`, { title: 'Eigen show', roomId: null });
  expect(own.status).toBe(201);
  const ownId = (own.body as { showId: string }).showId;

  // Start the day again: everything is back, same ids, and open screens hear about it.
  clock.advance(26 * 60 * MIN);
  const live = server.connect({ role: 'operator', showId: state.mainShowId }, cookie);
  const connected = await nextEvent(live, 'show.snapshot');
  const pushed = nextEvent(live, 'show.state');
  const again = await call('POST', `/api/v1/demos/${eventId}/restart`);
  expect(again.status).toBe(200);
  const restarted = demoStateSchema.parse(again.body);
  expect(restarted.boards).toEqual(state.boards);
  expect(restarted.dayStartsAt).toBeGreaterThan(state.dayStartsAt);
  expect((await pushed).show.revision).toBeGreaterThan(connected.show.revision);

  const after = await readShow();
  expect(after.queues[0]?.items.map((i) => i.id)).toEqual(program.items.map((i) => i.id));
  expect(after.queues[0]?.currentItemId).toBe(keynote.id);
  expect(after.queues[0]?.items[2]?.timer?.status).toBe('running');
  for (const b of restarted.boards) expect((await board(b.token)).status).toBe(200);
  const event = await readEvent();
  expect(event.shows.map((s) => s.title)).toEqual([
    'Hoofdprogramma',
    'Korte sessies',
    'Workshops',
    'Foyerprogramma',
  ]);
  // The Show that was taken out was replaced, not touched; the visitor's own Show still exists.
  expect(event.shows.map((s) => s.id)).not.toContain(detached);
  expect(await services.shows.getShow(ownId as never)).toMatchObject({ eventId: null });
  expect(await services.shows.getShow(detached as never)).toMatchObject({ eventId: null });

  // After fourteen days the link, the page and the Boards stop working.
  clock.advance(14 * 24 * 60 * MIN);
  expect((await call('GET', `/api/v1/demos/${eventId}`)).status).toBe(404);
  expect((await board(state.boards[0]?.token ?? '')).status).toBe(401);
  const late = await app.inject({ method: 'POST', url: '/api/v1/demos/open', payload: { token } });
  expect(late.statusCode).not.toBe(200);
}
