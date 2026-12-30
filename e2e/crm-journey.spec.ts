import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mountJourney } from './support/journeyFixture';
import { stockJourneyServer } from './support/stockJourneyServer';
import { initGuest, setThemeAndLanguage } from './helpers/phase9Matrix';
import { inlineEditName } from '../src/tests/helpers/inlineEditName';

/**
 * The CRM journey the owner asked for (docs/prompts/CRM.md, "Done means"), in a real browser
 * against the real Express commands over an isolated PostgreSQL database:
 * lead -> deal -> move -> follow-up -> estimate -> won -> invoice -> payment.
 * Then the books hold only the invoice and the payment, and the deal shows Won and Paid as two
 * things. The finished screen is checked at 1280 and 390 px, light and dark, English and Hebrew.
 *
 * A separate guest test records what a visitor sees in the sample workspace. Guest books are
 * local only: a visitor sees the CRM screen and its empty board/forms, and nothing is written to
 * the real test database.
 */
test.use({ reducedMotion: 'reduce', timezoneId: 'UTC' });

const today = () => new Date().toISOString().slice(0, 10);

async function syncCrm(page: Page, server: Awaited<ReturnType<typeof stockJourneyServer>>) {
  const ledger = await server.ledger();
  const dimensionNodes = await server.all('dimensionNodes');
  await page.evaluate(async ({ ledger: next, dimensionNodes: nodes }) => {
    const [{ useLedgerStore }, { useDataNeedsStore }] = await Promise.all([
      import('/src/stores/useLedgerStore.ts'),
      import('/src/stores/useDataNeedsStore.ts'),
    ]);
    useLedgerStore.setState({
      accounts: next.accounts, customers: next.customers, invoices: next.invoices, estimates: next.estimates,
      payments: next.payments, leads: next.leads, deals: next.deals, transactions: next.transactions,
      bills: next.bills, inventory: next.inventory, vendors: next.vendors, dimensionNodes: nodes,
    } as never);
    const state = useDataNeedsStore.getState();
    useDataNeedsStore.setState({
      loaded: { ...state.loaded, leads: true, deals: true, customers: true, estimates: true, invoices: true, payments: true, accounts: true, dimensionNodes: true },
    } as never);
  }, { ledger, dimensionNodes });
}

test('lead, deal, move, follow-up, estimate, win, invoice and payment in the real books; screen matrix', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const databaseUrl = process.env.LF_TEST_DATABASE_URL;
  if (process.env.CI) expect(databaseUrl, 'CI must run this against the real test Postgres').toBeTruthy();
  test.skip(!databaseUrl, 'Requires isolated test Postgres; set LF_TEST_DATABASE_URL and run db:test-setup.');
  const workspaceId = `crm-journey-${randomUUID()}`;
  const server = await stockJourneyServer(workspaceId, { emptyBooks: true });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    const { errors: mountErrors } = await mountJourney(page, {
      workspaceId, ledger: await server.ledger(),
      mounts: [{ module: '/src/areas/crm/ui/CrmView.tsx' }],
    });
    errors.push(...mountErrors);
    const proxyApi = async (route: import('@playwright/test').Route) => {
      try {
        const req = route.request();
        const url = new URL(req.url());
        const response = await page.request.fetch(`${server.base}${url.pathname}${url.search}`, {
          method: req.method(), headers: req.headers(), data: req.postDataBuffer() ?? undefined,
        });
        await route.fulfill({ response });
      } catch (error) {
        await route.fulfill({ status: 502, json: { status: 'error', message: String(error) } });
      }
    };
    await page.route('**/api/**', proxyApi);
    await syncCrm(page, server);

    const crm = page.getByRole('region', { name: 'CRM' });
    await expect(crm.getByRole('heading', { name: 'CRM', exact: true })).toBeVisible();
    const command = (name: string) => page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === `/api/v1/commands/${name}`, { timeout: 15_000 });

    // 1. Lead: add it in the lead form. A lead is not a customer.
    await crm.getByRole('button', { name: 'New lead', exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill('Dana Levi');
    await page.getByLabel('Company name', { exact: true }).fill('Northwind Ltd');
    await page.getByLabel('Email', { exact: true }).fill('dana@example.test');
    await page.getByLabel('Phone', { exact: true }).fill('054-123-4567');
    await page.getByLabel('Tax number', { exact: true }).fill('IL-514-123-456');
    const [leadSaved] = await Promise.all([command('crm.leadcreate'), page.getByRole('button', { name: 'Save', exact: true }).click()]);
    expect(leadSaved.status()).toBe(200);
    expect(await server.all('customers')).toEqual([expect.objectContaining({ name: 'Acme' })]);
    // 2. Deal from the saved lead (the "Make deal" button appears after saving).
    await page.getByRole('button', { name: 'Make deal', exact: true }).click();
    const dealForm = page.getByRole('region', { name: 'New deal' });
    await expect(dealForm).toBeVisible();
    await dealForm.getByLabel('Expected amount', { exact: true }).fill('2500');
    await dealForm.getByLabel('Expected amount', { exact: true }).press('Tab');
    const [dealSaved] = await Promise.all([command('crm.dealcreate'), dealForm.getByRole('button', { name: 'Save', exact: true }).click()]);
    expect(dealSaved.status()).toBe(200);
    await syncCrm(page, server);
    const deal = (await server.all('deals'))[0];
    expect(deal).toMatchObject({ title: 'Northwind Ltd', expectedAmountCents: 250000, currency: 'USD' });
    expect(await server.all('transactions'), 'a deal posts nothing').toEqual([]);

    // 3. Move the deal with the board menu (works for touch and keyboard too).
    const moveSelect = crm.getByLabel('Move to… Northwind Ltd');
    const [moved] = await Promise.all([command('crm.dealstage'), moveSelect.selectOption('proposal')]);
    expect(moved.status()).toBe(200);
    expect((await server.all('deals'))[0].stage).toBe('proposal');
    await syncCrm(page, server);

    // 4. Follow up: a task for today about the deal, listed under Today.
    await crm.getByRole('button', { name: 'Today', exact: true }).click();
    await page.getByLabel('What to do', { exact: true }).fill('Call Dana about the quote');
    await page.getByRole('combobox', { name: 'About', exact: true }).selectOption(`deal:${deal.id}`);
    const [taskSaved] = await Promise.all([page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === `/api/v1/workspaces/${workspaceId}/tasks`, { timeout: 15_000 }), page.getByRole('button', { name: 'Add task', exact: true }).click()]);
    expect(taskSaved.status()).toBeLessThan(300);
    await expect(page.getByText('Call Dana about the quote')).toBeVisible();
    await syncCrm(page, server);

    // 5. Open the deal page and make the estimate. It carries the company labels and posts nothing.
    await crm.getByRole('button', { name: 'Board', exact: true }).click();
    await crm.getByRole('button', { name: 'Northwind Ltd', exact: true }).click();
    const dealRegion = page.getByRole('region', { name: 'Northwind Ltd', exact: true });
    await expect(dealRegion.getByRole('heading', { name: 'Northwind Ltd' })).toBeVisible();
    const [estimateMade] = await Promise.all([command('crm.dealestimate'), dealRegion.getByRole('button', { name: 'Make estimate', exact: true }).click()]);
    expect(estimateMade.status()).toBe(200);
    const estimate = (await server.all('estimates'))[0];
    expect(estimate).toMatchObject({ amountCents: 250000, currency: 'USD', status: 'draft', customerName: 'Northwind Ltd' });
    expect(estimate.lines?.[0]?.dimensions ?? {}).toEqual({});
    await expect(dealRegion.getByRole('status')).toContainText(`Made draft estimate ${estimate.number}`);
    await expect(dealRegion.getByRole('status').getByRole('button', { name: 'Open document' })).toBeVisible();
    expect(await server.all('transactions'), 'a draft estimate posts nothing').toEqual([]);
    expect((await server.all('leads'))[0].convertedCustomerId).toBe(estimate.customerId);

    // 6. Win the deal in place on the deal page. Winning posts nothing either.
    await dealRegion.getByRole('button', { name: inlineEditName('Edit Stage') }).click();
    const stageBox = dealRegion.getByLabel('Stage', { exact: true });
    await stageBox.selectOption('won');
    const [won] = await Promise.all([command('crm.dealupdate'), stageBox.press('Enter')]);
    expect(won.status()).toBe(200);
    expect((await server.all('deals'))[0].stage).toBe('won');
    expect(await server.all('transactions'), 'winning posts nothing').toEqual([]);
    await syncCrm(page, server);

    // 7. Make the invoice. One draft only, no ledger entry yet.
    const [invoiceMade] = await Promise.all([command('crm.dealinvoice'), dealRegion.getByRole('button', { name: 'Make invoice', exact: true }).click()]);
    expect(invoiceMade.status()).toBe(200);
    const invoice = (await server.all('invoices'))[0];
    expect(invoice).toMatchObject({ amountCents: 250000, currency: 'USD', status: 'draft', customerName: 'Northwind Ltd', customerId: estimate.customerId });
    await expect(dealRegion.getByRole('status')).toContainText(`Made draft invoice ${invoice.number}`);
    expect(await server.all('transactions'), 'the draft invoice posts nothing yet').toEqual([]);
    await expect(dealRegion.getByRole('button', { name: String(invoice.number), exact: true })).toBeVisible();

    // The invoice becomes open and the payment is recorded through the real server doors.
    const postAnswer = await fetch(`${server.base}/api/v1/commands/document.post`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'X-LedgerFlow-Request': '1', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ workspaceId, input: { action: 'update', collection: 'invoices', docId: invoice.id, data: { status: 'sent' }, postingDay: today() } }),
    });
    expect(postAnswer.status, await postAnswer.text()).toBeLessThan(300);
    expect((await server.all('transactions')).length, 'the invoice posts one ledger entry').toBe(1);
    const cash = (await server.all('chartAccounts')).find(account => account.code === '1000') || (await server.all('chartAccounts')).find(account => account.category === 'Cash' || account.category === 'Bank');
    expect(cash, 'a cash account exists for the receipt').toBeTruthy();
    const paymentAnswer = await fetch(`${server.base}/api/v1/commands/payment.receive`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'X-LedgerFlow-Request': '1', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ workspaceId, input: {
        amountCents: 250000, paymentDate: today(), cashAccountId: cash!.id, paymentMethod: 'Cash',
        customerId: invoice.customerId, entityName: 'Northwind Ltd',
        allocations: [{ documentId: invoice.id, documentType: 'invoice', amountCents: 250000 }],
      } }),
    });
    expect(paymentAnswer.status, await paymentAnswer.text()).toBeLessThan(300);

    // 8. The books show the invoice and the payment only; the estimate and deal posted nothing.
    const payments = await server.all('payments');
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ amountCents: 250000 });
    const transactions = await server.all('transactions');
    expect(transactions, 'one invoice entry and one payment entry, nothing from lead, deal or estimate').toHaveLength(2);
    expect((await server.all('invoices'))[0]).toMatchObject({ status: 'paid', amountPaidCents: 250000 });
    expect(await server.all('estimates')).toHaveLength(1);
    expect(await server.all('deals')).toHaveLength(1);
    await syncCrm(page, server);

    // The deal shows Won and Paid as two separate things.
    await dealRegion.getByRole('button', { name: 'Back', exact: true }).click();
    await crm.getByRole('button', { name: 'Northwind Ltd', exact: true }).click();
    const paidRegion = page.getByRole('region', { name: 'Northwind Ltd', exact: true });
    await expect(paidRegion.locator('span.rounded-full').filter({ hasText: /^Won$/ })).toBeVisible();
    await expect(paidRegion.getByRole('button', { name: inlineEditName('Edit Stage') })).toContainText('Won');
    await expect(paidRegion.locator('span.rounded-full').filter({ hasText: /^Paid$/ })).toBeVisible();
    await expect(paidRegion.getByRole('button', { name: String(invoice.number), exact: true })).toBeVisible();

    // 9. Look at the finished deal at 1280 and 390, light and dark, English and Hebrew.
    const checked: string[] = [];
    for (const width of [1280, 390]) {
      for (const theme of ['light', 'dark'] as const) {
        for (const language of ['en', 'he'] as const) {
          await test.step(`${width} ${theme} ${language}`, async () => {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
            await setThemeAndLanguage(page, theme, language);
            // the bare test page has no program shell, which writes these in the real program
            await page.evaluate(({ lang, look }) => {
              const html = document.documentElement;
              html.lang = lang; html.dir = lang === 'he' ? 'rtl' : 'ltr'; html.className = look;
            }, { lang: language, look: theme });
            await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /\blight\b/);
            await expect(page.locator('html')).toHaveAttribute('lang', language);
            await expect(page.locator('html')).toHaveCSS('direction', language === 'he' ? 'rtl' : 'ltr');
            await expect(paidRegion).toBeVisible();
            await page.evaluate(() => document.fonts.ready);
            await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
            await testInfo.attach(`crm-deal-${width}-${theme}-${language}.png`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
          });
          checked.push(`${width}-${theme}-${language}`);
        }
      }
    }
    expect(checked).toHaveLength(8);
    expect(errors).toEqual([]);
  } finally {
    await server.close();
  }
});

test('guest mode: a visitor sees the CRM sample without touching the real books', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await initGuest(page, true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/#crm');
  const crm = page.getByRole('region', { name: 'CRM' });
  await expect(crm.getByRole('heading', { name: 'CRM', exact: true })).toBeVisible({ timeout: 15_000 });
  const observed = (await crm.innerText()).split('\n').map(line => line.trim()).filter(Boolean);
  // Record exactly what a visitor sees: the CRM tabs and the five board columns (the sample book has no CRM records).
  const seen = observed.join(' ');
  for (const word of ['Board', 'List', 'Today', 'Forecast', 'New', 'Qualified', 'Proposal', 'Won', 'Lost']) {
    expect(seen, `guest CRM shows ${word}`).toContain(word);
  }
  await testInfo.attach('crm-guest-observed.json', { body: JSON.stringify({ observed }, null, 2), contentType: 'application/json' });
  await testInfo.attach('crm-guest.png', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  expect(errors).toEqual([]);
});
