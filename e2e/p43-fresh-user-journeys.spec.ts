import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mountJourney, remountJourney, setLedgerField } from './support/journeyFixture';
import { stockJourneyServer } from './support/stockJourneyServer';
import { openTool } from './support/openTool';
import { rowAction } from './support/rowActions';

/**
 * #1333 P4.3 (OPEN-462): fresh-user journeys through the visible UI only.
 *
 * Each journey signs in as the owner of a new isolated workspace in the local test Postgres,
 * opens the normal app shell, and clicks through the screens a new user sees. No journey opens
 * a screen by hash, mounts a single component by itself, or calls a route to make the product
 * do the work. Server state is read after the clicks only to confirm what the UI saved.
 */

test.use({ reducedMotion: 'reduce', timezoneId: 'UTC' });

const WORKSPACE = () => `p43-${randomUUID()}`;
const button = (name: string | RegExp, root: Page | Locator = page) => root.getByRole('button', { name, exact: true });
const row = (root: Locator, text: string | RegExp) => root.getByRole('row').filter({ hasText: text });

async function openFreshApp(page: Page, workspaceId: string, { emptyBooks = true }: { emptyBooks?: boolean } = {}) {
  const databaseUrl = process.env.LF_TEST_DATABASE_URL;
  if (process.env.CI) expect(databaseUrl, 'CI must run this against the real test Postgres').toBeTruthy();
  test.skip(!databaseUrl, 'Requires isolated test Postgres; set LF_TEST_DATABASE_URL and run db:test-setup.');
  page.setDefaultTimeout(10_000);
  await page.clock.setFixedTime(new Date('2026-04-15T12:00:00Z'));
  const server = await stockJourneyServer(workspaceId, { emptyBooks });
  await mountJourney(page, { workspaceId, ledger: await server.ledger(), mounts: [] });
  page.on('pageerror', e => console.log('PAGEERROR', e.message));
  await page.route('**/api/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const response = await page.request.fetch(`${server.base}${url.pathname}${url.search}`, {
      method: req.method(),
      headers: req.headers(),
      data: req.postDataBuffer() ?? undefined,
    });
    await route.fulfill({ response });
  });
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/useUIStore.ts');
    useUIStore.getState().setSidebarOpen(innerWidth >= 1024);
    document.getElementById('root')!.classList.add('h-[100dvh]', 'w-full', 'overflow-hidden', 'flex', 'flex-col');
  });
  // The full app mounts the feedback widget beside the shell (App.tsx), so the same background mount is kept.
  await remountJourney(page, [
    { module: '/src/core/layout/RootLayout.tsx', exportName: 'RootLayout' },
    { module: '/src/components/support/FeedbackWidget.tsx' },
    { module: '/e2e/support/journeyRuntime.ts', exportName: 'Toaster', props: { position: 'top-right', richColors: true, closeButton: true } },
  ]);
  return server;
}

type Server = Awaited<ReturnType<typeof stockJourneyServer>>;

type JourneyContext = {
  page: Page;
  testInfo: TestInfo;
  server: Server;
  main: Locator;
};

/** Opens one fresh workspace, runs a journey, and always closes the disposable server. */
function journey(name: string, body: (context: JourneyContext) => Promise<void>) {
  test(name, async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    const server = await openFreshApp(page, WORKSPACE());
    const main = page.locator('#main-content');
    try {
      await body({ page, testInfo, server, main });
    } finally {
      await server.close();
    }
  });
}

/** The store update a live subscription would deliver after the server took the change. */
async function refresh(page: Page, server: Server) {
  await server.refresh(page);
  await setLedgerField(page, 'payments', await server.all('payments' as never));
  await setLedgerField(page, 'bankLines', await server.all('bankLines'));
}

async function waitResponse(page: Page, server: Server, method: string, path: string, action: () => Promise<void>) {
  const [reply] = await Promise.all([
    page.waitForResponse(res => res.request().method() === method && new URL(res.url()).pathname.endsWith(path)),
    action(),
  ]);
  if (reply.status() !== 200) throw new Error(`${method} ${path} answered ${reply.status()}: ${await reply.text()}`);
  await refresh(page, server);
  return reply;
}

async function createSentInvoice(page: Page, server: Server, { description = 'Website redesign', amount = '150' } = {}) {
  const main = page.locator('#main-content');
  await openTool(page, 'Sales');
  await expect(button('Estimates', main)).toBeVisible({ timeout: 15_000 });
  await button('Estimates', main).click();
  await button('New Estimate', main).click();
  const form = main.locator('form').filter({ hasText: 'Create New Quote / Estimate' });
  await expect(form).toBeVisible();
  await form.getByLabel('Customer *').selectOption({ label: 'Acme' });
  await form.getByLabel('Description / Project Scope').fill(description);
  await button('Add lines (items, quantities, prices)', form).click();
  await form.getByLabel('Item or description, line 1').fill('Design');
  await form.getByLabel('Quantity, line 1').fill('2');
  await form.getByLabel(/^Price, line 1/).fill(amount);
  await expect(form.getByText('$300.00').first()).toBeVisible();
  await waitResponse(page, server, 'POST', '/commands/estimate.save', () => button('Save Estimate', form).click());
  await expect(form).toHaveCount(0);

  const estimate = (await server.all('estimates'))[0];
  await waitResponse(page, server, 'POST', '/commands/estimate.convert', () => button('Convert to invoice', row(main, estimate.number!)).click());
  const invoice = (await server.all('invoices'))[0];

  await button(`Open the draft invoice for estimate ${estimate.number}`, main).click();
  await expect(page).toHaveURL(new RegExp(`#sales/invoice/${invoice.id}$`));
  await button('Edit invoice', main).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await waitResponse(page, server, 'POST', '/commands/invoice.update', () => button('Send Invoice', dialog).click());
  await expect(dialog).toHaveCount(0);
  expect((await server.all('invoices'))[0].status).toBe('sent');
  return (await server.all('invoices'))[0];
}

async function recordPartialPayment(page: Page, server: Server, invoiceId: string, amount = '100') {
  const main = page.locator('#main-content');
  const paymentLabel = 'Record a payment';
  await button(paymentLabel, main).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: paymentLabel })).toBeVisible();
  await dialog.locator('#pay-amount').fill(amount);
  await dialog.locator('#pay-deposit-acc').selectOption({ index: 0 });
  await button('Apply to oldest first', dialog).click();
  await expect(dialog.locator(`#alloc-${invoiceId}`)).toHaveValue(Number(amount).toFixed(2));
  await waitResponse(page, server, 'POST', '/api/v1/payments', () => button('Record & Post Payment', dialog).click());
  await expect(dialog).toHaveCount(0);
}

async function addQuickEntry(page: Page, server: Server, input: { date: string; description: string; amount: string; category?: string }) {
  const main = page.locator('#main-content');
  const group = main.getByRole('group', { name: 'Add an entry' });
  await expect(group).toBeVisible();
  await group.getByLabel('Entry date').fill(input.date);
  await group.getByLabel('What was it').fill(input.description);
  await group.getByLabel('Amount').fill(input.amount);
  await group.getByLabel('Category').selectOption({ label: input.category || '6000 · Operating Expense' });
  await waitResponse(page, server, 'POST', '/api/v1/transactions', () => button('Add the entry', group).click());
}

async function importBankLine(page: Page, server: Server, csv: string, filename = 'bank-april.csv') {
  const main = page.locator('#main-content');
  await openTool(page, 'Bank Connections');
  await button('Import statement', main).click();
  const importer = page.getByRole('dialog');
  await importer.getByLabel('US bank CSV layout').selectOption('chase-checking');
  await importer.locator('input[type="file"]').setInputFiles({ name: filename, mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const saved = await waitResponse(page, server, 'POST', '/api/v1/transactions/bulk', () => importer.getByRole('button', { name: /Import 1 Entr/ }).click());
  expect(saved.status()).toBe(200);
}

journey('P4.3 fresh user: estimate → invoice → payment', async ({ page, testInfo, server, main }) => {
  expect(await server.all('estimates')).toEqual([]);
  expect(await server.all('invoices')).toEqual([]);
  await openTool(page, 'Sales');
  await expect(button('Estimates', main)).toBeVisible({ timeout: 15_000 });
  await button('Estimates', main).click();
  await button('New Estimate', main).click();
  const form = main.locator('form').filter({ hasText: 'Create New Quote / Estimate' });
  await expect(form).toBeVisible();
  await form.getByLabel('Customer *').selectOption({ label: 'Acme' });
  await form.getByLabel('Description / Project Scope').fill('Website redesign');
  await button('Add lines (items, quantities, prices)', form).click();
  await form.getByLabel('Item or description, line 1').fill('Design');
  await form.getByLabel('Quantity, line 1').fill('2');
  await form.getByLabel(/^Price, line 1/).fill('150');
  await expect(form.getByText('$300.00').first()).toBeVisible();
  await waitResponse(page, server, 'POST', '/commands/estimate.save', () => button('Save Estimate', form).click());
  await expect(form).toHaveCount(0);

  const estimates = await server.all('estimates');
  expect(estimates).toHaveLength(1);
  const estimate = estimates[0];
  expect(estimate).toMatchObject({ status: 'draft', amountCents: 30000, customerName: 'Acme' });
  const estimateRow = row(main, estimate.number!);
  await expect(estimateRow).toBeVisible();

  await waitResponse(page, server, 'POST', '/commands/estimate.convert', () => button('Convert to invoice', estimateRow).click());
  const invoices = await server.all('invoices');
  expect(invoices).toHaveLength(1);
  const invoice = invoices[0];
  expect(invoice).toMatchObject({ status: 'draft', amountCents: 30000, customerName: 'Acme' });
  expect((await server.all('estimates'))[0]).toMatchObject({ status: 'converted' });

  await button(`Open the draft invoice for estimate ${estimate.number}`, main).click();
  await expect(page).toHaveURL(new RegExp(`#sales/invoice/${invoice.id}$`));
  await expect(main.getByRole('heading', { name: `Invoice ${invoice.number}` })).toBeVisible();
  await expect(main.getByText('Acme').first()).toBeVisible();
  await expect(main.getByText('$300.00').first()).toBeVisible();

  await button('Edit invoice', main).click();
  const editDialog = page.getByRole('dialog');
  await expect(editDialog).toBeVisible();
  await waitResponse(page, server, 'POST', '/commands/invoice.update', () => button('Send Invoice', editDialog).click());
  await expect(editDialog).toHaveCount(0);
  expect((await server.all('invoices'))[0].status).toBe('sent');

  const paymentLabel = 'Record a payment';
  await expect(button(paymentLabel, main)).toBeVisible();
  await button(paymentLabel, main).click();
  const paymentDialog = page.getByRole('dialog');
  await expect(paymentDialog.getByRole('heading', { name: paymentLabel })).toBeVisible();
  await expect(paymentDialog.locator('#pay-amount')).toHaveValue('300.00');
  await waitResponse(page, server, 'POST', '/api/v1/payments', () => button('Record & Post Payment', paymentDialog).click());
  await expect(paymentDialog).toHaveCount(0);
  expect((await server.all('invoices'))[0].status).toBe('paid');
  const payments = await server.all('payments' as never) as Array<Record<string, unknown>>;
  expect(payments).toMatchObject([{ amountCents: 30000, direction: 'received' }]);
  await expect(main.getByText('$300.00').first()).toBeVisible();

  await page.screenshot({ path: testInfo.outputPath('p43-estimate-payment.png'), fullPage: true });
});

journey('P4.3 fresh user: partial payment and bank reconciliation', async ({ page, server, main }) => {
  const invoice = await createSentInvoice(page, server);
  await recordPartialPayment(page, server, invoice.id, '100');

  expect((await server.all('invoices'))[0]).toMatchObject({ amountCents: 30000, status: 'partially_paid' });
  expect(await server.all('payments' as never)).toMatchObject([{ amountCents: 10000, direction: 'received' }]);
  await expect(main.getByText('$200.00').first()).toBeVisible();

  const csv = [
    'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #',
    'CREDIT,04/15/2026,CLIENT PAYMENT INV,100.00,ACH_CREDIT,1100.00,',
    '',
  ].join('\n');
  await importBankLine(page, server, csv);
  const bankLines = await server.all('bankLines');
  expect(bankLines).toMatchObject([{ date: '2026-04-15', description: 'CLIENT PAYMENT INV', amountCents: 10000, status: 'pending' }]);

  await openTool(page, 'Reconcile');
  await expect(main.getByText('Bank statement lines')).toBeVisible();
  await expect(main.getByText('Ledger entries')).toBeVisible();
  await main.getByRole('button', { name: /CLIENT PAYMENT INV/ }).first().click();

  const paymentTx = (await server.all('transactions')).find(t => (t.metadata as { type?: string } | undefined)?.type === 'payment-posting')!;
  expect(paymentTx).toBeTruthy();
  const ledgerEntry = main.getByRole('button').filter({ hasText: paymentTx.description }).first();
  await expect(ledgerEntry).toBeVisible();
  await ledgerEntry.click();
  await expect(button('Confirm match', main)).toBeVisible();
  await waitResponse(page, server, 'POST', '/api/v1/transactions/reconcile', () => button('Confirm match', main).click());

  const matched = await server.all('bankLines');
  expect(matched).toMatchObject([{ status: 'matched', matchedTransactionId: paymentTx.id }]);
  expect((await server.all('transactions')).find(t => t.id === paymentTx.id)!.status).toBe('reconciled');
  await expect(main.getByText('100% of bank lines matched')).toBeVisible();
});

journey('P4.3 fresh user: vendor bill with upload and payment', async ({ page, server, main }) => {
  await openTool(page, 'Purchases');
  await button('Record Bill', main).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Record New Bill' })).toBeVisible();
  await dialog.locator('#bill-vendor').selectOption({ label: 'Oak Supply' });
  await dialog.locator('#bill-date').fill('2026-04-12');
  await dialog.locator('#bill-split-desc-0').fill('Office supplies');
  await dialog.locator('#bill-split-acc-0').selectOption({ label: 'Operating Expense' });
  await dialog.locator('#bill-split-amount-0').fill('240');
  const receipt = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
  await dialog.locator('#bill-file-upload').setInputFiles({ name: 'oak-receipt.pdf', mimeType: 'application/pdf', buffer: receipt });
  await expect(dialog.getByText('oak-receipt.pdf')).toBeVisible();

  await waitResponse(page, server, 'POST', '/commands/bill.create', () => button('Save & Close', dialog).click());
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await server.all('documents' as never)).length).toBe(1);
  await refresh(page, server);

  const bills = await server.all('bills');
  expect(bills).toHaveLength(1);
  const bill = bills[0];
  expect(bill).toMatchObject({ vendorName: 'Oak Supply', amountCents: 24000, status: 'pending' });
  expect(bill.number).toBeTruthy();
  const documents = await server.all('documents' as never) as Array<Record<string, unknown>>;
  expect(documents[0]).toMatchObject({ linkedCollection: 'bills', linkedId: bill.id, name: 'oak-receipt.pdf' });
  const billRow = row(main, bill.number!);
  await expect(billRow).toBeVisible();
  await expect(button('Pay', billRow)).toHaveCount(0);

  // A fresh owner still has to approve the bill before Pay appears.
  await (await rowAction(page, billRow, `Edit bill ${bill.number}`)).click();
  const editDialog = page.getByRole('dialog');
  await expect(editDialog.getByRole('heading', { name: `Edit bill ${bill.number}` })).toBeVisible();
  await waitResponse(page, server, 'POST', '/commands/bill.update', () => button('Approve Bill', editDialog).click());
  await expect(editDialog).toHaveCount(0);
  expect((await server.all('bills'))[0].status).toBe('approved');

  const pay = await rowAction(page, billRow, 'Pay');
  await expect(pay).toBeVisible();
  await pay.click();
  const paymentDialog = page.getByRole('dialog');
  await expect(paymentDialog.getByRole('heading', { name: 'Pay Vendor Bill' })).toBeVisible();
  await expect(paymentDialog.locator('#pay-amount')).toHaveValue('240.00');
  await button('Apply to oldest first', paymentDialog).click();
  await waitResponse(page, server, 'POST', '/api/v1/payments', () => button('Record & Post Payment', paymentDialog).click());
  await expect(paymentDialog).toHaveCount(0);
  expect((await server.all('bills'))[0].status).toBe('paid');
  expect(await server.all('payments' as never)).toMatchObject([{ amountCents: 24000, direction: 'made' }]);
});

journey('P4.3 fresh user: correct a posted entry', async ({ page, server, main }) => {
  await openTool(page, 'Transactions');
  await expect(main.getByRole('heading', { name: 'Journal Entries' })).toBeVisible();
  await addQuickEntry(page, server, { date: '2026-04-12', description: 'Old printer repair', amount: '45.50' });
  const tx = (await server.all('transactions'))[0];
  expect(tx).toMatchObject({ description: 'Old printer repair', totalAmountCents: 4550 });

  await expect(main.getByRole('checkbox', { name: 'Select transaction Old printer repair' })).toBeVisible();
  const editLabel = 'Edit Transaction Details';
  await main.getByRole('button', { name: editLabel }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: editLabel })).toBeVisible();
  await expect(dialog.getByLabel('Description')).toHaveValue('Old printer repair');
  await dialog.getByLabel('Description').fill('Printer repair (corrected supplier)');
  await waitResponse(page, server, 'PUT', `/api/v1/transactions/${tx.id}`, () => button('Save changes', dialog).click());
  await expect(dialog).toHaveCount(0);

  const corrected = (await server.all('transactions')).find(t => t.id === tx.id)!;
  expect(corrected.description).toBe('Printer repair (corrected supplier)');
  expect(corrected.totalAmountCents, 'correcting the wording does not change the money').toBe(4550);
  await expect(main.getByRole('checkbox', { name: 'Select transaction Printer repair (corrected supplier)' })).toBeVisible();
});

journey('P4.3 fresh user: customer statement shows the open balance', async ({ page, server, main }) => {
  const invoice = await createSentInvoice(page, server);
  await recordPartialPayment(page, server, invoice.id, '100');

  await openTool(page, 'Reports');
  await expect(main.getByRole('heading', { name: 'Reports' })).toBeVisible();
  await main.locator('summary').filter({ hasText: 'Report:' }).click();
  await main.getByLabel('Search reports').fill('Account Statement');
  await main.locator('#report-picker-select').selectOption('statement');
  await expect(main.getByRole('region', { name: 'Statement activity' })).toBeVisible();
  await main.getByLabel('Select Customer').selectOption({ label: 'Acme' });
  await expect(main.getByText('STATEMENT OF ACCOUNT')).toBeVisible();
  await expect(main.getByText('Ending Outstanding Balance')).toBeVisible();
  await expect(main.getByText('$200.00').first()).toBeVisible();
  await expect(main.getByText(invoice.number!)).toBeVisible();
});

journey('P4.3 fresh user: find an old transaction by search', async ({ page, server, main }) => {
  await openTool(page, 'Transactions');
  await expect(main.getByRole('heading', { name: 'Journal Entries' })).toBeVisible();
  await addQuickEntry(page, server, { date: '2025-11-03', description: 'Old printer repair', amount: '45.50' });
  await addQuickEntry(page, server, { date: '2026-04-14', description: 'Recent courier', amount: '18.00' });

  const search = main.locator('input[aria-label*="Search entries"]');
  await search.fill('Old printer repair');
  const oldCheck = main.getByRole('checkbox', { name: 'Select transaction Old printer repair' });
  // Finding: Transactions opens with a this-year filter, so a 2025 entry is hidden even when the words match.
  await expect(main.getByText('No entries match your search and filters.')).toBeVisible();
  await expect(main.getByRole('button', { name: 'Remove From: 2026-01-01 filter' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Remove To: 2026-12-31 filter' })).toBeVisible();
  await main.getByRole('button', { name: 'Remove From: 2026-01-01 filter' }).click();
  await main.getByRole('button', { name: 'Remove To: 2026-12-31 filter' }).click();
  await expect(oldCheck).toBeVisible();
  await expect(main.getByRole('checkbox', { name: 'Select transaction Recent courier' })).toHaveCount(0);

  // A bare decimal amount finds the entry, the same as = 45.50.
  await search.fill('45.50');
  await expect(oldCheck).toBeVisible();
  await search.fill('= 45.50');
  await expect(oldCheck).toBeVisible();
  await main.getByRole('button', { name: 'Edit Transaction Details' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Description')).toHaveValue('Old printer repair');
});

journey('P4.3 fresh user: find an unfamiliar enabled tool', async ({ page, main }) => {
  const recurringLabel = 'Recurring Transactions';
  await openTool(page, recurringLabel);
  await expect(main.getByRole('heading', { name: recurringLabel })).toBeVisible();
  await expect(main.getByText('No recurring invoices or entries yet')).toBeVisible();
});

journey('P4.3 fresh user: report a missing feature', async ({ page, server }) => {
  await page.getByRole('button', { name: 'Send feedback', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Send feedback' })).toBeVisible();
  await dialog.getByLabel('A tool or feature is missing').check();
  await dialog.getByLabel('What tool or feature do you need, and what would you use it for?')
    .fill('A mileage tracker for a bicycle courier run. I would log trips and bill them to customers.');
  const saved = await waitResponse(page, server, 'POST', '/commands/support.ticket', () => button('Send', dialog).click());
  expect(saved.status()).toBe(200);
  await expect(dialog).toHaveCount(0);

  const tickets = await server.all('supportTickets' as never) as Array<Record<string, unknown>>;
  expect(tickets).toHaveLength(1);
  expect(tickets[0]).toMatchObject({ status: 'open' });
  expect(String(tickets[0].subject)).toContain('Missing tool:');
  const messages = await server.all('supportMessages' as never) as Array<Record<string, unknown>>;
  expect(messages).toHaveLength(1);
  expect(String(messages[0].body)).toContain('Type: Missing tool');
  expect(String(messages[0].body)).toContain('bicycle courier run');
});

journey('P3.7 feedback: a misspelt wish finds the tool, the words stay until the person says that was it', async ({ page, main, server }) => {
  const open = page.getByRole('button', { name: 'Send feedback', exact: true }).first();
  const dialog = page.getByRole('dialog', { name: 'Send feedback' });
  const words = 'Where is a way to send estimtes to a customer';
  const typed = dialog.getByLabel('What tool or feature do you need, and what would you use it for?');
  const found = dialog.getByRole('listitem').filter({ hasText: 'Estimates & Quotes' });

  await open.click();
  await dialog.getByLabel('A tool or feature is missing').check();
  await typed.fill(words);
  await expect(found).toBeVisible();
  await found.getByRole('button', { name: 'Add to my shortcuts' }).click();
  await expect(found.getByRole('button', { name: 'Add to my shortcuts' })).toHaveCount(0);
  await found.getByRole('button', { name: 'Open feature' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(main.getByRole('heading', { name: 'Estimates & Quotes' })).toBeVisible();

  await open.click();
  await expect(typed).toHaveValue(words);
  const saved = await waitResponse(page, server, 'POST', '/commands/support.ticket', () => button('That was it', found).click());
  expect(saved.status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  await open.click();
  await expect(dialog.getByLabel('What happened?')).toHaveValue('');

  const tickets = await server.all('supportTickets' as never) as Array<Record<string, unknown>>;
  expect(tickets).toHaveLength(1);
  expect(tickets[0]).toMatchObject({ status: 'resolved', unreadForAdmin: false });
  expect(String(tickets[0].subject)).toContain('Estimates & Quotes');
  const messages = await server.all('supportMessages' as never) as Array<Record<string, unknown>>;
  expect(JSON.stringify(messages)).not.toContain('estimtes');
});

journey('Appwalk APW-01: a new invoice is provisional, reserved once before a refused save, and retried with the same number', async ({ page, server, main }) => {
  const nextNumberRequests: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() === 'POST' && url.pathname.endsWith('/next-number')) nextNumberRequests.push(url.pathname);
  });
  let createCalls = 0;
  await page.route('**/api/v1/commands/invoice.create', async route => {
    createCalls += 1;
    if (createCalls === 1) {
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ status: 'error', message: 'Refused for this test: the credit check did not pass.' }) });
      return;
    }
    await route.fallback();
  });

  await openTool(page, 'Sales');
  await expect(button('Estimates', main)).toBeVisible({ timeout: 15_000 });
  await button('Invoices', main).click();
  await button('Add Invoice', main).click();
  const dialog = page.getByRole('dialog', { name: 'New invoice', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.locator('summary').filter({ hasText: 'More options' }).click();
  const numberField = dialog.locator('#inv-number');
  await expect(numberField).toHaveValue('INV-…');
  expect(nextNumberRequests, 'opening the form reserves no number').toHaveLength(0);

  await dialog.locator('#inv-customer').fill('Acme');
  await dialog.locator('#inv-item-desc-0').fill('Fictional bookkeeping');
  await dialog.locator('#inv-item-qty-0').fill('1');
  await dialog.locator('#inv-item-rate-0').fill('125');
  await dialog.locator('#inv-item-acc-0').fill('Sales');
  await expect(dialog.getByText('$125.00').first()).toBeVisible();

  const firstReply = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname.endsWith('/commands/invoice.create'));
  await button('Save & Close', dialog).click();
  expect((await firstReply).status()).toBe(409);
  await expect(dialog).toBeVisible();
  await expect(numberField).not.toHaveValue('INV-…');
  const reservedNumber = (await numberField.inputValue()).trim();
  expect(reservedNumber).not.toBe('');
  expect(nextNumberRequests, 'the refused save reserved the number once').toHaveLength(1);

  const retryReply = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname.endsWith('/commands/invoice.create'));
  await button('Save & Close', dialog).click();
  expect((await retryReply).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  expect(createCalls).toBe(2);
  expect(nextNumberRequests, 'the retry reuses the reserved number').toHaveLength(1);
  const invoices = await server.all('invoices');
  expect(invoices).toHaveLength(1);
  expect(invoices[0].number).toBe(reservedNumber);
});

journey('Appwalk APW-02: a payment and a void keep the stored customer balance equal to the invoice open amount', async ({ page, server }) => {
  const invoice = await createSentInvoice(page, server);
  await recordPartialPayment(page, server, invoice.id, '100');

  const afterPayment = (await server.all('invoices'))[0];
  expect(afterPayment).toMatchObject({ amountCents: 30000, amountPaidCents: 10000, status: 'partially_paid' });
  const openAfterPayment = afterPayment.amountCents - (afterPayment.amountPaidCents || 0);
  expect(openAfterPayment).toBe(20000);
  await expect.poll(async () => (await server.all('customers')).find(c => c.name === 'Acme')?.balanceCents).toBe(openAfterPayment);

  const payment = (await server.all('payments' as never))[0] as { id: string; status: string };
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Payment of $100.00 recorded successfully!' }).first();
  await expect(toast).toBeVisible();
  await waitResponse(page, server, 'POST', `/api/v1/payments/${payment.id}/void`, () => toast.getByRole('button', { name: 'Undo', exact: true }).click());

  const afterVoid = (await server.all('invoices'))[0];
  expect(afterVoid.amountPaidCents).toBe(0);
  const openAfterVoid = afterVoid.amountCents - (afterVoid.amountPaidCents || 0);
  expect(openAfterVoid).toBe(30000);
  await expect.poll(async () => (await server.all('customers')).find(c => c.name === 'Acme')?.balanceCents).toBe(openAfterVoid);
  expect((await server.all('payments' as never)).find(p => p.id === payment.id)).toMatchObject({ status: 'void' });
});

journey('Appwalk APW-04: editing a partly paid invoice is refused with the real reason and the next step', async ({ page, server, main }) => {
  const invoice = await createSentInvoice(page, server);
  await recordPartialPayment(page, server, invoice.id, '100');

  await button('Edit invoice', main).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('#inv-item-rate-0').fill('160');
  await expect(dialog.getByText('$320.00').first()).toBeVisible();

  const [reply] = await Promise.all([
    page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname.endsWith('/commands/invoice.update')),
    button('Save & Close', dialog).click(),
  ]);
  expect(reply.status()).toBe(409);
  await expect(dialog).toBeVisible();
  const refusal = page.locator('[data-sonner-toast]').filter({ hasText: /Cannot change the total of a paid or partially paid invoice/i });
  await expect(refusal).toBeVisible();
  await expect(refusal).toContainText(/Cannot change the total of a paid or partially paid invoice/i);
  await expect(refusal).toContainText(/Void or unapply payments, credits, or write-offs first/i);
  expect((await server.all('invoices'))[0]).toMatchObject({ amountCents: 30000, amountPaidCents: 10000, status: 'partially_paid' });
});
