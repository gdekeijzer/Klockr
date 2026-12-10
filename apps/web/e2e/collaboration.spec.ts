import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { ApiServer } from './server';
import { totpCode } from './totp';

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

/** The newest link e-mailed to this address (read from the outbox, as the worker would send). */
async function mailedLink(email: string, since = new Date(0)): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const { rows } = await db.query<{ body: string | null }>(
      `select body from email_outbox where recipient = $1 and created_at >= $2
        order by created_at desc limit 1`,
      [email, since],
    );
    const link = /(https?:\/\/\S+#token=\S+)/.exec(rows[0]?.body ?? '')?.[1];
    if (link) return link;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('no link in the outbox');
}

async function newRoleLink(page: Page, role: 'Operator' | 'Viewer', label: string) {
  const field = page.getByTestId('new-role-link');
  const previous = (await field.count()) > 0 ? await field.inputValue() : null;
  await page.getByLabel('Role', { exact: true }).selectOption({ label: role });
  await page.getByLabel('Role link label').fill(label);
  await page.getByRole('button', { name: 'New role link' }).click();
  if (previous) await expect(field).not.toHaveValue(previous);
  else await expect(field).toBeVisible();
  const url = await field.inputValue();
  expect(url).toMatch(/\/join#token=klr_/);
  return url;
}

/** Create a Quick Timer, sign in as `owner` and save it to that account. */
async function claimedShow(page: Page, owner: string): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create Quick Timer' }).click();
  await expect(page).toHaveURL(/\/show\/[0-9a-f-]{36}$/);
  const showId = page.url().split('/').at(-1) ?? '';
  await page.goto(`/show/${showId}/master`);
  await page.getByTestId('claim-sign-in').click();
  await page.getByLabel('E-mail address').fill(owner);
  await page.getByRole('button', { name: 'Send sign-in link' }).click();
  await page.goto(await mailedLink(owner));
  await page.getByTestId('confirm-sign-in').click();
  await expect(page).toHaveURL(new RegExp(`/show/${showId}/master$`));
  await page.getByTestId('claim-button').click();
  await expect(page.getByTestId('claim-notice')).toHaveAttribute('data-state', 'claimed');
  return showId;
}

test('M6: role links give production staff scoped, revocable access without an account', async ({
  page,
  browser,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create Quick Timer' }).click();
  await expect(page).toHaveURL(/\/show\/[0-9a-f-]{36}$/);
  const showId = page.url().split('/').at(-1) ?? '';

  await page.getByRole('link', { name: 'People' }).click();
  await expect(page).toHaveURL(new RegExp(`/show/${showId}/people$`));
  await expect(page.getByTestId('connection-status')).toHaveText('LIVE');
  const operatorUrl = await newRoleLink(page, 'Operator', 'Stage left');
  await expect(page.getByTestId('role-link-row')).toContainText('Stage left');

  // A colleague opens the link in their own browser: Operator, temporary, no Master.
  const staff = await browser.newContext();
  const op = await staff.newPage();
  await op.goto(operatorUrl);
  await expect(op).toHaveURL(new RegExp(`/show/${showId}$`));
  await expect(op.getByTestId('access-chip')).toContainText('TEMPORARY OPERATOR');
  await expect(op.getByTestId('connection-status')).toHaveText('LIVE');
  await expect(op.getByRole('link', { name: 'Master' })).toHaveCount(0);
  await op.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(op.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await op.goto(`/show/${showId}/master`);
  await expect(op.getByTestId('view-refused')).toBeVisible();

  // A Viewer link follows along without controls.
  const viewerUrl = await newRoleLink(page, 'Viewer', 'Client');
  const viewing = await browser.newContext();
  const viewer = await viewing.newPage();
  await viewer.goto(viewerUrl);
  await expect(viewer.getByTestId('read-only-note')).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Pause', exact: true })).toBeDisabled();

  // Revocation cuts the Operator off at once.
  await op.goto(`/show/${showId}`);
  await expect(op.getByTestId('connection-status')).toHaveText('LIVE');
  await page.getByRole('button', { name: 'Revoke Stage left link' }).click();
  await expect(op.getByTestId('access-revoked')).toBeVisible();
  await staff.close();
  await viewing.close();
});

test('M6: invite a member to a claimed Show; the invitation signs them in with their role', async ({
  page,
  browser,
}) => {
  const member = `member-${String(Date.now())}@example.com`;
  // Members need a Show saved to an account.
  const showId = await claimedShow(page, `owner-${String(Date.now())}@example.com`);

  await page.goto(`/show/${showId}/people`);
  await page.getByLabel('E-mail address to invite').fill(member);
  await page.getByLabel('Role for the invitation').selectOption({ label: 'Operator' });
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(page.getByTestId('invite-notice')).toContainText(member);
  await expect(page.getByTestId('invitation-row')).toContainText(member);

  const other = await browser.newContext();
  const invited = await other.newPage();
  await invited.goto(await mailedLink(member));
  await expect(invited).toHaveURL(/\/invite$/);
  await invited.getByTestId('accept-invite').click();
  await expect(invited).toHaveURL(new RegExp(`/show/${showId}$`));
  await expect(invited.getByTestId('access-chip')).toHaveText('OPERATOR');
  await expect(invited.getByRole('link', { name: 'People' })).toHaveCount(0);

  // The Owner sees the new member and can change the role live.
  await page.reload();
  await expect(page.getByTestId('member-row').filter({ hasText: member })).toBeVisible();
  await page.getByLabel(`Role of ${member}`).selectOption({ label: 'Viewer' });
  await expect(invited.getByTestId('access-chip')).toHaveText('VIEWER');
  await expect(invited.getByTestId('read-only-note')).toBeVisible();
  await other.close();
});

test('M6: an API credential lets an integration start a timer, until it is revoked', async ({
  page,
  playwright,
}) => {
  const showId = await claimedShow(page, `api-${String(Date.now())}@example.com`);
  await page.goto(`/show/${showId}/people`);
  await page.getByLabel('Integration name').fill('Companion');
  await page.getByRole('button', { name: 'New API credential' }).click();
  const token = await page.getByTestId('new-api-token').inputValue();
  expect(token).toMatch(/^kla_/);
  await expect(page.getByTestId('api-credential-row')).toContainText('Companion');

  // The integration has no browser session: only its bearer secret.
  const integration = await playwright.request.newContext({
    baseURL: 'http://localhost:3000',
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
  });
  const state = await integration.get(`/api/v1/shows/${showId}/state`);
  expect(state.status()).toBe(200);
  const body = (await state.json()) as { queues: { items: { id: string }[] }[] };
  const itemId = body.queues[0]?.items[0]?.id ?? '';
  const start = await integration.post(`/api/v1/shows/${showId}/commands`, {
    data: {
      commandId: crypto.randomUUID(),
      idempotencyKey: `companion-${String(Date.now())}`,
      type: 'timer.start',
      payload: { queueItemId: itemId },
    },
  });
  expect(start.status()).toBe(200);

  // The Operator view follows live.
  await page.goto(`/show/${showId}`);
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();

  await page.goto(`/show/${showId}/people`);
  await page.getByRole('button', { name: 'Revoke Companion' }).click();
  await expect(page.getByTestId('api-credential-row')).toHaveCount(0);
  expect((await integration.get(`/api/v1/shows/${showId}/state`)).status()).toBe(401);
  await integration.dispose();
});

test('M6/V1.1: staff sets up two-factor sign-in, inspects, impersonates under a banner, and exits', async ({
  page,
  browser,
}) => {
  const owner = `customer-${String(Date.now())}@example.com`;
  const customer = await browser.newContext();
  const customerPage = await customer.newPage();
  const showId = await claimedShow(customerPage, owner);
  await customer.close();

  // The E2E database is shared between runs (and with other test suites): make the support
  // account an invited Owner without a second factor, as an Owner invite or the break-glass
  // reset would. It then sets up its authenticator below.
  await db.query(
    `insert into accounts (id, email, created_at) values ($1, $2, now())
       on conflict (email) do nothing`,
    [crypto.randomUUID(), 'e2e-support@example.com'],
  );
  await db.query(
    `insert into platform_staff (account_id, role, status, created_at, updated_at)
       select id, 'owner', 'invited', now(), now() from accounts where email = $1
     on conflict (account_id) do update set status = 'invited', totp_secret = null,
       totp_pending_secret = null, totp_enrolled_at = null, totp_last_step = null,
       recovery_code_hashes = '[]'::jsonb`,
    ['e2e-support@example.com'],
  );

  await page.goto('/login?returnTo=/platform');
  await page.getByLabel('E-mail address').fill('e2e-support@example.com');
  // The configured Platform Admin address is the same on every run: reset its sign-in rate
  // limit (5 links per address per hour) and only accept a link sent from now on.
  await db.query('delete from magic_link_challenges where email = $1', ['e2e-support@example.com']);
  const since = new Date();
  await page.getByRole('button', { name: 'Send sign-in link' }).click();
  await page.goto(await mailedLink('e2e-support@example.com', since));
  await page.getByTestId('confirm-sign-in').click();
  await expect(page).toHaveURL(/\/platform$/);

  // V1.1: the account alone does not open the portal; set up the authenticator first.
  await expect(page.getByRole('heading', { name: 'Set up two-factor sign-in' })).toBeVisible();
  await page.getByRole('button', { name: 'Set up authenticator' }).click();
  const secret = (await page.getByTestId('totp-secret').textContent()) ?? '';
  await page.getByLabel('Authenticator code').fill(totpCode(secret));
  await page.getByRole('button', { name: 'Confirm and open the portal' }).click();
  await expect(page.getByTestId('recovery-codes').getByRole('listitem')).toHaveCount(10);
  await page.getByLabel('I have stored these codes').check();
  await page.getByRole('button', { name: 'Continue to the portal' }).click();
  await expect(page.getByTestId('overview')).toBeVisible();
  await expect(page.getByTestId('staff-role')).toHaveText('owner');
  await expect(page.getByTestId('support-banner')).toHaveCount(0);
  const rail = page.getByRole('navigation', { name: 'Platform sections' });
  await rail.getByRole('link', { name: 'Staff' }).click();
  await expect(page.getByTestId('staff-panel')).toBeVisible();
  // M7 System panel: live server facts (the E2E run has no worker, so no heartbeat check).
  await rail.getByRole('link', { name: 'System' }).click();
  await expect(page.getByTestId('support-system')).toBeVisible();
  await expect(page.getByTestId('system-database')).toHaveAttribute('data-state', 'ok');

  // V1.1 slice 11c: find the Show, see its owner; soft-delete and restore it (reason, fresh 2FA).
  await rail.getByRole('link', { name: 'Shows & Events' }).click();
  await page.getByLabel('Search Shows and Events').fill(owner);
  await page.getByRole('button', { name: 'Search' }).click();
  // Wait for the filtered result (the unfiltered list is shown first).
  await expect(page.getByTestId('scope-row')).toHaveCount(1);
  await page.getByTestId('scope-row').getByRole('link').click();
  await expect(page.getByTestId('scope-owners')).toHaveText(owner);
  await expect(page.getByTestId('scope-access')).toContainText('Member');
  await page.getByRole('button', { name: 'Delete…' }).click();
  await page.getByLabel('Reason').fill('E2E delete check');
  await page.getByRole('button', { name: 'Delete Show' }).click();
  await expect(page.getByTestId('scope-deleted')).toBeVisible();
  await page.getByRole('button', { name: 'Restore…' }).click();
  await page.getByLabel('Reason').fill('E2E restore check');
  await page.getByRole('button', { name: 'Restore Show' }).click();
  await expect(page.getByTestId('scope-deleted')).toHaveCount(0);
  await rail.getByRole('link', { name: 'Access' }).click();
  await page.getByLabel('Search access').fill(showId);
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(
    page.locator('[data-testid="access-row"][data-type="member"]', { hasText: owner }),
  ).toHaveCount(1);

  // V1.1 slice 11b: the account page; block and unblock with a reason (Owner, fresh 2FA).
  await rail.getByRole('link', { name: 'Accounts' }).click();
  await page.getByLabel('Search accounts').fill(owner);
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByTestId('support-account-row').getByRole('link', { name: owner }).click();
  await expect(page.getByTestId('account-detail-email')).toContainText(owner);
  await expect(page.getByTestId('account-scope-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Block…' }).click();
  await page.getByLabel('Reason').fill('E2E abuse check');
  await page.getByRole('button', { name: 'Block account' }).click();
  await expect(page.getByTestId('account-blocked')).toBeVisible();
  await page.getByRole('button', { name: 'Unblock…' }).click();
  await page.getByLabel('Reason').fill('E2E resolved');
  await page.getByRole('button', { name: 'Unblock account' }).click();
  await expect(page.getByTestId('account-blocked')).toHaveCount(0);
  await expect(page.getByTestId('account-audit')).toContainText('account.unblock');

  // Explicit impersonation with a reason.
  await page.getByRole('button', { name: 'Impersonate…' }).click();
  await page.getByLabel('Reason').fill('E2E ticket 42');
  await page.getByRole('button', { name: 'Start impersonation' }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByTestId('support-banner')).toBeVisible();
  await expect(page.getByTestId('support-target')).toHaveText(owner);
  await expect(page.getByTestId('account-email')).toHaveText(owner);

  // The banner stays on every page, also in the Show.
  await page.goto(`/show/${showId}`);
  await expect(page.getByTestId('support-banner')).toBeVisible();
  await expect(page.getByTestId('connection-status')).toHaveText('LIVE');

  await page.getByRole('button', { name: 'Exit support' }).click();
  await expect(page).toHaveURL(/\/platform$/);
  await expect(page.getByTestId('support-banner')).toHaveCount(0);
  await expect(page.getByTestId('platform-audit')).toContainText('support.impersonation.end');
  await expect(page.getByTestId('platform-audit')).toContainText('E2E ticket 42');

  // V1.1 slice 11d: the audit search finds the impersonation and the Show's own trail.
  const nav = page.getByRole('navigation', { name: 'Platform sections' });
  await nav.getByRole('link', { name: 'Audit' }).click();
  await page.getByLabel('Search audit').fill(showId);
  await page.getByLabel('Action').fill('show.');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(
    page.locator('[data-testid="audit-row"][data-source="scope"]').first(),
  ).toBeVisible();
  await page.getByLabel('Search audit').fill('');
  await page.getByLabel('Action').fill('support.impersonation.start');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByTestId('audit-row').first()).toContainText('E2E ticket 42');
  await expect(page.getByRole('link', { name: 'Export CSV' })).toHaveAttribute(
    'href',
    /\/api\/v1\/platform\/audit\/export\?.*action=support.impersonation.start/,
  );
  // Abuse signals: the page renders the day counters (signals only, no addresses).
  await nav.getByRole('link', { name: 'Abuse' }).click();
  await expect(page.getByRole('heading', { name: 'Abuse signals' })).toBeVisible();
  await expect(page.getByTestId('abuse-clients')).toBeVisible();

  // V1.1 slice 11e: System shows backups and the outbox; a maintenance banner appears in the
  // Operator view and is removed again (anonymous creation is never paused here: parallel tests).
  await nav.getByRole('link', { name: 'System' }).click();
  await expect(page.getByTestId('backup-status')).toBeVisible();
  await expect(page.getByTestId('system-outbox')).toBeVisible();
  await nav.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByTestId('anonymous-state')).toHaveAttribute('data-state', 'open');
  await page.getByLabel('Banner text').fill('E2E maintenance notice');
  // A banner left by a failed earlier attempt (retry) reads "Replace banner…".
  await page.getByRole('button', { name: /^(Show|Replace) banner…$/ }).click();
  await page.getByTestId('banner-confirm').getByLabel('Reason').fill('E2E planned work');
  await page.getByRole('button', { name: 'Show banner', exact: true }).click();
  await expect(page.getByTestId('banner-current')).toContainText('E2E maintenance notice');
  // The staff browser has no control access to the owner's Show: it opens its own Quick Timer.
  const own = await page.request.post('/api/v1/shows', { data: { durationMs: 300_000 } });
  expect(own.status()).toBe(201);
  const { showId: ownShowId } = (await own.json()) as { showId: string };
  await page.goto(`/show/${ownShowId}`);
  await expect(page.getByTestId('maintenance-banner')).toHaveText('E2E maintenance notice');
  await page.goto('/platform/settings');
  await page.getByRole('button', { name: 'Remove banner…' }).click();
  await page.getByTestId('banner-confirm').getByLabel('Reason').fill('E2E work done');
  await page.getByRole('button', { name: 'Remove banner', exact: true }).click();
  await expect(page.getByTestId('banner-current')).toHaveText('No banner');
});
