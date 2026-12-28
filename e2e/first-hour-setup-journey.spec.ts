import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mountJourney, remountJourney } from './support/journeyFixture';
import { stockJourneyServer } from './support/stockJourneyServer';

/**
 * A-150, first hour, part one: set the company up, pick a chart of accounts and import a bank
 * statement, against the real server and an isolated Postgres database. Part two (customer →
 * invoice → email → payment → profit and loss) is first-hour-journey.spec.ts, on the same server.
 *
 * What the database must hold afterwards, checked by hand:
 *  - the workspace is called "Northwind Workshop", is a retail business, its year starts in April
 *    and its setup is marked finished;
 *  - the retail chart added its accounts (the server's own template), so there are more accounts
 *    than the seven the test server starts with;
 *  - the statement's three lines are stored as bank lines waiting for review, not posted:
 *    -420.00, +1,180.00, -1,500.00 (USD, so -42000, 118000, -150000 cents), net -740.00.
 *
 * Guest sign-up is not walked here: guest-sample-company.spec.ts covers it, and a guest cannot
 * import bank data (Banking says so), so the journey starts as the signed-in owner.
 */
test.use({ reducedMotion: 'reduce', timezoneId: 'UTC' });

const CHASE_CSV = [
  'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #',
  'DEBIT,04/03/2026,ACME SUPPLIES,-420.00,ACH_DEBIT,1000.00,',
  'CREDIT,04/10/2026,CLIENT PAYMENT INV 1001,1180.00,ACH_CREDIT,2180.00,',
  'DEBIT,04/12/2026,OFFICE RENT,-1500.00,ACH_DEBIT,680.00,',
  '',
].join('\n');

test('a new owner sets the company up, picks a chart and imports a bank statement, all saved', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.LF_TEST_DATABASE_URL;
  if (process.env.CI) expect(databaseUrl, 'CI must run this against the real test Postgres').toBeTruthy();
  test.skip(!databaseUrl, 'Requires isolated test Postgres; set LF_TEST_DATABASE_URL and run db:test-setup.');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.clock.setFixedTime(new Date('2026-04-15T12:00:00Z'));
  const workspaceId = `first-hour-setup-${randomUUID()}`;
  const server = await stockJourneyServer(workspaceId);
  try {
    const accountsBefore = (await server.all('chartAccounts')).length;
    const { errors } = await mountJourney(page, {
      workspaceId, ledger: await server.ledger(),
      mounts: [{ module: '/src/components/onboarding/SetupWizard.tsx', props: { onStarted: '__fn:noop', onDone: '__fn:noop' } }],
    });
    await page.route('**/api/**', async route => {
      const req = route.request(), url = new URL(req.url());
      const response = await page.request.fetch(`${server.base}${url.pathname}${url.search}`, {
        method: req.method(), headers: req.headers(), data: req.postDataBuffer() ?? undefined,
      });
      await route.fulfill({ response });
    });
    const failed: string[] = [];
    // The Bank screen also lists connected banks (Plaid); live bank feeds are not part of this walk and the test server has no Plaid
    page.on('response', res => { const path = new URL(res.url()).pathname; if (path.startsWith('/api/') && !path.startsWith('/api/v1/plaid/') && res.status() >= 400) failed.push(`${res.status()} ${res.request().method()} ${new URL(res.url()).pathname}`); });

    // ---- 1. Company details and the chart of accounts, through the setup wizard.
    await expect(page.getByRole('heading', { name: 'What kind of business?' })).toBeVisible();
    await page.getByLabel('Shop', { exact: true }).check();
    await page.getByLabel('Business name').fill('Northwind Workshop');
    await page.getByLabel('Financial year starts in').selectOption('4');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Chart of accounts' })).toBeVisible();
    await page.locator('#tpl-retail').check();
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Connect your own AI' })).toBeVisible();
    await page.getByRole('button', { name: 'Not now', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your books are set up' })).toBeVisible();

    const workspace = await server.workspace();
    expect(workspace).toMatchObject({ name: 'Northwind Workshop', businessType: 'retail', fiscalYearStartMonth: 4 });
    expect(workspace.setupCompletedAt, 'the server marks the setup finished').toBeTruthy();
    const accounts = await server.all('chartAccounts');
    expect(accounts.length, 'the retail chart added its accounts').toBeGreaterThan(accountsBefore);

    // ---- 2. Import a bank statement from the Bank Connections screen.
    await server.refresh(page);
    await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/useUIStore.ts');
      useUIStore.getState().setSidebarOpen(true);
      document.getElementById('root')!.classList.add('h-[100dvh]', 'w-full', 'overflow-hidden', 'flex', 'flex-col');
    });
    await remountJourney(page, [{ module: '/src/core/layout/RootLayout.tsx', exportName: 'RootLayout' }]);
    const main = page.locator('#main-content');
    await page.getByRole('navigation', { name: 'Daily tools' }).getByRole('button', { name: 'Bank', exact: true }).click();
    await main.getByRole('button', { name: 'Import statement', exact: true }).click();
    const importer = page.getByRole('dialog');
    await importer.getByLabel('US bank CSV layout').selectOption('chase-checking');
    await importer.locator('input[type="file"]').setInputFiles({ name: 'chase-april.csv', mimeType: 'text/csv', buffer: Buffer.from(CHASE_CSV) });
    const [saved] = await Promise.all([
      page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/v1/transactions/bulk'),
      importer.getByRole('button', { name: /Import 3 Entries/ }).click(),
    ]);
    expect(saved.status(), await saved.text()).toBe(200);

    const lines = (await server.all('bankLines')).map(({ date, description, amountCents, status }) => ({ date, description, amountCents, status }))
      .sort((a, b) => a.date.localeCompare(b.date));
    expect(lines).toEqual([
      { date: '2026-04-03', description: 'ACME SUPPLIES', amountCents: -42000, status: 'pending' },
      { date: '2026-04-10', description: 'CLIENT PAYMENT INV 1001', amountCents: 118000, status: 'pending' },
      { date: '2026-04-12', description: 'OFFICE RENT', amountCents: -150000, status: 'pending' },
    ]);
    expect(lines.reduce((sum, line) => sum + line.amountCents, 0)).toBe(-74000);
    expect(await server.all('transactions'), 'nothing is posted until a person accepts a line').toEqual([]);
    expect(failed, 'no request in the walk was refused').toEqual([]);
    expect(errors).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('first-hour-setup.png'), fullPage: true });
  } finally { await server.close(); }
});
