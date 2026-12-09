import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ApiServer } from './server';

/**
 * M7 accessibility and readability (docs/UI_REQUIREMENTS.md, docs/TEST_STRATEGY.md): automated
 * WCAG 2.1 A/AA checks (axe-core) on the main surfaces, in their real dark theme. Automated
 * checks find a subset of problems; keyboard and distance legibility are checked separately.
 */
const server = new ApiServer();
test.beforeAll(async () => {
  await server.start();
});
test.afterAll(async () => {
  await server.stop();
});

async function expectAccessible(page: Page, name: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const violations = results.violations.map((v) => ({
    page: name,
    rule: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.slice(0, 5).map((n) => ({
      target: n.target.join(' '),
      ...(v.id === 'color-contrast' ? { contrast: n.any[0]?.data as unknown } : {}),
    })),
  }));
  expect.soft(violations, `${name}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
}

test('M7 a11y: start, Operator, Master, Boards, Speaker Board, sign-in, Event, Device', async ({
  page,
  browser,
}) => {
  await page.goto('/');
  await expectAccessible(page, 'start');

  await page.getByLabel('Duration (mm:ss)').fill('05:00');
  await page.getByRole('button', { name: 'Create Quick Timer' }).click();
  await expect(page).toHaveURL(/\/show\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('connection-status')).toHaveText('LIVE');
  const showUrl = page.url();
  const boardUrl = await page.getByTestId('board-link').inputValue();
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByTestId('timer-status')).toHaveText('RUNNING');
  await expectAccessible(page, 'operator');

  await page.goto(`${showUrl}/master`);
  await expect(page.getByRole('main')).toBeVisible();
  await expectAccessible(page, 'master');

  await page.goto(`${showUrl}/boards`);
  await expect(page.getByRole('main')).toBeVisible();
  await expectAccessible(page, 'boards');

  const display = await browser.newContext();
  const board = await display.newPage();
  await board.goto(boardUrl);
  await expect(board.getByTestId('board-timer')).toHaveAttribute('data-status', 'running');
  await expectAccessible(board, 'speaker board');
  await display.close();

  await page.goto('/login');
  await expectAccessible(page, 'sign-in');

  await page.goto('/event/new');
  await expectAccessible(page, 'new event');

  await page.getByLabel('Event name').fill('A11y Congress');
  await page.getByRole('button', { name: 'Create Event' }).click();
  await expect(page).toHaveURL(/\/event\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('connection-status')).toHaveText('LIVE');
  await page.getByLabel('New Room name').fill('Main Stage');
  await page.getByRole('button', { name: '+ Room' }).click();
  await expect(page.getByText('Main Stage').first()).toBeVisible();
  await expectAccessible(page, 'event dashboard');

  const device = await browser.newContext();
  const devicePage = await device.newPage();
  await devicePage.goto('/device');
  await expect(devicePage.getByRole('main')).toBeVisible();
  await expectAccessible(devicePage, 'device pairing');
  await device.close();
});

test('M7 security headers: pages refuse framing, read-only Board links may be embedded', async ({
  request,
}) => {
  const home = await request.get('/');
  const csp = home.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("object-src 'none'");
  expect(home.headers()['x-frame-options']).toBe('DENY');
  expect(home.headers()['x-content-type-options']).toBe('nosniff');

  const board = await request.get('/b/klb_not-a-real-token-at-all');
  expect(board.headers()['content-security-policy']).toContain('frame-ancestors *');
  expect(board.headers()['x-frame-options']).toBeUndefined();
  expect(board.headers()['referrer-policy']).toBe('no-referrer');

  const api = await request.get('/api/v1/shows/00000000-0000-4000-8000-000000000000/state');
  expect(api.headers()['cache-control']).toBe('no-store');
});
