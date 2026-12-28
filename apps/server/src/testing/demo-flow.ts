import { createDemo, type StaffContext } from '@klockr/application';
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

/**
 * The whole life of a demo through the public API, against any persistence: open it later than
 * it was made, look at the Boards, change and break things as the visitor, start the day again.
 */
export async function runDemoFlow(server: Server, clock: ManualClock): Promise<void> {
  const { app, services } = server;
  // The audit trail refers to a real Account.
  const staff = await services.staff.ensureAccount({
    id: AccountId(randomUUID()),
    email: `demo-staff-${randomUUID()}@klockr.example`,
    displayName: null,
    createdAt: clock.now(),
    lastLoginAt: null,
  });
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
