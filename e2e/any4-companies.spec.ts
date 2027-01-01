import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mountJourney, remountJourney } from './support/journeyFixture';
import { stockJourneyServer } from './support/stockJourneyServer';
import { openTool } from './support/openTool';
import { rowAction } from './support/rowActions';

/**
 * #1319 ANY-4: the main path of each fictional company, on screen, against the real server and an isolated Postgres:
 * set the books up as that kind of business, bill a customer for one branch (or warehouse, or job), take the payment, read the profit.
 * The month behind it (bills, bank, close, each branch's balance sheet) is src/tests/any4-*-postgres.test.ts.
 *
 * Worked by hand: one invoice of 1,250 (whole dollars or whole yen), paid in full, no cost: profit 1,250, all of it the
 * first place's. In dollars that is 125,000 cents; yen has no smaller unit, so it is 1,250. The other currencies here have two decimals, as dollars do.
 */
test.use({ reducedMotion: 'reduce', timezoneId: 'UTC' });

const COMPANIES = [
  { name: 'Marrow & Thyme Kitchens', kind: 'Restaurant or café', axis: 'location', label: 'Location', currency: 'USD', timezone: 'America/New_York', places: ['Harbour Street', 'Mill Lane', 'Station Road'], more: false, sells: 'Food Sales', line: 'Private dinner', minor: 125_000, shown: '$1,250.00' },
  { name: 'Lumen Tide Clinics', kind: 'Clinic or practice', axis: 'location', label: 'Location', currency: 'JPY', timezone: 'Asia/Tokyo', places: ['Aobadai', 'Kitahama', 'Tenjin'], more: true, sells: 'Patient Service Revenue', line: 'Company check-ups', minor: 1_250, shown: '¥1,250' },
  { name: 'Paper Lantern Goods', kind: 'Online store', axis: 'location', label: 'Fulfilment location', currency: 'GBP', timezone: 'Europe/London', places: ['Dock Four', 'Canal Yard'], more: false, sells: 'Online Sales', line: 'Shop window order', minor: 125_000, shown: '£1,250.00' },
  { name: 'Cobalt Ridge Builders', kind: 'Construction', axis: 'project', label: 'Project', currency: 'CAD', timezone: 'America/Toronto', places: ['Boathouse', 'Granary', 'Schoolroom'], more: false, sells: 'Progress Contract Revenue', line: 'Stage one', minor: 125_000, shown: 'CA$1,250.00' },
  { name: 'Quartz Lane Studio', kind: 'Agency', axis: 'project', label: 'Project', currency: 'AUD', timezone: 'Australia/Sydney', places: ['Website', 'Booking app', 'Brand refresh'], more: false, sells: 'Custom Dev Milestone Billings', line: 'Site plan', minor: 125_000, shown: 'A$1,250.00' },
  { name: 'Harbourline Group', kind: 'Group of companies', axis: 'world', label: 'Company', currency: 'EUR', timezone: 'Europe/Vienna', places: ['Oven Street Bakery', 'Two Colour Print', 'Harbour Rowing Club'], more: true, sells: 'Management Fees Received', line: 'Help with the books', minor: 125_000, shown: '€1,250.00' },
];

for (const company of COMPANIES) test(`${company.name}: set up, invoice for one place, payment, profit`, async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.LF_TEST_DATABASE_URL;
  if (process.env.CI) expect(databaseUrl, 'CI must run this against the real test Postgres').toBeTruthy();
  test.skip(!databaseUrl, 'Requires isolated test Postgres; set LF_TEST_DATABASE_URL and run db:test-setup.');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.clock.setFixedTime(new Date('2026-11-15T12:00:00Z'));
  const workspaceId = `any4-${randomUUID()}`;
  const server = await stockJourneyServer(workspaceId, { emptyBooks: true });
  try {
    const { errors } = await mountJourney(page, {
      workspaceId, ledger: await server.ledger(),
      mounts: [{ module: '/src/components/onboarding/SetupWizard.tsx', props: { onStarted: '__fn:noop', onDone: '__fn:noop' } }],
    });
    const refused: string[] = [];
    await page.route('**/api/**', async route => {
      const req = route.request(), url = new URL(req.url());
      const response = await page.request.fetch(`${server.base}${url.pathname}${url.search}`, { method: req.method(), headers: req.headers(), data: req.postDataBuffer() ?? undefined });
      if (response.status() >= 400 && req.method() === 'POST') refused.push(`${response.status()} ${url.pathname} ${await response.text()}`);
      await route.fulfill({ response });
    });

    // ---- 1. Setup, as a person answers it.
    await expect(page.getByRole('heading', { name: 'What kind of business?' })).toBeVisible();
    if (company.more) await page.locator('summary').filter({ hasText: /more/i }).click();
    await page.getByLabel(company.kind, { exact: true }).check();
    await page.getByLabel(`${company.label}: names (optional)`).fill(company.places.join(', '));
    await page.getByLabel('Business name').fill(company.name);
    await page.locator('#setup-currency').selectOption(company.currency);
    await page.locator('#setup-tz').selectOption(company.timezone);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Chart of accounts' }), `refused: ${refused.join(' | ')}`).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Connect your own AI' })).toBeVisible();
    await page.getByRole('button', { name: 'Not now', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your books are set up' })).toBeVisible();
    const workspace = await server.workspace();
    expect(workspace).toMatchObject({ name: company.name, currency: company.currency, timezone: company.timezone });

    // ---- 2. The app opens on the new books; an invoice for the first place.
    await server.refresh(page);
    await page.evaluate(async saved => {
      const [{ useAuthStore }, { useLedgerStore }, { useUIStore }] = await Promise.all([import('/src/stores/useAuthStore.ts'), import('/src/stores/useLedgerStore.ts'), import('/src/stores/useUIStore.ts')]);
      useAuthStore.setState({ workspaces: [saved] } as never);
      useLedgerStore.setState({ baseCurrency: saved.currency } as never);
      useUIStore.getState().setSidebarOpen(true);
      document.getElementById('root')!.classList.add('h-[100dvh]', 'w-full', 'overflow-hidden', 'flex', 'flex-col');
    }, { ...workspace, id: workspaceId } as { id: string; currency: string });
    await remountJourney(page, [{ module: '/src/core/layout/RootLayout.tsx', exportName: 'RootLayout' }]);
    const main = page.locator('#main-content'), dialog = page.getByRole('dialog');
    await page.getByRole('button', { name: 'Skip the tour' }).click();
    await openTool(page, 'Sales');
    await main.getByRole('button', { name: 'Invoices', exact: true }).click();
    await main.getByRole('button', { name: 'Add Invoice', exact: true }).click();
    await dialog.locator('#inv-customer').fill('Acme');
    await dialog.locator('#inv-item-desc-0').fill(company.line);
    await dialog.locator('#inv-item-rate-0').fill('1250');
    await dialog.locator('#inv-item-acc-0').fill(company.sells);
    await dialog.getByRole('button', { name: 'Labels for line 1' }).click();
    const place = dialog.getByRole('combobox', { name: `${company.label} for line 1` });
    await place.fill(company.places[0]);
    await place.press('Tab');
    await expect(dialog.getByText(company.shown).first(), 'the amount is shown in the books\' currency').toBeVisible();
    await dialog.getByRole('button', { name: /Save & Close/i }).click();
    await expect(dialog, `refused: ${refused.join(' | ')}`).toHaveCount(0);
    const [invoice, ...others] = await server.all('invoices');
    expect(others).toEqual([]);
    expect(invoice).toMatchObject({ currency: company.currency, amountCents: company.minor, customerName: 'Acme' });
    await server.refresh(page);

    // ---- 3. The customer pays.
    const invoiceRow = main.getByRole('row').filter({ hasText: invoice.number }).first();
    await (await rowAction(page, invoiceRow, `Receive payment for invoice ${invoice.number}`)).click();
    await dialog.getByRole('button', { name: 'Record & Post Payment', exact: true }).click();
    await expect(dialog, `refused: ${refused.join(' | ')}`).toHaveCount(0);
    expect((await server.all('invoices'))[0]).toMatchObject({ status: 'paid', amountPaidCents: company.minor });
    await server.refresh(page);

    // ---- 4. The profit, on screen for the company and from the same server for each place.
    const [answer] = await Promise.all([
      page.waitForResponse(res => new URL(res.url()).pathname === '/api/v1/reports/profit-and-loss'),
      openTool(page, 'Reports'),
    ]);
    expect(await answer.json()).toMatchObject({ income: { total: company.minor }, netIncome: company.minor });
    await expect(main.getByText(company.shown, { exact: true }).first()).toBeVisible();
    await expect(main.locator('#month-navigator'), 'the month named is the month reported').toContainText('November 2026');
    const get = async (path: string) => (await page.request.get(`${server.base}/api/v1/reports/${path}&workspaceId=${workspaceId}&endDate=2026-11-30`)).json();
    // the setup screen gave each place a code of its own; the invoice line carries it
    const places = await server.all('dimensionNodes');
    expect(places.map(p => p.description).sort()).toEqual([...company.places].sort());
    const first = places.find(p => p.description === company.places[0])!.id.replace(`${workspaceId}_${company.axis}_`, '');
    const byPlace = await get(`by-label?dimensionId=${company.axis}&startDate=2026-11-01`);
    expect(byPlace.columns.map((c: { value: string; netIncome: number }) => [c.value, c.netIncome])).toEqual([[first, company.minor]]);
    const sheet = await get(`balance-sheet-by-label?dimensionId=${company.axis}&value=${encodeURIComponent(first)}`);
    expect(sheet.sheet).toMatchObject({ isBalanced: true, totalAssets: company.minor });
    await page.screenshot({ path: testInfo.outputPath('profit.png'), fullPage: true });
    expect(refused).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await server.close(); }
});
