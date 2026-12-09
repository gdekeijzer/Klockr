import { mkdirSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Visual reference run (not part of CI E2E): seeds a realistic Event/Show through the public
 * API and captures the main surfaces. Used for the GUI/brand pass comparison
 * (docs/design/screenshots/) and to refresh the real product renders on the landing page
 * (apps/web/public/product/). Run against a local dev stack (`pnpm dev` + database):
 *
 *   pnpm --filter @klockr/web exec playwright test -c playwright.visual.config.ts
 *
 * Names below are fictional demo content.
 */
const out = process.env.KLOCKR_SCREENSHOT_DIR ?? '../../docs/design/screenshots';
const productOut = process.env.KLOCKR_PRODUCT_DIR ?? 'public/product';
const MIN = 60_000;

type Json = Record<string, unknown>;

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`missing ${what}`);
  return value;
}
interface Item {
  id: string;
  title: string;
}
interface Queue {
  id: string;
  isPrimary: boolean;
  items: Item[];
}
interface ShowState {
  show: { primaryQueueId: string };
  queues: Queue[];
  boards: { id: string; preset: string }[];
}

async function api<T>(req: APIRequestContext, path: string, body?: Json): Promise<T> {
  const res = body
    ? await req.post(`/api/v1${path}`, { data: body })
    : await req.get(`/api/v1${path}`);
  if (!res.ok()) throw new Error(`${path}: ${String(res.status())} ${await res.text()}`);
  return (await res.json()) as T;
}

function command(req: APIRequestContext, showId: string, type: string, payload: Json) {
  const commandId = crypto.randomUUID();
  return api<{ state: ShowState; createdId: string | null }>(req, `/shows/${showId}/commands`, {
    commandId,
    idempotencyKey: commandId,
    type,
    payload,
  });
}

function eventCommand(req: APIRequestContext, eventId: string, type: string, payload: Json) {
  const commandId = crypto.randomUUID();
  return api<{ createdId: string | null }>(req, `/events/${eventId}/commands`, {
    commandId,
    idempotencyKey: commandId,
    type,
    payload,
  });
}

/** Fill a Show's primary Queue with a rundown; returns the item ids in order. */
async function rundown(
  req: APIRequestContext,
  showId: string,
  startAt: number,
  items: readonly { title: string; subtitle?: string; minutes: number; notes?: string }[],
): Promise<string[]> {
  const state = await api<ShowState>(req, `/shows/${showId}/state`);
  const primary = must(
    state.queues.find((q) => q.isPrimary),
    'primary queue',
  );
  const ids: string[] = [];
  let at = startAt;
  for (const [i, it] of items.entries()) {
    let id: string;
    const existing = primary.items[i];
    if (i === 0 && existing) {
      id = existing.id;
      await command(req, showId, 'item.update', {
        queueItemId: id,
        patch: { title: it.title, subtitle: it.subtitle ?? null, notes: it.notes ?? null },
      });
      await command(req, showId, 'timer.configure', {
        queueItemId: id,
        mode: 'countdown',
        durationMs: it.minutes * MIN,
      });
    } else {
      const res = await command(req, showId, 'item.add', {
        title: it.title,
        subtitle: it.subtitle ?? null,
        notes: it.notes ?? null,
        durationMs: it.minutes * MIN,
      });
      id = must(res.createdId, 'created item');
    }
    await command(req, showId, 'item.setSchedule', { queueItemId: id, plannedStartAt: at });
    ids.push(id);
    at += it.minutes * MIN;
  }
  return ids;
}

async function shot(page: Page, name: string, product = false) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/${name}.png` });
  if (product) await productShot(page, name);
}

/** Landing-page product render (JPEG keeps the shipped assets small). */
function productShot(page: Page, name: string) {
  return page.screenshot({ path: `${productOut}/${name}.jpg`, type: 'jpeg', quality: 86 });
}

test('visual reference screenshots', async ({ page, browser }) => {
  test.setTimeout(180_000);
  mkdirSync(out, { recursive: true });
  mkdirSync(productOut, { recursive: true });
  const req = page.request;
  const timeZone = 'Europe/Amsterdam';
  const now = Date.now();
  const t0 = Math.floor((now - 32 * MIN) / (5 * MIN)) * 5 * MIN;

  // Event with three Rooms and a Show per Room.
  const { eventId } = await api<{ eventId: string }>(req, '/events', {
    name: 'Northwind Live 2027',
    timeZone,
    startsAt: t0,
    endsAt: t0 + 9 * 60 * MIN,
  });
  const roomIds: string[] = [];
  for (const name of ['Main Stage', 'Room B', 'Room C']) {
    roomIds.push(
      must((await eventCommand(req, eventId, 'room.create', { name })).createdId, 'room'),
    );
  }
  const plenary = await api<{ showId: string }>(req, `/events/${eventId}/shows`, {
    title: 'Day 1 — Plenary',
    roomId: roomIds[0],
  });
  const workshops = await api<{ showId: string }>(req, `/events/${eventId}/shows`, {
    title: 'Workshops',
    roomId: roomIds[1],
  });
  await api(req, `/events/${eventId}/shows`, { title: 'Roundtables', roomId: roomIds[2] });

  const showId = plenary.showId;
  await command(req, showId, 'show.setSchedule', {
    timeZone,
    scheduleDate: new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(t0)),
  });
  const ids = await rundown(req, showId, t0, [
    { title: 'Doors & walk-in', minutes: 10 },
    { title: 'Opening & Welcome', subtitle: 'Host', minutes: 10 },
    {
      title: 'Keynote — Building calm shows',
      subtitle: 'Main speaker',
      minutes: 45,
      notes: 'Clicker on lectern. Q&A handled by host.',
    },
    { title: 'Panel — Live production at scale', subtitle: '4 panellists', minutes: 40 },
    { title: 'Coffee break', minutes: 20 },
    { title: 'Product demo', minutes: 25 },
    { title: 'Closing remarks', minutes: 10 },
  ]);
  // A second Queue for audio cues, linked to the keynote.
  const audio = await command(req, showId, 'queue.create', { name: 'Audio', discipline: 'Audio' });
  const audioQueueId = must(audio.createdId, 'audio queue');
  for (const title of ['Walk-in playlist', 'Headset live', 'Panel mics 1–4', 'Break music']) {
    await command(req, showId, 'item.add', { title, durationMs: 5 * MIN, queueId: audioQueueId });
  }
  const audioState = await api<ShowState>(req, `/shows/${showId}/state`);
  const audioItems = must(
    audioState.queues.find((q) => q.id === audioQueueId),
    'audio',
  ).items;
  await command(req, showId, 'relation.create', {
    sourceItemId: ids[2],
    targetItemId: must(audioItems[1], 'audio item').id,
    offsetMs: -MIN,
    preserveOffset: true,
  });
  await command(req, showId, 'queue.create', { name: 'Video', discipline: 'Video' });

  // Live: first two items done, keynote running at ~23:15 remaining.
  await command(req, showId, 'queue.setCurrent', { queueItemId: ids[0] });
  await command(req, showId, 'item.end', { queueItemId: ids[0], next: true });
  await command(req, showId, 'item.end', { queueItemId: ids[1], next: true });
  await command(req, showId, 'timer.start', { queueItemId: ids[2] });
  await command(req, showId, 'timer.adjust', {
    queueItemId: ids[2],
    deltaMs: -(21 * MIN + 45_000),
  });
  // Workshops running as well (Event dashboard shows two live rooms).
  const wsState = await api<ShowState>(req, `/shows/${workshops.showId}/state`);
  const wsItem = must(must(wsState.queues[0], 'ws queue').items[0], 'ws item').id;
  await command(req, workshops.showId, 'item.update', {
    queueItemId: wsItem,
    patch: { title: 'Hands-on: stage cues' },
  });
  await command(req, workshops.showId, 'timer.start', { queueItemId: wsItem });

  const share = await api<{ boardShareToken: string }>(req, `/shows/${showId}/board-shares`, {});
  const boardUrl = `/b/${share.boardShareToken}`;

  // Operator (running) — also the landing page product render.
  await page.goto(`/show/${showId}`);
  await expect(page.getByTestId('connection-status')).toHaveText('LIVE');
  await shot(page, 'operator-running', true);

  // Master (Timeline).
  await page.goto(`/show/${showId}/master`);
  await expect(page.getByRole('main')).toBeVisible();
  await page.waitForTimeout(800);
  await shot(page, 'master-list');
  await page.getByRole('button', { name: 'Timeline' }).click();
  await page.waitForTimeout(600);
  await shot(page, 'master-timeline', true);

  // Event dashboard and Devices (management).
  await page.goto(`/event/${eventId}`);
  await expect(page.getByTestId('connection-status')).toHaveText('LIVE');
  await shot(page, 'event-dashboard', true);
  await page.goto(`/event/${eventId}/devices`);
  await page.waitForTimeout(600);
  await shot(page, 'event-devices');
  await page.goto(`/show/${showId}/boards`);
  await page.waitForTimeout(800);
  await shot(page, 'show-boards');

  // Boards: normal, warning, overtime, paused, message. Display context = no cookies.
  const display = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const board = await display.newPage();
  await board.goto(boardUrl);
  await expect(board.getByTestId('board-timer')).toHaveAttribute('data-status', 'running');
  await board.waitForTimeout(600);
  await board.screenshot({ path: `${out}/board-normal.png` });
  await productShot(board, 'board-normal');

  await command(req, showId, 'timer.adjust', { queueItemId: ids[2], deltaMs: -(18 * MIN) });
  await board.waitForTimeout(1200);
  await board.screenshot({ path: `${out}/board-warning.png` });
  await productShot(board, 'board-warning');
  await page.goto(`/show/${showId}`);
  await shot(page, 'operator-warning', true);

  await command(req, showId, 'timer.adjust', { queueItemId: ids[2], deltaMs: -(7 * MIN) });
  await board.waitForTimeout(1200);
  await board.screenshot({ path: `${out}/board-overtime.png` });
  await productShot(board, 'board-overtime');
  await page.waitForTimeout(800);
  await shot(page, 'operator-overtime');

  await command(req, showId, 'timer.pause', { queueItemId: ids[2] });
  await board.waitForTimeout(1000);
  await board.screenshot({ path: `${out}/board-paused.png` });
  await command(req, showId, 'message.send', {
    text: 'WRAP UP',
    audiences: ['stage'],
    priority: 'urgent',
  });
  await board.waitForTimeout(1000);
  await board.screenshot({ path: `${out}/board-message.png` });
  await display.close();

  // Sign-in, then the landing page (after the product renders above were refreshed).
  await page.goto('/login');
  await shot(page, 'login');
  await page.goto('/');
  await page.waitForTimeout(600);
  await shot(page, 'landing-desktop');
  await page.screenshot({ path: `${out}/landing-desktop-full.png`, fullPage: true });
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const m = await mobile.newPage();
  await m.goto('/');
  await m.waitForTimeout(500);
  await m.screenshot({ path: `${out}/landing-mobile.png` });
  await m.screenshot({ path: `${out}/landing-mobile-full.png`, fullPage: true });
  await mobile.close();
});
