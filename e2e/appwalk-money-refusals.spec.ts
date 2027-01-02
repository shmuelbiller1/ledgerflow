import { test, expect, type Dialog, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  addDays,
  createInvoiceAndWait,
  todayISO,
  withFreshWorkspace,
  type WorkspaceServer,
} from './support/workspaceJourney';

/**
 * Appwalk money refusals (APW-14):
 *   1. posting an invoice with no meaningful lines;
 *   2. a quantity of 0 on an ordinary invoice line;
 *   3. a negative quantity on an ordinary invoice line (it belongs on a credit note).
 *
 * Each test works in a fresh fictional workspace in the local test Postgres. It first saves a
 * real draft invoice, then tries the refused action on a new invoice. The refusal must show its
 * plain message on the screen, and the saved draft's total must read back unchanged afterwards.
 */

test.use({ timezoneId: 'UTC', reducedMotion: 'reduce' });

const button = (root: Page | Locator, name: string | RegExp) => root.getByRole('button', { name, exact: true });
const metricCard = (main: Locator, label: string) =>
  main.locator('p').filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).locator('..');

const BASELINE_RATE = '125';
const BASELINE_CENTS = 12500;
const ZERO_QUANTITY_MESSAGE = 'Each invoice line needs a quantity greater than zero, because a line with quantity 0 adds 0.00 to the invoice';
const NEGATIVE_QUANTITY_MESSAGE = 'An invoice line cannot have a negative quantity. A negative quantity goes to a credit note; enter a quantity greater than zero on this invoice.';
const NO_LINE_MESSAGE = 'Add at least one line with a description or an amount before posting this invoice, or save it as a draft.';

async function createDraftBaseline(page: Page, server: WorkspaceServer, label: string) {
  const description = `Refusal baseline ${label} ${randomUUID().slice(0, 8)}`;
  const invoice = await createInvoiceAndWait(page, server, { action: 'draft', description, rate: BASELINE_RATE });
  expect(invoice, 'the baseline draft invoice is saved with its real total').toMatchObject({
    status: 'draft',
    amountCents: BASELINE_CENTS,
    customerName: 'Acme',
  });
  expect(invoice.number, 'the server assigns the invoice number').toBeTruthy();
  return invoice;
}

async function openNewInvoice(page: Page, main: Locator) {
  await expect(button(main, 'Invoices')).toBeVisible({ timeout: 15_000 });
  await button(main, 'Invoices').click();
  await button(main, 'Add Invoice').click();
  const dialog = page.getByRole('dialog', { name: 'New invoice', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function fillInvoiceHeader(dialog: Locator) {
  const date = todayISO();
  await dialog.locator('#inv-customer').fill('Acme');
  await dialog.locator('#inv-date').fill(date);
  await dialog.locator('#inv-due-date').fill(addDays(date, 30));
}

async function closeRefusedDialog(page: Page) {
  const dialog = page.getByRole('dialog');
  const acceptDiscard = (confirm: Dialog) => { void confirm.accept(); };
  page.on('dialog', acceptDiscard);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  page.off('dialog', acceptDiscard);
}

async function assertDraftTotalUnchanged(page: Page, server: WorkspaceServer, main: Locator, baseline: { id: string; number?: string | null }) {
  const invoices = await server.all('invoices');
  expect(invoices, 'the refused action created no invoice and left the only draft in place').toHaveLength(1);
  expect(invoices[0]).toMatchObject({
    id: baseline.id,
    number: baseline.number,
    status: 'draft',
    amountCents: BASELINE_CENTS,
  });

  const postedForDraft = (await server.all('transactions')).filter(transaction =>
    transaction.reference === baseline.number
    || (transaction.metadata as Record<string, unknown> | undefined)?.invoiceId === baseline.id);
  expect(postedForDraft, 'the draft still has no ledger entry, so no money moved').toHaveLength(0);

  await main.getByRole('button', { name: baseline.number!, exact: true }).click();
  await expect(main.getByRole('heading', { name: `Invoice ${baseline.number}` })).toBeVisible();
  await expect(metricCard(main, 'Invoice total'), 'the saved invoice total reads back unchanged').toContainText('$125.00');
}

test('Appwalk refusal: posting an invoice with no meaningful lines is refused on the screen', async ({ page }) => {
  test.setTimeout(90_000);
  await withFreshWorkspace(page, `appwalk-refusal-empty-${randomUUID()}`, async ({ server, main }) => {
    const baseline = await createDraftBaseline(page, server, 'empty');
    const dialog = await openNewInvoice(page, main);
    await fillInvoiceHeader(dialog);

    await button(dialog, 'Send Invoice').click();

    const error = dialog.locator('#inv-item-desc-0-error');
    await expect(error, 'the screen tells the person what to add before posting').toBeVisible();
    await expect(error).toHaveText(NO_LINE_MESSAGE);
    await expect(dialog, 'the form stays open with the refused input').toBeVisible();

    await closeRefusedDialog(page);
    await assertDraftTotalUnchanged(page, server, main, baseline);
  });
});

test('Appwalk refusal: a quantity of 0 on an ordinary line is refused on the screen', async ({ page }) => {
  test.setTimeout(90_000);
  await withFreshWorkspace(page, `appwalk-refusal-zero-${randomUUID()}`, async ({ server, main }) => {
    const baseline = await createDraftBaseline(page, server, 'zero');
    const dialog = await openNewInvoice(page, main);
    await fillInvoiceHeader(dialog);
    await dialog.locator('#inv-item-desc-0').fill(`Zero quantity attempt ${randomUUID().slice(0, 8)}`);
    await dialog.locator('#inv-item-qty-0').fill('0');
    await dialog.locator('#inv-item-rate-0').fill('10');
    await dialog.locator('#inv-item-acc-0').fill('Sales');

    await button(dialog, 'Send Invoice').click();

    const error = dialog.locator('#inv-item-qty-0-error');
    await expect(error, 'the screen explains why quantity 0 cannot be saved').toBeVisible();
    await expect(error).toHaveText(ZERO_QUANTITY_MESSAGE);
    await expect(dialog, 'the form stays open with the refused input').toBeVisible();

    await closeRefusedDialog(page);
    await assertDraftTotalUnchanged(page, server, main, baseline);
  });
});

test('Appwalk refusal: a negative quantity goes to a credit note, not an invoice line', async ({ page }) => {
  test.setTimeout(90_000);
  await withFreshWorkspace(page, `appwalk-refusal-negative-${randomUUID()}`, async ({ server, main }) => {
    const baseline = await createDraftBaseline(page, server, 'negative');
    const dialog = await openNewInvoice(page, main);
    await fillInvoiceHeader(dialog);
    await dialog.locator('#inv-item-desc-0').fill(`Negative quantity attempt ${randomUUID().slice(0, 8)}`);
    await dialog.locator('#inv-item-qty-0').fill('-1');
    await dialog.locator('#inv-item-rate-0').fill('10');
    await dialog.locator('#inv-item-acc-0').fill('Sales');

    await button(dialog, 'Send Invoice').click();

    const error = dialog.locator('#inv-item-qty-0-error');
    await expect(error, 'the screen sends a negative quantity to a credit note').toBeVisible();
    await expect(error).toHaveText(NEGATIVE_QUANTITY_MESSAGE);
    await expect(dialog, 'the form stays open with the refused input').toBeVisible();

    await closeRefusedDialog(page);
    await assertDraftTotalUnchanged(page, server, main, baseline);
  });
});
