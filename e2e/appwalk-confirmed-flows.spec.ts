import { test, expect, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { mountJourney } from './support/journeyFixture';
import {
  addQuickEntry,
  createInvoiceAndWait,
  openScreenAndWaitForData,
  recordPartialPayment,
  setDesktopViewport,
  startDownload,
  todayISO,
  waitResponse,
  withFreshWorkspace,
} from './support/workspaceJourney';

/**
 * The flows Jakub's Appwalk run confirmed, kept as our own Playwright tests:
 *  1. create an invoice and post it;
 *  2. partially pay it and see the balance and status update;
 *  3. edit a draft invoice;
 *  4. reverse a journal entry and check the entries list;
 *  5. open the sample/guest book;
 *  6. run an export backup.
 *
 * Every server-backed journey uses a fresh isolated workspace in the local test Postgres.
 * The guest book and the backup export use the app's browser-only fixture, with no live
 * site and no real workspace. Dates come from today or the current year, never a fixed year.
 */

test.use({ timezoneId: 'UTC', reducedMotion: 'reduce' });

const button = (root: Page | Locator, name: string | RegExp) => root.getByRole('button', { name, exact: true });
const row = (root: Locator, text: string | RegExp) => root.getByRole('row').filter({ hasText: text });
const metricCard = (main: Locator, label: string) =>
  main.locator('p').filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).locator('..');

test('Appwalk flow: create an invoice and post it', async ({ page }) => {
  test.setTimeout(90_000);
  await withFreshWorkspace(page, `appwalk-invoice-${randomUUID()}`, async ({ server, main }) => {
    const description = `Appwalk confirmed invoice ${randomUUID().slice(0, 8)}`;
    const invoice = await createInvoiceAndWait(page, server, { action: 'send', description, rate: '125' });

    expect(invoice.number, 'the server assigns the invoice number').toBeTruthy();
    expect(invoice).toMatchObject({ status: 'sent', amountCents: 12500, customerName: 'Acme' });

    const invoiceRow = row(main, invoice.number!);
    await expect(invoiceRow).toBeVisible();
    await expect(invoiceRow).toContainText('Acme');
    await expect(invoiceRow).toContainText('$125.00');
    await expect(invoiceRow).toContainText(/sent/i);

    const posted = (await server.all('transactions')).filter(t =>
      t.reference === invoice.number || (t.metadata as Record<string, unknown> | undefined)?.invoiceId === invoice.id);
    expect(posted.length, 'posting the invoice records a ledger entry').toBeGreaterThan(0);
    expect(posted[0].totalAmountCents).toBe(12500);
    expect((posted[0].lines || []).reduce((sum, line) => sum + line.amountCents, 0), 'the entry balances').toBe(0);
  });
});

test('Appwalk flow: partially pay an invoice and see the balance and status update', async ({ page }) => {
  test.setTimeout(90_000);
  await withFreshWorkspace(page, `appwalk-partial-${randomUUID()}`, async ({ server, main }) => {
    const description = `Appwalk partial payment ${randomUUID().slice(0, 8)}`;
    const invoice = await createInvoiceAndWait(page, server, { action: 'send', description, rate: '300' });
    await button(main, invoice.number!).click();
    await expect(main.getByRole('heading', { name: `Invoice ${invoice.number}` })).toBeVisible();
    await expect(metricCard(main, 'Still due')).toContainText('$300.00');
    await expect(metricCard(main, 'Status')).toContainText(/sent/i);

    await recordPartialPayment(page, server, invoice.id, '100');

    const paid = (await server.all('invoices'))[0];
    expect(paid).toMatchObject({ amountCents: 30000, amountPaidCents: 10000, status: 'partially_paid' });
    await expect(metricCard(main, 'Paid')).toContainText('$100.00');
    await expect(metricCard(main, 'Still due')).toContainText('$200.00');
    await expect(metricCard(main, 'Status')).toContainText(/partially paid/i);
    expect((await server.all('payments' as never)).length, 'one partial payment is saved').toBe(1);
  });
});

test('Appwalk flow: edit a draft invoice', async ({ page }) => {
  test.setTimeout(90_000);
  await withFreshWorkspace(page, `appwalk-draft-${randomUUID()}`, async ({ server, main }) => {
    const before = `Appwalk draft before edit ${randomUUID().slice(0, 8)}`;
    const after = `Appwalk draft after edit ${randomUUID().slice(0, 8)}`;
    const invoice = await createInvoiceAndWait(page, server, { action: 'draft', description: before, rate: '80' });
    expect(invoice).toMatchObject({ status: 'draft', amountCents: 8000 });
    expect(invoice.number).toBeTruthy();

    await button(main, invoice.number!).click();
    await expect(main.getByRole('heading', { name: `Invoice ${invoice.number}` })).toBeVisible();
    await expect(metricCard(main, 'Status')).toContainText(/draft/i);

    await button(main, 'Edit invoice').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('#inv-item-desc-0').fill(after);
    await dialog.locator('#inv-item-rate-0').fill('95');
    await expect(dialog.getByText('$95.00').first()).toBeVisible();
    await waitResponse(page, server, 'POST', '/commands/invoice.update', () => button(dialog, 'Save Draft').click());
    await expect(dialog).toHaveCount(0);

    const updated = (await server.all('invoices'))[0];
    expect(updated).toMatchObject({ number: invoice.number, status: 'draft', amountCents: 9500, customerName: 'Acme' });
    const item = Array.isArray(updated.items) ? updated.items[0] as { description?: string; amountCents?: number } : undefined;
    expect(item).toMatchObject({ description: after, amountCents: 9500 });
    await expect(main.getByText(after, { exact: true }).first()).toBeVisible();
    await expect(main.getByText('$95.00').first()).toBeVisible();
  });
});

test('Appwalk flow: reverse a journal entry and check the entries list', async ({ page }) => {
  test.setTimeout(90_000);
  await withFreshWorkspace(page, `appwalk-reverse-${randomUUID()}`, async ({ server, main }) => {
    await openScreenAndWaitForData(page, 'Transactions', main.locator('[data-testid="filtered-totals-bar"]'));
    await expect(main.getByRole('heading', { name: 'Journal Entries' })).toBeVisible({ timeout: 15_000 });
    await expect(main.locator('[data-testid="filtered-totals-bar"]')).toBeVisible();

    const description = `Appwalk reversal entry ${randomUUID().slice(0, 8)}`;
    await addQuickEntry(page, server, { date: todayISO(), description, amount: '45.50' });
    const original = (await server.all('transactions')).find(t => t.description === description);
    expect(original, 'the quick entry is saved').toBeTruthy();
    expect(original).toMatchObject({ totalAmountCents: 4550 });
    await expect(main.getByRole('checkbox', { name: `Select transaction ${description}` })).toBeVisible();

    await waitResponse(page, server, 'POST', `/api/v1/transactions/${original!.id}/reverse`, () =>
      button(main, 'Reverse transaction').click());

    const entries = await server.all('transactions');
    expect(entries).toHaveLength(2);
    const reversal = entries.find(t => t.id !== original!.id)!;
    const reversedOriginal = entries.find(t => t.id === original!.id)!;
    expect(reversedOriginal.reversalEventId).toBe(reversal.id);
    expect(reversal).toMatchObject({
      description: `Reversal of ${description}`,
      type: 'reversal',
      totalAmountCents: 4550,
    });
    expect((reversal.metadata as Record<string, unknown>).isReversal).toBe(true);
    expect((reversal.metadata as Record<string, unknown>).reversesTxId).toBe(original!.id);
    expect((reversal.lines || []).reduce((sum, line) => sum + line.amountCents, 0), 'the reversal balances').toBe(0);

    await expect(main.getByRole('checkbox', { name: `Select transaction ${description}` })).toBeVisible();
    await expect(main.getByRole('checkbox', { name: `Select transaction ${reversal.description}` })).toBeVisible();
    await expect(main.getByText(reversal.description, { exact: true })).toBeVisible();
  });
});

test('Appwalk flow: open the sample/guest book', async ({ page }) => {
  test.setTimeout(90_000);
  await setDesktopViewport(page);
  await page.addInitScript(() => {
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
  });
  await page.goto('/');
  await button(page, 'Continue as Guest').click();
  const sampleStatus = page.getByRole('status', { name: 'Sample company' });
  await expect(sampleStatus).toBeVisible({ timeout: 30_000 });
  await expect(sampleStatus).toContainText('Sample company — sign up to keep your own');

  await openScreenAndWaitForData(page, 'Help & Guide', page.getByRole('button', { name: 'First month & demo', exact: true }));
  await button(page, 'First month & demo').click();
  await expect(page.getByRole('heading', { name: '1-Year Country Sample Books (Israel & US) & Tester Reset' })).toBeVisible();
  await button(page, 'Five shops').click();
  const loaded = page.getByRole('status').filter({ hasText: /^Loaded sample book: Five shops/ });
  await expect(loaded).toBeVisible();
  const count = Number((await loaded.innerText()).match(/\((\d+) entries\)/)?.[1]);
  expect(count, 'the sample book opens with entries').toBeGreaterThan(0);
});

const sha256 = (text: string) => createHash('sha256').update(new TextEncoder().encode(text)).digest('hex');

test('Appwalk flow: run an export backup', async ({ page }) => {
  test.setTimeout(90_000);
  await setDesktopViewport(page);
  const workspace = `appwalk-backup-${randomUUID()}`;
  const year = new Date().getFullYear();
  const accounts = [
    { id: 'apw-cash', uid: 'journey-user', workspaceId: workspace, code: '1000', name: 'Cash', type: 'asset', category: 'Cash', openingBalanceCents: 100000 },
    { id: 'apw-recv', uid: 'journey-user', workspaceId: workspace, code: '1200', name: 'Accounts Receivable', type: 'asset', category: 'Receivables', openingBalanceCents: 0 },
    { id: 'apw-equity', uid: 'journey-user', workspaceId: workspace, code: '3000', name: 'Retained Earnings', type: 'equity', category: 'Equity', openingBalanceCents: 100000 },
    { id: 'apw-rev', uid: 'journey-user', workspaceId: workspace, code: '4000', name: 'Sales', type: 'income', category: 'Revenue', openingBalanceCents: 0 },
    { id: 'apw-exp', uid: 'journey-user', workspaceId: workspace, code: '6000', name: 'Office Expense', type: 'expense', category: 'Expense', openingBalanceCents: 0 },
  ];
  const transactions = [
    {
      id: 'apw-t1', uid: 'journey-user', workspaceId: workspace, date: `${year}-01-05`, description: 'Fictional sale to Acme',
      status: 'completed', type: 'actual', totalAmountCents: 36000, currency: 'USD',
      lines: [{ accountId: 'apw-recv', amountCents: 36000 }, { accountId: 'apw-rev', amountCents: -36000 }],
    },
    {
      id: 'apw-t2', uid: 'journey-user', workspaceId: workspace, date: `${year}-01-10`, description: 'Fictional office rent',
      status: 'completed', type: 'actual', totalAmountCents: 6000, currency: 'USD',
      lines: [{ accountId: 'apw-exp', amountCents: 6000 }, { accountId: 'apw-cash', amountCents: -6000 }],
    },
  ];
  const body = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    workspace: { id: workspace, name: 'Appwalk Books', currency: 'USD', lockDate: null },
    transactions,
    accounts,
    metadata: {
      transactionCount: transactions.length,
      counts: { transactions: transactions.length, accounts: accounts.length },
      currency: 'USD',
      serverAuthoritative: true,
    },
  };
  const payload = { ...body, metadata: { ...body.metadata, checksum: sha256(JSON.stringify(body)) } };
  const fileChecksum = (text: string) => {
    const parsed = JSON.parse(text) as { metadata?: Record<string, unknown> };
    if (parsed.metadata) delete parsed.metadata.checksum;
    return sha256(JSON.stringify(parsed));
  };

  const { errors } = await mountJourney(page, {
    workspaceId: workspace,
    ledger: { accounts, transactions, customers: [], vendors: [], invoices: [], bills: [], payments: [] },
    mounts: [{ module: '/src/components/platform/settings/BackupExportSettings.tsx' }],
    api: request => request.url.includes(`/api/v1/workspaces/${workspace}/export`) ? { json: payload } : null,
  });
  await expect(page.getByRole('heading', { name: 'Backup & Export' })).toBeVisible();
  const download = await startDownload(page, page.getByRole('button', { name: /Export JSON Backup/ }));
  expect(download.suggestedFilename()).toMatch(new RegExp(`^ledgerflow-backup-${workspace}-\\d{4}-\\d{2}-\\d{2}\\.json$`));
  const path = await download.path();
  expect(path, 'the file must land on disk').toBeTruthy();
  const text = fs.readFileSync(path!, 'utf8');
  const exported = JSON.parse(text) as { schemaVersion: number; transactions: Array<{ id: string; date: string }>; accounts: unknown[]; metadata: { checksum: string } };
  expect(exported.schemaVersion).toBe(1);
  expect(exported.transactions.map(t => t.id)).toEqual(transactions.map(t => t.id));
  expect(exported.transactions.map(t => t.date)).toEqual(transactions.map(t => t.date));
  expect(exported.accounts).toHaveLength(accounts.length);
  expect(exported.metadata.checksum).toBe(fileChecksum(text));
  await expect.poll(() => page.evaluate(id => localStorage.getItem(`ledgerflow:last_backup:${id}`), workspace)).not.toBeNull();
  expect(errors).toEqual([]);
});
