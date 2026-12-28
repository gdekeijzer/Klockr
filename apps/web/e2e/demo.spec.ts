import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { ApiServer } from './server';
import { totpCode } from './totp';

/** ADR-0015: a demo Event, from the platform portal to the customer's screens and back again. */
const server = new ApiServer();
const db = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgres://klockr:klockr@localhost:54329/klockr_dev',
  max: 1,
});
test.beforeAll(async () => {
  await server.start();
});
test.afterAll(async () => {
  await server.stop();
  await db.end();
});

/** A new staff member (Admin) signs in and sets up the second factor. */
async function signInAsStaff(page: Page) {
  const email = `e2e-demo-${String(Date.now())}@example.com`;
  await db.query('insert into accounts (id, email, created_at) values ($1, $2, now())', [
    crypto.randomUUID(),
    email,
  ]);
  await db.query(
    `insert into platform_staff (account_id, role, status, created_at, updated_at)
       select id, 'admin', 'invited', now(), now() from accounts where email = $1`,
    [email],
  );
  await page.goto('/login?returnTo=/platform');
  await page.getByLabel('E-mail address').fill(email);
  await page.getByRole('button', { name: 'Send sign-in link' }).click();
  let link: string | undefined;
  await expect
    .poll(async () => {
      const { rows } = await db.query<{ body: string | null }>(
        'select body from email_outbox where recipient = $1',
        [email],
      );
      link = /(https?:\/\/\S+#token=\S+)/.exec(rows[0]?.body ?? '')?.[1];
      return link;
    })
    .toBeTruthy();
  await page.goto(link ?? '');
  await page.getByTestId('confirm-sign-in').click();
  await page.getByRole('button', { name: 'Set up authenticator' }).click();
  const secret = (await page.getByTestId('totp-secret').textContent()) ?? '';
  await page.getByLabel('Authenticator code').fill(totpCode(secret));
  await page.getByRole('button', { name: 'Confirm and open the portal' }).click();
  await page.getByLabel('I have stored these codes').check();
  await page.getByRole('button', { name: 'Continue to the portal' }).click();
}

async function expectAccessible(page: Page, include = 'body') {
  const { violations } = await new AxeBuilder({ page })
    .include(include)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.target.join(' ') ?? ''}`)).toEqual([]);
}

test('a demo for a customer: make, open, operate, start the day again', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await signInAsStaff(page);
  await page
    .getByRole('navigation', { name: 'Platform sections' })
    .getByRole('link', { name: 'Demos' })
    .click();
  await page.getByLabel('Customer name').fill('Theater De Kade');
  await page.getByRole('button', { name: 'Create and copy link' }).click();
  const link = await page.getByTestId('demo-link').inputValue();
  expect(link).toMatch(/\/demo#token=klr_/);
  await expect(page.getByTestId('demo-list')).toContainText('Not opened yet');
  await expectAccessible(page);

  // The customer: another browser, no account.
  const customer = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const visitor = await customer.newPage();
  const landing = await visitor.goto(link);
  expect(landing?.headers()['x-robots-tag']).toContain('noindex');
  await expect(visitor).toHaveURL(/\/demo$/); // the secret left the address bar
  await visitor.getByTestId('open-demo').click();
  await expect(visitor.getByRole('heading', { name: 'Where do you want to stand?' })).toBeVisible();
  await expect(visitor.getByTestId('demo-context')).toContainText('Theater De Kade');
  const speaker = visitor.getByTestId('demo-tile-speaker');
  await expect(speaker).toContainText('Rust op de vloer');
  await expect(visitor.getByTestId('demo-tile-hall')).toContainText('Werkplaats');
  await expect(visitor.getByTestId('demo-tile-room-sign')).toContainText('Zenderplan');
  await expectAccessible(visitor);

  // A phone scans the code: the Board opens without any session.
  await speaker.getByRole('button', { name: 'Show QR code for Speaker' }).click();
  await expect(speaker.getByRole('img', { name: 'QR code for Speaker' })).toBeVisible();
  const boardPath = await speaker.getByRole('link', { name: 'Open Speaker' }).getAttribute('href');
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phonePage = await phone.newPage();
  await phonePage.goto(boardPath ?? '');
  await expect(phonePage.getByText('Rust op de vloer')).toBeVisible();
  await expect(phonePage.getByTestId('demo-bar')).toHaveCount(0);

  // Operate: the change shows on the phone at once.
  const [operator] = await Promise.all([
    customer.waitForEvent('page'),
    visitor.getByTestId('demo-open-operator').click(),
  ]);
  await expect(operator.getByTestId('demo-bar')).toBeVisible();
  await operator.getByRole('button', { name: /next/i }).first().click();
  await expect(phonePage.getByText('Wie belt de zaal?')).toBeVisible();
  await expectAccessible(operator, '[data-testid="demo-bar"]');

  // Start the day again: asked twice, then every screen is back.
  await operator.getByTestId('demo-restart').click();
  await operator.getByTestId('demo-restart-confirm').click();
  await expect(phonePage.getByText('Rust op de vloer')).toBeVisible();
  await expect(speaker).toContainText('Rust op de vloer');

  // An ordinary Show never shows the demo bar.
  await visitor.goto('/');
  await visitor.getByRole('button', { name: 'Create Quick Timer' }).click();
  await expect(visitor.getByTestId('connection-status')).toHaveText('LIVE');
  await expect(visitor.getByTestId('demo-bar')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('demo-list')).toContainText('Last opened');

  // Mail a new link: the old one ends, the mailed one opens the same demo.
  const row = page.getByTestId('demo-row').first();
  await expect(row).toContainText('Theater De Kade');
  const to = `techniek-${String(Date.now())}@dekade.example`;
  await row.getByRole('button', { name: /^New link/ }).click();
  await row.getByLabel('Send the new link to (optional)').fill(to);
  await row.getByRole('button', { name: 'Send new link' }).click();
  await expect(page.getByTestId('demo-issued')).toContainText(to);
  await expectAccessible(page);
  const { rows } = await db.query<{ body: string }>(
    'select body from email_outbox where recipient = $1',
    [to],
  );
  const mailed = /(https?:\/\/\S+\/demo#token=\S+)/.exec(rows[0]?.body ?? '')?.[1] ?? '';
  await expect(phonePage.getByTestId('board-revoked')).toBeVisible();
  await visitor.goto(link);
  await visitor.getByTestId('open-demo').click();
  await expect(visitor.getByTestId('demo-error')).toContainText('expired');
  await visitor.goto('/');
  await visitor.goto(mailed);
  await visitor.getByTestId('open-demo').click();
  await expect(visitor.getByTestId('demo-tile-speaker')).toContainText('Rust op de vloer');

  // Extend keeps it; withdraw ends it for everyone.
  await row.getByRole('button', { name: /^Extend/ }).click();
  await expect(row.getByRole('button', { name: /^Extend/ })).toBeEnabled();
  await row.getByRole('button', { name: /^Withdraw/ }).click();
  await row.getByRole('button', { name: 'Withdraw demo' }).click();
  await expect(page.getByTestId('demo-list')).not.toContainText(to);
  await visitor.reload();
  await expect(visitor.getByTestId('demo-closed')).toBeVisible();
  await db.query('delete from email_outbox where recipient = $1', [to]);
  await phone.close();
  await customer.close();
});

test('a visitor starts a demo from the homepage and finds it back', async ({ page }) => {
  // The E2E database is shared between runs: make room under the limit.
  await db.query('update demos set expires_at = now() where customer is null');
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Create Quick Timer' })).toBeVisible();
  await page.getByTestId('start-demo').click();
  await expect(page).toHaveURL(/\/demo\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('demo-context')).toContainText('Your demo');
  // The language of the browser.
  await expect(page.getByTestId('demo-tile-speaker')).toContainText('Calm on the floor');
  await expectAccessible(page);
  const url = page.url();

  await page.goto('/');
  await page.getByTestId('start-demo').click();
  await expect(page).toHaveURL(url);
});

test('all rooms on one timeline, and an own Event begun from the demo', async ({ browser }) => {
  await db.query('update demos set expires_at = now() where customer is null');
  const context = await browser.newContext({
    locale: 'nl-NL',
    timezoneId: 'Europe/Amsterdam',
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await page.goto('/');
  await page.getByTestId('start-demo').click();
  await page.getByRole('link', { name: 'Open timeline of all rooms' }).click();
  await expect(page.getByTestId('room-lane')).toHaveCount(4);
  await expect(page.getByTestId('room-lane').first()).toContainText('Grote Zaal');
  const keynote = page.getByRole('link', { name: /^Rust op de vloer\s*CURRENT/ });
  await expect(keynote).toBeVisible();
  await expect(page.getByTestId('event-timeline-now')).toBeAttached();
  await expectAccessible(page);

  await page.goBack();
  await page.getByRole('button', { name: 'Start my own Event…' }).click();
  await page.getByLabel('Event name').fill('Techniekdag');
  await page.getByLabel('Doors open').fill('2031-06-10T09:00');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Create my Event' }).click();
  await expect(page.getByTestId('event-name')).toHaveText('Techniekdag');
  await expect(page.getByTestId('demo-bar')).toHaveCount(0);
  await page.getByRole('link', { name: 'Timeline', exact: true }).click();
  await expect(page.getByRole('link', { name: /^Opening\s*09:30/ })).toBeVisible();
  await expect(page.getByTestId('event-timeline-now')).toHaveCount(0);
  await context.close();
});
