import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { ApiServer } from './server';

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

/** The magic link the worker would deliver (read from the outbox). */
async function magicLink(email: string): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const { rows } = await db.query<{ body: string | null }>(
      'select body from email_outbox where recipient = $1 order by created_at desc limit 1',
      [email],
    );
    const link = /(https?:\/\/\S+#token=\S+)/.exec(rows[0]?.body ?? '')?.[1];
    if (link) return link;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('no magic link in the outbox');
}

async function signIn(page: Page, email: string) {
  await page.getByLabel('E-mail address').fill(email);
  await page.getByRole('button', { name: 'Send sign-in link' }).click();
  await expect(page.getByTestId('magic-link-sent')).toBeVisible();
  await page.goto(await magicLink(email));
  // The token is removed from the address bar before anything else happens.
  await expect(page).toHaveURL(/\/auth\/verify$/);
  await page.getByTestId('confirm-sign-in').click();
}

test('M6: anonymous Quick Timer -> sign in -> claim -> manage from another browser', async ({
  page,
  browser,
}) => {
  const email = `e2e-${String(Date.now())}@example.com`;
  // 1. Anonymous start stays one click (no account).
  await page.goto('/');
  await page.getByRole('button', { name: 'Create Quick Timer' }).click();
  await expect(page).toHaveURL(/\/show\/[0-9a-f-]{36}$/);
  const showId = page.url().split('/').at(-1) ?? '';
  await expect(page.getByTestId('claim-notice')).toContainText('Anonymous Show');

  // 2. Master shows the expiry and the claim path.
  await page.goto(`/show/${showId}/master`);
  const notice = page.getByTestId('claim-notice');
  await expect(notice).toContainText(/Expires in 6d 23h|Expires in 7d 0h/);
  await notice.getByTestId('claim-sign-in').click();
  await expect(page).toHaveURL(/\/login\?returnTo=/);

  // 3. Magic link sign-in returns to Master; Claim.
  await signIn(page, email);
  await expect(page).toHaveURL(new RegExp(`/show/${showId}/master$`));
  await page.getByTestId('claim-button').click();
  await expect(page.getByTestId('claim-notice')).toHaveAttribute('data-state', 'claimed');

  // 4. A fresh browser (no anonymous cookie) has no access until it signs in.
  const other = await browser.newContext();
  const second = await other.newPage();
  await second.goto(`/show/${showId}`);
  await expect(second.getByText('No control access in this browser')).toBeVisible();
  await second.getByRole('link', { name: 'sign in' }).click();
  await signIn(second, email);
  await expect(second).toHaveURL(new RegExp(`/show/${showId}/master$`));
  await expect(second.getByTestId('connection-status')).toHaveText('LIVE');
  await expect(second.getByTestId('claim-notice')).toHaveCount(0);

  // 5. The account page lists the Show; sign out ends access.
  await second.goto('/account');
  await expect(second.getByTestId('account-email')).toHaveText(email);
  await expect(second.getByTestId('account-shows')).toContainText('Quick Timer');
  await second.getByRole('button', { name: 'Sign out' }).click();
  await expect(second).toHaveURL(/\/$/);
  await second.goto(`/show/${showId}`);
  await expect(second.getByText('No control access in this browser')).toBeVisible();
  await other.close();

  // 6. A used link cannot be used again.
  const used = await magicLink(email);
  const third = await browser.newPage();
  await third.goto(used);
  await third.getByTestId('confirm-sign-in').click();
  await expect(third.getByTestId('verify-error')).toContainText('already used');
  await third.close();
});
